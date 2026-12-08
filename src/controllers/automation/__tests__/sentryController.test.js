jest.mock('../../../services/automation/sentryService', () => ({
  inviteUser: jest.fn(),
  removeUser: jest.fn(),
  getUserDetails: jest.fn(),
}));
jest.mock('../../../services/automation/appAccessService', () => ({
  upsertAppAccess: jest.fn(),
  revokeAppAccess: jest.fn(),
  getAppCredentials: jest.fn(),
  getAppAccess: jest.fn(),
}));
jest.mock('../utils', () => ({ checkAppAccess: jest.fn() }));

const sentry = require('../../../services/automation/sentryService');
const access = require('../../../services/automation/appAccessService');
const { checkAppAccess } = require('../utils');
const controller = require('../sentryController');

const requestor = { requestorId: 'admin-id', role: 'Administrator' };
const input = (overrides = {}) => ({
  requestor,
  targetUser: { targetUserId: 'target-id', email: 'submitted@example.test' },
  ...overrides,
});
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn() });
const failure = (statusCode) => Object.assign(new Error('Operation failed'), { statusCode });
const removal = {
  message: 'Removed from organization and teams',
  userEmail: 'stored@example.test',
  memberId: '42',
  teamsRemoved: 2,
  totalTeams: 2,
  secret: 'omit',
};

