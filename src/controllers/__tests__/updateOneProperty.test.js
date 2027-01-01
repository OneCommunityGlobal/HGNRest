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

const mongoose = require('mongoose');
const { hasPermission, canRequestorUpdateUser } = require('../../utilities/permissions');
const logger = require('../../startup/logger');
const userProfileController = require('../userProfileController');

const userId = '64a000000000000000000001';
const requestorId = '64a000000000000000000002';
const requestor = { requestorId, role: 'Administrator', permissions: { frontPermissions: [] } };

const makeUser = () => ({
  _id: new mongoose.Types.ObjectId(userId),
  email: 'member@example.org',
  set: jest.fn(),
  save: jest.fn().mockResolvedValue(),
  modifiedPaths: jest.fn(() => []),
});

const makeResponse = () => {
  const response = { status: jest.fn(), send: jest.fn(), json: jest.fn() };
  response.status.mockReturnValue(response);
  return response;
};

const makeSubject = (user = makeUser()) => {
  const model = { findById: jest.fn().mockResolvedValue(user) };
  return { model, user, updateOneProperty: userProfileController(model).updateOneProperty };
};

const makeRequest = (key, value) => ({
  params: { userId },
  body: { key, value, requestor },
});

describe('updateOneProperty', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    hasPermission.mockResolvedValue(true);
    canRequestorUpdateUser.mockResolvedValue(true);
    jest.spyOn(logger, 'logInfo').mockImplementation(() => {});
  });

  it('refuses a field the site does not save here', async () => {
    const { model, user, updateOneProperty } = makeSubject();
    const res = makeResponse();

    await updateOneProperty(makeRequest('role', 'Owner'), res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(hasPermission).not.toHaveBeenCalled();
    expect(model.findById).not.toHaveBeenCalled();
    expect(user.save).not.toHaveBeenCalled();
  });

  it.each([
    ['teamCode', 'editTeamCode', 'ABCDE'],
    ['weeklySummariesCount', 'totalValidWeeklySummaries', '3'],
  ])('refuses a %s change without %s', async (key, permission, value) => {
    hasPermission.mockResolvedValue(false);
    const { model, user, updateOneProperty } = makeSubject();
    const res = makeResponse();

    await updateOneProperty(makeRequest(key, value), res);

    expect(hasPermission).toHaveBeenCalledWith(requestor, permission);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(model.findById).not.toHaveBeenCalled();
    expect(user.save).not.toHaveBeenCalled();
  });

  it.each([
    ['teamCode', 'editTeamCode', 'ABCDE'],
    ['weeklySummariesCount', 'totalValidWeeklySummaries', '3'],
  ])('saves a %s change with %s', async (key, permission, value) => {
    const { user, updateOneProperty } = makeSubject();
    const res = makeResponse();

    await updateOneProperty(makeRequest(key, value), res);

    expect(hasPermission).toHaveBeenCalledWith(requestor, permission);
    expect(canRequestorUpdateUser).toHaveBeenCalledWith(requestorId, userId);
    expect(user.set).toHaveBeenCalledWith({ [key]: value });
    expect(user.save).toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('saves a cleared count box as an empty value', async () => {
    const { user, updateOneProperty } = makeSubject();
    const res = makeResponse();

    await updateOneProperty(makeRequest('weeklySummariesCount', ''), res);

    expect(user.set).toHaveBeenCalledWith({ weeklySummariesCount: '' });
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('refuses a protected account for someone not on the allowed list', async () => {
    canRequestorUpdateUser.mockResolvedValue(false);
    const { user, updateOneProperty } = makeSubject();
    const res = makeResponse();

    await updateOneProperty(makeRequest('teamCode', 'ABCDE'), res);

    expect(canRequestorUpdateUser).toHaveBeenCalledWith(requestorId, userId);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(user.set).not.toHaveBeenCalled();
    expect(user.save).not.toHaveBeenCalled();
  });

  it('still answers 404 when the user is not found', async () => {
    const { updateOneProperty } = makeSubject(null);
    const res = makeResponse();

    await updateOneProperty(makeRequest('teamCode', 'ABCDE'), res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(canRequestorUpdateUser).not.toHaveBeenCalled();
  });
});
