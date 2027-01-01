jest.mock('../../utilities/permissions', () => ({
  hasPermission: jest.fn(),
  canRequestorUpdateUser: jest.fn(),
}));

jest.mock('../../utilities/nodeCache', () =>
  jest.fn(() => ({
    hasCache: jest.fn(() => false),
    getCache: jest.fn(),
    removeCache: jest.fn(),
    setCache: jest.fn(),
    clearByPrefix: jest.fn(),
  })),
);

const { hasPermission, canRequestorUpdateUser } = require('../../utilities/permissions');
const userProfileController = require('../userProfileController');

const memberId = '64a000000000000000000001';
const ownerId = '64a000000000000000000002';
const owner = { requestorId: ownerId, role: 'Owner', permissions: { frontPermissions: [] } };

const makeResponse = () => {
  const response = { status: jest.fn(), send: jest.fn() };
  response.status.mockReturnValue(response);
  return response;
};

const makeSubject = () => {
  const model = { bulkWrite: jest.fn().mockResolvedValue({}) };
  return { model, updateUserInformation: userProfileController(model).updateUserInformation };
};

// The login check puts the requestor on the array body
const makeRequest = (rows, requestor = owner) => ({ body: Object.assign(rows, { requestor }) });

describe('updateUserInformation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    hasPermission.mockResolvedValue(true);
    canRequestorUpdateUser.mockResolvedValue(true);
  });

  it('saves the table columns for an Owner, in the order sent', async () => {
    const { model, updateUserInformation } = makeSubject();
    const res = makeResponse();
    const rows = [
      { user_id: memberId, item: 'firstName', value: 'Sam' },
      { user_id: memberId, item: 'weeklycommittedHours', value: 10 },
    ];

    await updateUserInformation(makeRequest(rows), res);

    expect(model.bulkWrite).toHaveBeenCalledWith([
      { updateOne: { filter: { _id: memberId }, update: { $set: { firstName: 'Sam' } } } },
      { updateOne: { filter: { _id: memberId }, update: { $set: { weeklycommittedHours: 10 } } } },
    ]);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('refuses anyone who is not an Owner', async () => {
    const { model, updateUserInformation } = makeSubject();
    const res = makeResponse();
    const rows = [{ user_id: memberId, item: 'firstName', value: 'Sam' }];

    await updateUserInformation(makeRequest(rows, { ...owner, role: 'Administrator' }), res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(model.bulkWrite).not.toHaveBeenCalled();
  });

  it.each([
    ['a column the table does not edit', { user_id: memberId, item: 'permissions', value: {} }],
    ['a malformed user id', { user_id: 'not-an-id', item: 'firstName', value: 'Sam' }],
    ['a row that is not an object', 'firstName'],
    ['an empty row', null],
    ['a role that is not text', { user_id: memberId, item: 'role', value: { _id: 'Owner' } }],
  ])('refuses %s', async (_label, row) => {
    const { model, updateUserInformation } = makeSubject();
    const res = makeResponse();

    await updateUserInformation(makeRequest([row]), res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(model.bulkWrite).not.toHaveBeenCalled();
  });

  it('writes nothing when one row in the batch is refused', async () => {
    const { model, updateUserInformation } = makeSubject();
    const res = makeResponse();
    const rows = [
      { user_id: memberId, item: 'firstName', value: 'Sam' },
      { user_id: memberId, item: 'permissions', value: {} },
    ];

    await updateUserInformation(makeRequest(rows), res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(model.bulkWrite).not.toHaveBeenCalled();
  });

  it('leaves out every row of a protected account and saves the others', async () => {
    const protectedId = '64a000000000000000000003';
    canRequestorUpdateUser.mockImplementation(async (_requestorId, id) => id !== protectedId);
    const { model, updateUserInformation } = makeSubject();
    const res = makeResponse();
    const rows = [
      { user_id: protectedId, item: 'firstName', value: 'Kim' },
      { user_id: memberId, item: 'firstName', value: 'Sam' },
      { user_id: protectedId.toUpperCase(), item: 'jobTitle', value: 'Editor' },
    ];

    await updateUserInformation(makeRequest(rows), res);

    expect(model.bulkWrite).toHaveBeenCalledWith([
      { updateOne: { filter: { _id: memberId }, update: { $set: { firstName: 'Sam' } } } },
    ]);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('refuses a protected account for an Owner not on the allowed list', async () => {
    canRequestorUpdateUser.mockResolvedValue(false);
    const { model, updateUserInformation } = makeSubject();
    const res = makeResponse();
    const rows = [{ user_id: memberId.toUpperCase(), item: 'email', value: 'new@example.org' }];

    await updateUserInformation(makeRequest(rows), res);

    expect(canRequestorUpdateUser).toHaveBeenCalledWith(ownerId, memberId);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(model.bulkWrite).not.toHaveBeenCalled();
  });

  it.each(['Owner', 'owner', ' OWNER '])(
    'refuses giving someone the role "%s" without Add/Delete/Edit Owners',
    async (value) => {
      hasPermission.mockResolvedValue(false);
      const { model, updateUserInformation } = makeSubject();
      const res = makeResponse();
      const rows = [{ user_id: memberId, item: 'role', value }];

      await updateUserInformation(makeRequest(rows), res);

      expect(hasPermission).toHaveBeenCalledWith(owner, 'addDeleteEditOwners');
      expect(res.status).toHaveBeenCalledWith(403);
      expect(model.bulkWrite).not.toHaveBeenCalled();
    },
  );

  it('makes someone an Owner with Add/Delete/Edit Owners', async () => {
    const { model, updateUserInformation } = makeSubject();
    const res = makeResponse();
    const rows = [{ user_id: memberId, item: 'role', value: 'Owner' }];

    await updateUserInformation(makeRequest(rows), res);

    expect(hasPermission).toHaveBeenCalledWith(owner, 'addDeleteEditOwners');
    expect(model.bulkWrite).toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });
});