beforeEach(() => {
  jest.resetAllMocks();
  checkAppAccess.mockResolvedValue(true);
  sentry.inviteUser.mockResolvedValue({
    invitationId: '42',
    teamsAssigned: 2,
    privateValue: 'omit',
  });
  sentry.removeUser.mockResolvedValue(removal);
  sentry.getUserDetails.mockResolvedValue({
    name: 'Test User',
    status: 'pending',
    organizationRole: 'member',
    teams: [{ name: '#backend', role: 'contributor' }, { name: '#frontend' }],
    email: 'ignore-api-email@example.test',
    privateValue: 'omit',
  });
  access.getAppCredentials.mockResolvedValue('stored@example.test');
  access.getAppAccess.mockResolvedValue({ status: 'invited', credentials: 'stored@example.test' });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('Sentry controller validation and authorization', () => {
  test.each([
    ['inviteUser', { targetUser: undefined }, 'Email is required'],
    ['inviteUser', { targetUser: {} }, 'Email is required'],
    ['inviteUser', { targetUser: { targetUserId: 'target-id', email: '' } }, 'Email is required'],
    ['inviteUser', { targetUser: { email: 'valid@example.test' } }, 'User ID is required'],
    ['inviteUser', { requestor: undefined }, 'Requestor is required'],
    ['removeUser', { targetUser: undefined }, 'User ID is required'],
    ['removeUser', { targetUser: {} }, 'User ID is required'],
    ['removeUser', { requestor: undefined }, 'Requestor is required'],
    ['getUserDetails', { requestor: undefined }, 'Requestor is required'],
    ['getUserDetails', { targetUser: undefined }, 'Target user ID is required'],
    ['getUserDetails', { targetUser: {} }, 'Target user ID is required'],
  ])('%s rejects missing input %j without side effects', async (method, overrides, message) => {
    const res = response();
    await controller[method]({ body: input(overrides) }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ message });
    Object.values(sentry).forEach((mock) => expect(mock).not.toHaveBeenCalled());
    Object.values(access).forEach((mock) => expect(mock).not.toHaveBeenCalled());
  });
  test.each(['inviteUser', 'removeUser', 'getUserDetails'])(
    '%s denies unauthorized callers without service or database operations',
    async (method) => {
      checkAppAccess.mockResolvedValue(false);
      const res = response();
      await controller[method]({ body: input() }, res);
      expect(checkAppAccess).toHaveBeenCalledWith(requestor);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith({ message: 'Unauthorized request' });
      Object.values(sentry).forEach((mock) => expect(mock).not.toHaveBeenCalled());
      Object.values(access).forEach((mock) => expect(mock).not.toHaveBeenCalled());
    },
  );
});

describe('Sentry invitations and rollback', () => {
  test('persists the Sentry invitation after API success and returns only supported response fields', async () => {
    const res = response();
    await controller.inviteUser({ body: input({ role: 'admin' }) }, res);
    expect(sentry.inviteUser).toHaveBeenCalledWith('submitted@example.test');
    expect(access.upsertAppAccess).toHaveBeenCalledWith(
      'target-id',
      'sentry',
      'invited',
      'submitted@example.test',
    );
    expect(sentry.inviteUser.mock.invocationCallOrder[0]).toBeLessThan(
      access.upsertAppAccess.mock.invocationCallOrder[0],
    );
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith({
      message: 'Invitation sent with access to all teams',
      data: {
        email: 'submitted@example.test',
        userId: 'target-id',
        invitationId: '42',
        teamsAssigned: 2,
      },
    });
    expect(sentry.removeUser).not.toHaveBeenCalled();
  });
  test.each([409, undefined])(
    'does not persist or compensate an invitation rejected by the service (%s)',
    async (status) => {
      sentry.inviteUser.mockRejectedValue(failure(status));
      const res = response();
      await controller.inviteUser({ body: input() }, res);
      expect(res.status).toHaveBeenCalledWith(status || 500);
      expect(res.json).toHaveBeenCalledWith({ message: 'Operation failed' });
      expect(access.upsertAppAccess).not.toHaveBeenCalled();
      expect(sentry.removeUser).not.toHaveBeenCalled();
    },
  );
  test.each([false, true])(
    'attempts compensation after DB failure and preserves the original failure; rollback fails=%s',
    async (rollbackFails) => {
      access.upsertAppAccess.mockRejectedValue(new Error('write rejected'));
      if (rollbackFails) sentry.removeUser.mockRejectedValue(new Error('rollback rejected'));
      const res = response();
      await controller.inviteUser({ body: input() }, res);
      expect(sentry.removeUser).toHaveBeenCalledTimes(1);
      expect(sentry.removeUser).toHaveBeenCalledWith('submitted@example.test');
      expect(access.upsertAppAccess.mock.invocationCallOrder[0]).toBeLessThan(
        sentry.removeUser.mock.invocationCallOrder[0],
      );
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Database update failed after successful Sentry invitation: write rejected',
      });
      if (rollbackFails)
        expect(console.error).toHaveBeenCalledWith(
          'Failed to rollback Sentry invitation:',
          'rollback rejected',
        );
      else expect(console.error).not.toHaveBeenCalled();
    },
  );
  test('waits for persistence before returning invitation success', async () => {
    let completeWrite;
    access.upsertAppAccess.mockImplementation(
      () =>
        new Promise((resolve) => {
          completeWrite = resolve;
        }),
    );
    const res = response();
    const pending = controller.inviteUser({ body: input() }, res);
    await Promise.resolve();
    await Promise.resolve();
    expect(access.upsertAppAccess).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
    completeWrite();
    await pending;
    expect(res.status).toHaveBeenCalledWith(201);
  });
});

