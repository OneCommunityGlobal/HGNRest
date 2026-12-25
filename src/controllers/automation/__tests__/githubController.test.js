jest.mock('../../../services/automation/githubService', () => ({
  sendInvitation: jest.fn(),
  removeUser: jest.fn(),
  getUserDetails: jest.fn(),
  getTeams: jest.fn(),
}));
jest.mock('../../../services/automation/appAccessService', () => ({
  upsertAppAccess: jest.fn(),
  revokeAppAccess: jest.fn(),
  getAppCredentials: jest.fn(),
  getAppAccess: jest.fn(),
}));
jest.mock('../utils', () => ({ checkAppAccess: jest.fn() }));

const github = require('../../../services/automation/githubService');
const access = require('../../../services/automation/appAccessService');
const { checkAppAccess } = require('../utils');
const controller = require('../githubController');

const requestor = { requestorId: 'admin-id', role: 'Administrator' };
const body = (overrides = {}) => ({
  requestor,
  username: 'submitted-login',
  targetUser: { targetUserId: 'target-id' },
  ...overrides,
});
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn(), send: jest.fn() });
const failure = (statusCode) => Object.assign(new Error('Operation failed'), { statusCode });

beforeEach(() => {
  jest.resetAllMocks();
  checkAppAccess.mockResolvedValue(true);
  github.sendInvitation.mockResolvedValue('Invitation accepted by API');
  github.removeUser.mockResolvedValue('Membership removed');
  github.getTeams.mockResolvedValue([{ id: 7, name: 'HGN' }]);
  github.getUserDetails.mockResolvedValue({
    name: 'Test User',
    organizationRole: 'member',
    status: 'active',
    teams: ['HGN', 'Docs'],
    privateData: 'omit',
  });
  access.getAppCredentials.mockResolvedValue('stored-login');
  access.getAppAccess.mockResolvedValue({ status: 'invited', credentials: 'stored-login' });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('GitHub controller authorization and validation', () => {
  test.each(['inviteUser', 'removeUser', 'getUserDetails', 'getTeams'])(
    '%s blocks unauthorized callers without invoking downstream services',
    async (method) => {
      checkAppAccess.mockResolvedValue(false);
      const res = response();
      await controller[method]({ body: body() }, res);
      expect(checkAppAccess).toHaveBeenCalledWith(requestor);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res[method === 'inviteUser' ? 'send' : 'json']).toHaveBeenCalledWith({
        message: 'Unauthorized request',
      });
      Object.values(github).forEach((mock) => expect(mock).not.toHaveBeenCalled());
      Object.values(access).forEach((mock) => expect(mock).not.toHaveBeenCalled());
    },
  );
  test.each([
    ['inviteUser', { username: '' }, 'Username is required'],
    ['removeUser', { targetUser: undefined }, 'User ID is required'],
    ['removeUser', { targetUser: {} }, 'User ID is required'],
    ['removeUser', { requestor: undefined }, 'Requestor is required'],
    ['getUserDetails', { requestor: undefined }, 'Requestor is required'],
    ['getUserDetails', { targetUser: undefined }, 'Target user ID is required'],
    ['getUserDetails', { targetUser: {} }, 'Target user ID is required'],
    ['getTeams', { requestor: undefined }, 'Requestor is required'],
  ])('%s rejects missing input %j', async (method, overrides, message) => {
    const res = response();
    await controller[method]({ body: body(overrides) }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ message });
    Object.values(github).forEach((mock) => expect(mock).not.toHaveBeenCalled());
    Object.values(access).forEach((mock) => expect(mock).not.toHaveBeenCalled());
  });
});

describe('GitHub invitations and compensation', () => {
  test.each([[undefined], [[7, 8]]])(
    'invites with the supported role and team IDs %j',
    async (teamIds) => {
      const res = response();
      await controller.inviteUser(
        { body: body({ ...(teamIds === undefined ? {} : { teamIds }), role: 'admin' }) },
        res,
      );
      expect(github.sendInvitation).toHaveBeenCalledWith(
        'submitted-login',
        'direct_member',
        teamIds || [],
      );
      expect(access.upsertAppAccess).toHaveBeenCalledWith(
        'target-id',
        'github',
        'invited',
        'submitted-login',
      );
      expect(github.sendInvitation.mock.invocationCallOrder[0]).toBeLessThan(
        access.upsertAppAccess.mock.invocationCallOrder[0],
      );
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith({ message: 'Invitation accepted by API' });
      expect(github.removeUser).not.toHaveBeenCalled();
    },
  );
  test.each([409, undefined])(
    'does not write access when the invitation fails (%s)',
    async (status) => {
      github.sendInvitation.mockRejectedValue(failure(status));
      const res = response();
      await controller.inviteUser({ body: body() }, res);
      expect(res.status).toHaveBeenCalledWith(status || 500);
      expect(res.json).toHaveBeenCalledWith({ message: 'Operation failed' });
      expect(access.upsertAppAccess).not.toHaveBeenCalled();
      expect(github.removeUser).not.toHaveBeenCalled();
    },
  );
  test.each([false, true])(
    'rolls back a successful invitation after DB failure; rollback fails=%s',
    async (rollbackFails) => {
      access.upsertAppAccess.mockRejectedValue(new Error('write rejected'));
      if (rollbackFails) github.removeUser.mockRejectedValue(new Error('rollback rejected'));
      const res = response();
      await controller.inviteUser({ body: body() }, res);
      expect(github.removeUser).toHaveBeenCalledTimes(1);
      expect(github.removeUser).toHaveBeenCalledWith('submitted-login');
      expect(access.upsertAppAccess.mock.invocationCallOrder[0]).toBeLessThan(
        github.removeUser.mock.invocationCallOrder[0],
      );
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Database update failed after successful GitHub invitation: write rejected',
      });
      if (rollbackFails)
        expect(console.error).toHaveBeenCalledWith(
          'Failed to rollback GitHub invitation:',
          'rollback rejected',
        );
      else expect(console.error).not.toHaveBeenCalled();
    },
  );
  test('waits for the external invitation before persisting or sending success', async () => {
    let finishInvite;
    github.sendInvitation.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishInvite = resolve;
        }),
    );
    const res = response();
    const pending = controller.inviteUser({ body: body() }, res);
    await Promise.resolve();
    expect(access.upsertAppAccess).not.toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
    finishInvite('Invitation finished');
    await pending;
    expect(res.json).toHaveBeenCalledWith({ message: 'Invitation finished' });
  });
});

