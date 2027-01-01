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

jest.mock('../../helpers/userHelper', () => () => ({ checkTeamCodeMismatch: jest.fn() }));

const { hasPermission } = require('../../utilities/permissions');
const userProfileController = require('../userProfileController');

const memberId = '64a000000000000000000001';
const requestorId = '64a000000000000000000002';

const makeResponse = () => {
  const response = { status: jest.fn(), send: jest.fn() };
  response.status.mockReturnValue(response);
  return response;
};

const makeSubject = () => {
  const member = { _id: memberId, teamCode: 'OLD01', teamCodeWarning: false };
  const model = {
    find: jest.fn().mockResolvedValue([member]),
    bulkWrite: jest.fn().mockResolvedValue({}),
  };
  return { model, replaceTeamCodeForUsers: userProfileController(model).replaceTeamCodeForUsers };
};

const makeRequest = (role) => ({
  body: {
    requestor: { requestorId, role, permissions: { frontPermissions: [] } },
    oldTeamCodes: ['OLD01'],
    newTeamCode: 'NEW01',
  },
});

describe('replaceTeamCodeForUsers', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('refuses someone without Edit Team Codes who is not an Owner or Administrator', async () => {
    hasPermission.mockResolvedValue(false);
    const { model, replaceTeamCodeForUsers } = makeSubject();
    const res = makeResponse();

    await replaceTeamCodeForUsers(makeRequest('Volunteer'), res);

    expect(hasPermission).toHaveBeenCalledWith(
      expect.objectContaining({ requestorId }),
      'editTeamCode',
    );
    expect(res.status).toHaveBeenCalledWith(403);
    expect(model.find).not.toHaveBeenCalled();
    expect(model.bulkWrite).not.toHaveBeenCalled();
  });

  it.each(['Owner', 'Administrator'])(
    'lets an %s replace team codes, like the page',
    async (role) => {
      hasPermission.mockResolvedValue(false);
      const { model, replaceTeamCodeForUsers } = makeSubject();
      const res = makeResponse();

      await replaceTeamCodeForUsers(makeRequest(role), res);

      expect(hasPermission).not.toHaveBeenCalled();
      expect(model.bulkWrite).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
    },
  );

  it('lets someone with Edit Team Codes replace team codes', async () => {
    hasPermission.mockResolvedValue(true);
    const { model, replaceTeamCodeForUsers } = makeSubject();
    const res = makeResponse();

    await replaceTeamCodeForUsers(makeRequest('Manager'), res);

    expect(model.bulkWrite).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(200);
  });
});
