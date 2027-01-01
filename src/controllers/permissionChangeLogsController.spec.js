const permissionChangeLog = require('../models/permissionChangeLog');
const UserProfile = require('../models/userProfile');
const { mockRes, mockReq } = require('../test');
const permissionChangeLogController = require('./permissionChangeLogsController');

const makeSut = () => {
  const { getPermissionChangeLogs } = permissionChangeLogController(permissionChangeLog);

  return {
    getPermissionChangeLogs,
  };
};

const assertResMock = (statusCode, message, response) => {
  expect(mockRes.status).toHaveBeenCalledWith(statusCode);
  expect(mockRes.send).toHaveBeenCalledWith(message);
  expect(response).toBeUndefined();
};

describe('permissionChangeLogsController', () => {
  describe('getPermissionChangeLogs', () => {
    afterEach(() => {
      jest.clearAllMocks();
      jest.restoreAllMocks();
    });

    test('Ensure getPermissionChangeLogs Returns 403 if the user profile could not be found', async () => {
      const { getPermissionChangeLogs } = makeSut();

      mockReq.body.role = 'Admin';
      const errorMessage = `User (${mockReq.params.userId}) not found.`;

      jest.spyOn(UserProfile, 'findOne').mockReturnValueOnce({
        exec: jest.fn().mockResolvedValueOnce(null),
      });
      const response = await getPermissionChangeLogs(mockReq, mockRes);

      assertResMock(403, errorMessage, response);
    });
    test('Ensure getPermissionChangeLogs Returns 400 if any error occurs', async () => {
      const { getPermissionChangeLogs } = makeSut();
      mockReq.body.role = 'Admin';

      const errorMessage = 'error message';

      jest.spyOn(UserProfile, 'findOne').mockReturnValueOnce({
        exec: jest.fn().mockRejectedValueOnce(new Error(errorMessage)),
      });
      const response = await getPermissionChangeLogs(mockReq, mockRes);
      assertResMock(400, errorMessage, response);
    });

    test('Ensure getPermissionChangeLogs Returns 204 if the user profile role is not Owner', async () => {
      const { getPermissionChangeLogs } = makeSut();

      mockReq.body.role = 'Admin';

      jest.spyOn(UserProfile, 'findOne').mockReturnValueOnce({
        exec: jest.fn().mockResolvedValueOnce([]),
      });

      const response = await getPermissionChangeLogs(mockReq, mockRes);

      assertResMock(204, [], response);
    });

    // The decision follows the signed-in user, not the :userId in the URL
    const callerId = mockReq.body.requestor.requestorId;
    const urlUserId = mockReq.params.userId;
    const mockRoles = (ownerId) =>
      jest.spyOn(UserProfile, 'findOne').mockImplementation(({ _id }) => ({
        exec: jest.fn().mockResolvedValue({ role: _id === ownerId ? 'Owner' : 'Administrator' }),
      }));

    test('Ensure getPermissionChangeLogs returns role and user logs, newest first, to an Owner', async () => {
      const olderRoleLog = { logDateTime: '2026-01-01T00:00:00.000Z', roleName: 'Volunteer' };
      const newerUserLog = { logDateTime: '2026-02-01T00:00:00.000Z', name: 'Test User' };
      const roleLogs = { find: jest.fn().mockResolvedValue([olderRoleLog]) };
      const userLogs = { find: jest.fn().mockResolvedValue([newerUserLog]) };
      const { getPermissionChangeLogs } = permissionChangeLogController(roleLogs, userLogs);
      const findOneSpy = mockRoles(callerId);

      const response = await getPermissionChangeLogs(mockReq, mockRes);

      expect(findOneSpy).toHaveBeenCalledWith({ _id: callerId });
      expect(roleLogs.find).toHaveBeenCalledWith({});
      expect(userLogs.find).toHaveBeenCalledWith({});
      assertResMock(200, [newerUserLog, olderRoleLog], response);
    });

    test('Ensure getPermissionChangeLogs returns 204 to a non-Owner even with an Owner id in the URL', async () => {
      const roleLogs = { find: jest.fn().mockResolvedValue([]) };
      const userLogs = { find: jest.fn().mockResolvedValue([]) };
      const { getPermissionChangeLogs } = permissionChangeLogController(roleLogs, userLogs);
      const findOneSpy = mockRoles(urlUserId);

      const response = await getPermissionChangeLogs(mockReq, mockRes);

      expect(findOneSpy).toHaveBeenCalledWith({ _id: callerId });
      expect(roleLogs.find).not.toHaveBeenCalled();
      expect(userLogs.find).not.toHaveBeenCalled();
      assertResMock(204, [], response);
    });
  });
});
