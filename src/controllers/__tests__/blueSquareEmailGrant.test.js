jest.mock('../../helpers/userHelper', () => () => ({ notifyInfringements: jest.fn() }));
jest.mock('../../services/userService', () => ({
  getUserIdAndEmailByEmails: jest.fn().mockResolvedValue([]),
}));
jest.mock('../../utilities/logPermissionChangeByAccount', () => jest.fn());
const mockLogPersonChange = jest.fn();
jest.mock('../../utilities/logUserPermissionChangeByAccount', () => mockLogPersonChange);

const Role = require('../../models/role');
const UserProfile = require('../../models/userProfile');
const permissionController = require('../permissionController');
const rolesController = require('../rolesController');

const BLUE_SQUARE_EMAILS = 'resendBlueSquareAndSummaryEmails';
const memberId = '64a0000000000000000000ab';
const callerId = '64a0000000000000000000cd';
const roleId = '64d000000000000000000001';

// All three may manage roles and permissions
const managing = ['postRole', 'putRole', 'putUserProfilePermissions'];
const rolePermissions = {
  Owner: [...managing, BLUE_SQUARE_EMAILS],
  Administrator: [...managing, BLUE_SQUARE_EMAILS],
  Manager: managing,
};

// Stands in for a mongoose query, awaited directly or through select, lean and exec
const query = (doc) => ({
  select: () => query(doc),
  lean: () => query(doc),
  exec: async () => doc,
  then: (resolve, reject) => Promise.resolve(doc).then(resolve, reject),
});

// The permissions at the moment of saving, undefined when nothing was saved
let savedCopy;

const setUp = ({ caller, storedRole, member }) => {
  savedCopy = undefined;
  const callerDoc = UserProfile.hydrate({
    _id: callerId,
    role: caller.role,
    permissions: { frontPermissions: caller.holds || [], removedDefaultPermissions: [] },
  });
  const memberDoc = UserProfile.hydrate({ _id: memberId, role: 'Volunteer', permissions: member });
  memberDoc.save = jest.fn(async () => {
    savedCopy = memberDoc.permissions.toObject();
    return memberDoc;
  });
  const roleDoc = Role.hydrate({ _id: roleId, roleName: 'Helper', permissions: storedRole });

  jest
    .spyOn(UserProfile, 'findById')
    .mockImplementation((id) => query(String(id) === callerId ? callerDoc : memberDoc));
  jest
    .spyOn(Role, 'findOne')
    .mockImplementation(({ roleName }) =>
      query(typeof roleName === 'string' ? { permissions: rolePermissions[roleName] } : null),
    );
  jest.spyOn(Role, 'findById').mockImplementation((_id, callback) => callback(null, roleDoc));
  jest.spyOn(Role.prototype, 'save').mockImplementation(async function saveRole() {
    savedCopy = [...this.permissions];
    return this;
  });
};

const call = async (handler, caller, params, body) => {
  const requestor = { requestorId: callerId, role: caller.role };
  let finish;
  const done = new Promise((resolve) => {
    finish = resolve;
  });
  const res = { status: jest.fn().mockReturnThis(), send: jest.fn(finish), json: jest.fn(finish) };
  await handler({ params, body: { ...body, requestor } }, res);
  await done;
  return res.status.mock.calls[0][0];
};