describe('GitHub revocation', () => {
  test('uses stored credentials and only revokes internal access after GitHub succeeds', async () => {
    const res = response();
    await controller.removeUser({ body: body() }, res);
    expect(access.getAppCredentials).toHaveBeenCalledWith('target-id', 'github');
    expect(github.removeUser).toHaveBeenCalledWith('stored-login');
    expect(access.revokeAppAccess).toHaveBeenCalledWith('target-id', 'github');
    expect(github.removeUser.mock.invocationCallOrder[0]).toBeLessThan(
      access.revokeAppAccess.mock.invocationCallOrder[0],
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ message: 'Membership removed' });
  });
  test('returns a useful error and stops before GitHub when stored credentials cannot be loaded', async () => {
    access.getAppCredentials.mockRejectedValue(new Error('missing'));
    const res = response();
    await controller.removeUser({ body: body() }, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      message: 'GitHub access not found for this user. They may not have been invited.',
    });
    expect(github.removeUser).not.toHaveBeenCalled();
    expect(access.revokeAppAccess).not.toHaveBeenCalled();
  });
  test.each([404, undefined])(
    'preserves internal access when GitHub removal fails (%s)',
    async (status) => {
      github.removeUser.mockRejectedValue(failure(status));
      const res = response();
      await controller.removeUser({ body: body() }, res);
      expect(res.status).toHaveBeenCalledWith(status || 500);
      expect(res.json).toHaveBeenCalledWith({ message: 'Operation failed' });
      expect(access.revokeAppAccess).not.toHaveBeenCalled();
    },
  );
  test('reports a DB revocation failure without repeating external removal', async () => {
    access.revokeAppAccess.mockRejectedValue(new Error('write rejected'));
    const res = response();
    await controller.removeUser({ body: body() }, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ message: 'Database update failed: write rejected' });
    expect(github.removeUser).toHaveBeenCalledTimes(1);
  });
});

describe('GitHub details and teams', () => {
  test('looks up stored credentials and exposes only the supported detail fields', async () => {
    const res = response();
    await controller.getUserDetails({ body: body() }, res);
    expect(access.getAppAccess).toHaveBeenCalledWith('target-id', 'github');
    expect(github.getUserDetails).toHaveBeenCalledWith('stored-login');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      message: 'GitHub user details retrieved successfully',
      data: {
        'GitHub Username': 'stored-login',
        'Display Name': 'Test User',
        'Organization Role': 'member',
        'Member Status': 'active',
        Teams: 'HGN, Docs',
      },
    });
  });
  test.each([[undefined], [[]]])('renders the no-teams fallback for %j', async (teams) => {
    github.getUserDetails.mockResolvedValue({ name: 'Test User', teams });
    const res = response();
    await controller.getUserDetails({ body: body() }, res);
    expect(res.json.mock.calls[0][0].data.Teams).toBe('No teams assigned');
  });
  test('returns 404 when there is no access record without calling GitHub', async () => {
    access.getAppAccess.mockRejectedValue(new Error('missing'));
    const res = response();
    await controller.getUserDetails({ body: body() }, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({
      message: 'No GitHub access found for this user. They may not have been invited.',
    });
    expect(github.getUserDetails).not.toHaveBeenCalled();
  });
  test.each(['revoked', 'failed'])('does not retrieve details for %s access', async (status) => {
    access.getAppAccess.mockResolvedValue({ status, credentials: 'stored-login' });
    const res = response();
    await controller.getUserDetails({ body: body() }, res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({
      message: `Cannot view details for ${status} GitHub access. Only invited access can be viewed.`,
    });
    expect(github.getUserDetails).not.toHaveBeenCalled();
  });
  test.each([503, undefined])('forwards detail failures (%s)', async (status) => {
    github.getUserDetails.mockRejectedValue(failure(status));
    const res = response();
    await controller.getUserDetails({ body: body() }, res);
    expect(res.status).toHaveBeenCalledWith(status || 500);
    expect(res.json).toHaveBeenCalledWith({ message: 'Operation failed' });
  });
  test.each([[[{ id: 7, name: 'HGN' }]], [[]]])('returns the team listing %j', async (teams) => {
    github.getTeams.mockResolvedValue(teams);
    const res = response();
    await controller.getTeams({ body: body() }, res);
    expect(github.getTeams).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ message: 'Teams retrieved successfully', data: teams });
  });
  test.each([403, undefined])('forwards team-list failures (%s)', async (status) => {
    github.getTeams.mockRejectedValue(failure(status));
    const res = response();
    await controller.getTeams({ body: body() }, res);
    expect(res.status).toHaveBeenCalledWith(status || 500);
    expect(res.json).toHaveBeenCalledWith({ message: 'Operation failed' });
  });
});