describe('Sentry removal', () => {
  test('uses stored email and revokes only Sentry after external success', async () => {
    const res = response();
    await controller.removeUser({ body: input() }, res);
    expect(access.getAppCredentials).toHaveBeenCalledWith('target-id', 'sentry');
    expect(sentry.removeUser).toHaveBeenCalledWith('stored@example.test');
    expect(access.revokeAppAccess).toHaveBeenCalledWith('target-id', 'sentry');
    expect(sentry.removeUser.mock.invocationCallOrder[0]).toBeLessThan(
      access.revokeAppAccess.mock.invocationCallOrder[0],
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      message: 'Complete revocation (undid invite): Removed from organization and teams',
      data: {
        userEmail: 'stored@example.test',
        memberId: '42',
        teamsRemoved: 2,
        totalTeams: 2,
        userId: 'target-id',
      },
    });
  });
  test('stops before external removal if credentials cannot be loaded', async () => {
    access.getAppCredentials.mockRejectedValue(new Error('missing'));
    const res = response();
    await controller.removeUser({ body: input() }, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      message: 'Sentry access not found for this user. They may not have been invited.',
    });
    expect(sentry.removeUser).not.toHaveBeenCalled();
    expect(access.revokeAppAccess).not.toHaveBeenCalled();
  });
  test.each([403, undefined])(
    'does not revoke internal access after external failure (%s)',
    async (status) => {
      sentry.removeUser.mockRejectedValue(failure(status));
      const res = response();
      await controller.removeUser({ body: input() }, res);
      expect(res.status).toHaveBeenCalledWith(status || 500);
      expect(res.json).toHaveBeenCalledWith({ message: 'Operation failed' });
      expect(access.revokeAppAccess).not.toHaveBeenCalled();
    },
  );
  test('reports DB revocation failure without repeating external removal', async () => {
    access.revokeAppAccess.mockRejectedValue(new Error('write rejected'));
    const res = response();
    await controller.removeUser({ body: input() }, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ message: 'Database update failed: write rejected' });
    expect(sentry.removeUser).toHaveBeenCalledTimes(1);
  });
});

describe('Sentry user details', () => {
  test('uses stored email and maps team objects into display names without leaking extra service data', async () => {
    const res = response();
    await controller.getUserDetails({ body: input() }, res);
    expect(access.getAppAccess).toHaveBeenCalledWith('target-id', 'sentry');
    expect(sentry.getUserDetails).toHaveBeenCalledWith('stored@example.test');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      message: 'Sentry user details retrieved successfully',
      data: {
        Email: 'stored@example.test',
        Name: 'Test User',
        'User Status': 'pending',
        'Organization Role': 'member',
        Teams: '#backend, #frontend',
      },
    });
  });
  test.each([[undefined], [[]]])('uses the no-teams fallback for %j', async (teams) => {
    sentry.getUserDetails.mockResolvedValue({ name: 'Test User', teams });
    const res = response();
    await controller.getUserDetails({ body: input() }, res);
    expect(res.json.mock.calls[0][0].data.Teams).toBe('No teams assigned');
  });
  test.each(['Test Organization', ''])(
    'includes organization only when the service supplies a nonempty name (%s)',
    async (organizationName) => {
      sentry.getUserDetails.mockResolvedValue({ name: 'Test User', teams: [], organizationName });
      const res = response();
      await controller.getUserDetails({ body: input() }, res);
      const { data } = res.json.mock.calls[0][0];
      if (organizationName) expect(data.Organization).toBe(organizationName);
      else expect(data).not.toHaveProperty('Organization');
    },
  );
  test('returns 404 without calling Sentry when access cannot be loaded', async () => {
    access.getAppAccess.mockRejectedValue(new Error('missing'));
    const res = response();
    await controller.getUserDetails({ body: input() }, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({
      message: 'No Sentry access found for this user. They may not have been invited.',
    });
    expect(sentry.getUserDetails).not.toHaveBeenCalled();
  });
  test.each(['revoked', 'failed'])(
    'denies details for %s access without contacting Sentry',
    async (status) => {
      access.getAppAccess.mockResolvedValue({ status, credentials: 'stored@example.test' });
      const res = response();
      await controller.getUserDetails({ body: input() }, res);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith({
        message: `Cannot view details for ${status} Sentry access. Only invited access can be viewed.`,
      });
      expect(sentry.getUserDetails).not.toHaveBeenCalled();
    },
  );
  test.each([429, undefined])(
    'preserves the service error status or falls back to 500 (%s)',
    async (status) => {
      sentry.getUserDetails.mockRejectedValue(failure(status));
      const res = response();
      await controller.getUserDetails({ body: input() }, res);
      expect(res.status).toHaveBeenCalledWith(status || 500);
      expect(res.json).toHaveBeenCalledWith({ message: 'Operation failed' });
    },
  );
});