// Each way to save a permission list
const createRole = async (caller, sent) => {
  setUp({ caller });
  const body = { roleName: 'New Helper', permissions: sent };
  const status = await call(rolesController(Role).createNewRole, caller, {}, body);
  return { status, saved: savedCopy };
};
const updateRole = async (caller, sent, stored = []) => {
  setUp({ caller, storedRole: stored });
  const body = { roleName: 'Helper', permissions: sent };
  const status = await call(rolesController(Role).updateRoleById, caller, { roleId }, body);
  return { status, saved: savedCopy };
};
const savePerson = async (caller, sent, stored) => {
  setUp({ caller, member: stored });
  const { managePermissions } = permissionController(UserProfile);
  const body = { permissions: sent };
  const status = await call(managePermissions, caller, { userId: memberId }, body);
  return { status, saved: savedCopy };
};
const updatePerson = async (caller, sent, stored = []) => {
  const { status, saved } = await savePerson(
    caller,
    { frontPermissions: sent, removedDefaultPermissions: [] },
    { frontPermissions: stored, removedDefaultPermissions: [] },
  );
  return { status, saved: saved?.frontPermissions };
};
const updateRemovedDefaults = async (caller, sent, stored) => {
  const { status, saved } = await savePerson(
    caller,
    { frontPermissions: [], removedDefaultPermissions: sent },
    { frontPermissions: [], removedDefaultPermissions: stored },
  );
  return { status, saved: saved?.removedDefaultPermissions };
};

const manager = { role: 'Manager' };
const owner = { role: 'Owner' };

describe('Blue Square Email Management', () => {
  beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
  afterEach(() => {
    mockLogPersonChange.mockClear();
    jest.restoreAllMocks();
  });

  describe.each([
    ['a new role', createRole, 201],
    ['an existing role', updateRole, 201],
    ['a person', updatePerson, 200],
  ])('given to %s', (_target, save, success) => {
    it.each([
      ['an Owner', owner],
      ['a person who holds it individually', { role: 'Manager', holds: [BLUE_SQUARE_EMAILS] }],
    ])('is saved when sent by %s', async (_name, caller) => {
      expect(await save(caller, ['getReports', BLUE_SQUARE_EMAILS])).toEqual({
        status: success,
        saved: ['getReports', BLUE_SQUARE_EMAILS],
      });
    });

    it.each([
      ['a person who does not hold it', manager, BLUE_SQUARE_EMAILS],
      ['a person who holds it only by role', { role: 'Administrator' }, BLUE_SQUARE_EMAILS],
      // Mongoose casts { _id: 'x' } to the string 'x'
      ['a person who does not hold it, as { _id }', manager, { _id: BLUE_SQUARE_EMAILS }],
    ])('is left out when sent by %s, the rest is saved', async (_name, caller, permission) => {
      expect(await save(caller, ['getReports', permission, 'getUserProfiles'])).toEqual({
        status: success,
        saved: ['getReports', 'getUserProfiles'],
      });
    });
  });

  describe.each([
    ['an existing role', updateRole, 201],
    ['a person', updatePerson, 200],
  ])('already held by %s', (_target, save, success) => {
    it('stays when other permissions change', async () => {
      const sent = [BLUE_SQUARE_EMAILS, 'getReports'];

      expect(await save(manager, sent, [BLUE_SQUARE_EMAILS])).toEqual({
        status: success,
        saved: sent,
      });
    });

    it('can be taken away', async () => {
      expect(await save(manager, [], [BLUE_SQUARE_EMAILS])).toEqual({ status: success, saved: [] });
    });
  });

  it('is not in the change log of a person when it is left out', async () => {
    let logged;
    mockLogPersonChange.mockImplementationOnce(async ({ body }) => {
      logged = [...body.permissions.frontPermissions];
    });

    await updatePerson(manager, ['getReports', BLUE_SQUARE_EMAILS]);

    expect(logged).toEqual(['getReports']);
  });

  describe('removed from the defaults of a person', () => {
    it('is given back by an Owner', async () => {
      expect(await updateRemovedDefaults(owner, ['getReports'], [BLUE_SQUARE_EMAILS])).toEqual({
        status: 200,
        saved: ['getReports'],
      });
    });

    it.each([
      ['is not given back', ['getReports']],
      ['stays removed when other defaults change', ['getReports', BLUE_SQUARE_EMAILS]],
    ])('%s by a person who does not hold it', async (_name, sent) => {
      expect(await updateRemovedDefaults(manager, sent, [BLUE_SQUARE_EMAILS])).toEqual({
        status: 200,
        saved: ['getReports', BLUE_SQUARE_EMAILS],
      });
    });
  });
});
