jest.mock('../models/role');
jest.mock('../models/userProfile');
jest.mock('../utilities/permissions');
jest.mock('../utilities/logPermissionChangeByAccount', () => jest.fn());

const Role = require('../models/role');
const UserProfile = require('../models/userProfile');
const helper = require('../utilities/permissions');
const changedPermissionsLogger = require('../utilities/logPermissionChangeByAccount');
const { mockReq, mockRes, assertResMock } = require('../test');
const rolesController = require('./rolesController');

const flushPromises = () => new Promise(setImmediate);
const mockHasPermission = (value) =>
  jest.spyOn(helper, 'hasPermission').mockImplementationOnce(() => Promise.resolve(value));

const makeSut = () => rolesController(Role);
// The shared request's Administrator requestor, before tests replace the body
const adminRequestor = mockReq.body.requestor;

describe('rolesController module', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('getAllRoles function', () => {
    test('Should return 200 and roles on success', async () => {
      const { getAllRoles } = makeSut();
      const mockRoles = [{ roleName: 'role', permission: 'permissionTest' }];
      jest.spyOn(Role, 'find').mockResolvedValue(mockRoles);
      const response = await getAllRoles(mockReq, mockRes);
      assertResMock(200, mockRoles, response, mockRes);
    });

    test('Should return 404 on error', async () => {
      const { getAllRoles } = makeSut();
      const error = new Error('Test Error');

      jest.spyOn(Role, 'find').mockRejectedValue(error);
      const response = await getAllRoles(mockReq, mockRes);
      await flushPromises();

      assertResMock(404, { error }, response, mockRes);
    });
  });

  describe('createNewRole function', () => {
    test('Should return 403 if user lacks permission', async () => {
      const { createNewRole } = makeSut();
      const hasPermissionSpy = mockHasPermission(false);
      const response = await createNewRole(mockReq, mockRes);
      expect(hasPermissionSpy).toHaveBeenCalledWith(mockReq.body.requestor, 'postRole');
      assertResMock(403, 'You are not authorized to create new roles.', response, mockRes);
    });

    test('Should return 400 if mandatory fields are missing', async () => {
      const { createNewRole } = makeSut();
      mockReq.body = {};
      mockHasPermission(true);
      const response = await createNewRole(mockReq, mockRes);
      assertResMock(
        400,
        { error: 'roleName and permissions are mandatory fields.' },
        response,
        mockRes,
      );
    });

    test('Should return 201 and the new role on success', async () => {
      const { createNewRole } = makeSut();
      mockHasPermission(true);
      mockReq.body = { roleName: 'newRole', permissions: ['read'], permissionsBackEnd: ['write'] };
      const mockRole = {
        save: jest.fn().mockResolvedValue({
          roleName: 'newRole',
          permissions: ['read'],
          permissionsBackEnd: ['write'],
        }),
      };
      jest.spyOn(Role.prototype, 'save').mockImplementationOnce(mockRole.save);
      const response = await createNewRole(mockReq, mockRes);
      expect(mockRole.save).toHaveBeenCalled();
      assertResMock(
        201,
        { roleName: 'newRole', permissions: ['read'], permissionsBackEnd: ['write'] },
        response,
        mockRes,
      );
    });
    test('Should return 500 on role save error', async () => {
      const { createNewRole } = makeSut();
      mockHasPermission(true);
      mockReq.body = { roleName: 'newRole', permissions: ['read'], permissionsBackEnd: ['write'] };
      const mockRole = { save: jest.fn().mockRejectedValue(new Error('Save Error')) };
      jest.spyOn(Role.prototype, 'save').mockImplementationOnce(mockRole.save);
      const response = await createNewRole(mockReq, mockRes);
      await flushPromises();
      assertResMock(500, { err: new Error('Save Error') }, response, mockRes);
    });
  });

  describe('getRoleById function', () => {
    test('Should return 200 and the role on success', async () => {
      const { getRoleById } = makeSut();
      const mockRole = { roleName: 'role', permissions: ['read'] };
      jest.spyOn(Role, 'findById').mockResolvedValue(mockRole);
      const response = await getRoleById(mockReq, mockRes);
      assertResMock(200, mockRole, response, mockRes);
    });

    test('Should return 404 on error', async () => {
      const { getRoleById } = makeSut();
      const error = new Error('Test Error');
      jest.spyOn(Role, 'findById').mockRejectedValue(error);
      const response = await getRoleById(mockReq, mockRes);
      await flushPromises();
      assertResMock(404, { error }, response, mockRes);
    });
  });

  describe('updateRoleById function', () => {
    test('Should return 403 if user lacks permission', async () => {
      const { updateRoleById } = makeSut();
      const hasPermissionSpy = mockHasPermission(false);
      const response = await updateRoleById(mockReq, mockRes);
      expect(hasPermissionSpy).toHaveBeenCalledWith(mockReq.body.requestor, 'putRole');
      expect(changedPermissionsLogger).not.toHaveBeenCalled();
      assertResMock(403, 'You are not authorized to make changes to roles.', response, mockRes);
    });

    test('Should return 400 if mandatory fields are missing', async () => {
      const { updateRoleById } = makeSut();
      mockReq.body = {};
      mockHasPermission(true);
      const response = await updateRoleById(mockReq, mockRes);
      assertResMock(400, { error: 'Permissions is a mandatory field' }, response, mockRes);
    });

    test('Should return 400 if no valid records are found', async () => {
      const { updateRoleById } = makeSut();
      mockHasPermission(true);
      mockReq.body = { roleId: '5a7e21f00317bc1538def4b7', permissions: ['read'] };
      jest.spyOn(Role, 'findById').mockImplementation((roleId, callback) => callback(null, null));
      const response = await updateRoleById(mockReq, mockRes);
      expect(changedPermissionsLogger).not.toHaveBeenCalled();
      assertResMock(400, 'No valid records found', response, mockRes);
    });

    test('Should return 201 and the updated role on success', async () => {
      const { updateRoleById } = makeSut();
      mockHasPermission(true);
      mockReq.body = { requestor: adminRequestor, permissions: ['read'] };
      const mockRole = {
        roleName: 'role',
        save: jest.fn().mockResolvedValue({ roleName: 'role', permissions: ['read'] }),
      };
      jest
        .spyOn(Role, 'findById')
        .mockImplementation((roleId, callback) => callback(null, mockRole));
      jest.spyOn(Role.prototype, 'save').mockImplementationOnce(mockRole.save);
      const response = await updateRoleById(mockReq, mockRes);
      await flushPromises();
      expect(mockRole.save).toHaveBeenCalled();
      expect(changedPermissionsLogger).toHaveBeenCalledTimes(1);
      expect(changedPermissionsLogger).toHaveBeenCalledWith(mockReq, {
        roleName: 'role',
        permissions: ['read'],
      });
      assertResMock(201, { roleName: 'role', permissions: ['read'] }, response, mockRes);
    });

    test('Should return 500 on role save error', async () => {
      const { updateRoleById } = makeSut();
      mockHasPermission(true);
      mockReq.body = { requestor: adminRequestor, permissions: ['read'] };
      const mockRole = {
        roleName: 'role',
        save: jest.fn().mockRejectedValue(new Error('Save Error')),
      };
      jest
        .spyOn(Role, 'findById')
        .mockImplementation((roleId, callback) => callback(null, mockRole));
      jest.spyOn(Role.prototype, 'save').mockImplementationOnce(mockRole.save);
      const response = await updateRoleById(mockReq, mockRes);
      await flushPromises();
      expect(changedPermissionsLogger).not.toHaveBeenCalled();
      assertResMock(400, new Error('Save Error'), response, mockRes);
    });
  });

  describe('deleteRoleById function', () => {
    test('Should return 403 if user lacks permission', async () => {
      const { deleteRoleById } = makeSut();

      const hasPermissionSpy = mockHasPermission(false);
      const response = await deleteRoleById(mockReq, mockRes);

      expect(hasPermissionSpy).toHaveBeenCalledWith(mockReq.body.requestor, 'deleteRole');
      assertResMock(403, 'You are not authorized to delete roles.', response, mockRes);
    });

    test('Should return 404 if role does not exist', async () => {
      mockHasPermission(true);

      jest.spyOn(Role, 'findById').mockResolvedValue(null); // No role found

      const { deleteRoleById } = makeSut();
      const response = await deleteRoleById(mockReq, mockRes);

      assertResMock(404, { error: 'Role not found' }, response, mockRes);
    });

    describe('deleteRoleById function', () => {
      test('Should return 403 if user lacks permission', async () => {
        const { deleteRoleById } = makeSut();

        const hasPermissionSpy = mockHasPermission(false);
        const response = await deleteRoleById(mockReq, mockRes);

        expect(hasPermissionSpy).toHaveBeenCalledWith(mockReq.body.requestor, 'deleteRole');
        assertResMock(403, 'You are not authorized to delete roles.', response, mockRes);
      });

      test('Should return 404 if role does not exist', async () => {
        mockHasPermission(true);

        jest.spyOn(Role, 'findById').mockResolvedValue(null); // No role found

        const { deleteRoleById } = makeSut();
        const response = await deleteRoleById(mockReq, mockRes);

        assertResMock(404, { error: 'Role not found' }, response, mockRes);
      });

      test('Should return 200 and update users after deleting role', async () => {
        mockHasPermission(true);

        // --- Setup mock request ---
        mockReq.params = { roleId: '12345' };
        mockReq.body = { requestor: adminRequestor };

        // --- Mock role returned by Role.findById ---
        const mockRole = { _id: '12345', roleName: 'role' };

        // Spy on Role methods
        jest.spyOn(Role, 'findById').mockResolvedValue(mockRole);
        jest.spyOn(Role, 'deleteOne').mockResolvedValue({ deletedCount: 1 });

        // Spy on UserProfile.updateMany
        const updateManySpy = jest
          .spyOn(UserProfile, 'updateMany')
          .mockResolvedValue({ modifiedCount: 2 });

        const { deleteRoleById } = makeSut();
        const response = await deleteRoleById(mockReq, mockRes);

        // --- Debugging log ---
        console.log('UpdateMany mock calls:', updateManySpy.mock.calls);

        // Verify updateMany was called exactly once with correct args
        expect(updateManySpy).toHaveBeenCalledTimes(1);
        expect(updateManySpy).toHaveBeenCalledWith(
          { role: 'role' },
          { $set: { role: 'Volunteer' } },
        );

        // Verify role deletion
        expect(Role.deleteOne).toHaveBeenCalledWith({ _id: '12345' });

        // Verify response
        assertResMock(
          200,
          { message: 'Deleted role "role" and reassigned affected users to Volunteer' },
          response,
          mockRes,
        );
      });
    });
  });
  describe('role edit and delete rule', () => {
    const managerRequestor = { requestorId: 'manager-1', role: 'Manager' };
    const ownerRequestor = { requestorId: 'owner-1', role: 'Owner' };
    const savedRole = { roleName: 'Renamed', permissions: ['read'] };

    const buildReq = (requestor) => ({
      params: { roleId: 'role-1' },
      // The body's roleId is a decoy: the stored role must come from the URL id
      body: { requestor, roleId: 'role-from-body', roleName: 'Renamed', permissions: ['read'] },
    });
    const buildRes = () => ({ status: jest.fn().mockReturnThis(), send: jest.fn() });
    const grant = (...keys) =>
      helper.hasPermission.mockImplementation(async (requestor, key) => keys.includes(key));
    // Everyone whose addDeleteEditOwners permission was checked
    const ownerKeyCheckedFor = () =>
      helper.hasPermission.mock.calls
        .filter(([, key]) => key === 'addDeleteEditOwners')
        .map(([who]) => who);

    beforeEach(() => {
      helper.hasPermission.mockReset();
      changedPermissionsLogger.mockReset();
    });

    describe('updateRoleById', () => {
      const runUpdate = async (storedRoleName, requestor) => {
        const record = { roleName: storedRoleName, save: jest.fn().mockResolvedValue(savedRole) };
        jest
          .spyOn(Role, 'findById')
          .mockImplementation((roleId, callback) => callback(null, record));
        const req = buildReq(requestor);
        const res = buildRes();
        await makeSut().updateRoleById(req, res);
        await flushPromises();
        expect(Role.findById).toHaveBeenCalledWith('role-1', expect.any(Function));
        return { record, req, res };
      };

      it.each([
        ['their own role', 'Manager', managerRequestor, ['putRole'], false],
        [
          'the Owner role as a Manager without addDeleteEditOwners',
          'Owner',
          managerRequestor,
          ['putRole'],
          true,
        ],
        [
          'the Owner role as an Owner without addDeleteEditOwners',
          'Owner',
          ownerRequestor,
          ['putRole'],
          true,
        ],
      ])('refuses changes to %s', async (_case, storedRoleName, requestor, keys, asked) => {
        grant(...keys);
        const { record, res } = await runUpdate(storedRoleName, requestor);
        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.send).toHaveBeenCalledWith({
          error: 'You are not authorized to change this role',
        });
        expect(record.save).not.toHaveBeenCalled();
        expect(changedPermissionsLogger).not.toHaveBeenCalled();
        expect(ownerKeyCheckedFor()).toEqual(asked ? [requestor] : []);
      });

      it.each([
        [
          'the Owner role as an Owner with addDeleteEditOwners',
          'Owner',
          ownerRequestor,
          ['putRole', 'addDeleteEditOwners'],
          true,
        ],
        [
          'the Owner role as a Manager with addDeleteEditOwners',
          'Owner',
          managerRequestor,
          ['putRole', 'addDeleteEditOwners'],
          true,
        ],
        ['another role', 'Volunteer', managerRequestor, ['putRole'], false],
      ])('saves and logs changes to %s', async (_case, storedRoleName, requestor, keys, asked) => {
        grant(...keys);
        const { record, req, res } = await runUpdate(storedRoleName, requestor);
        expect(record.save).toHaveBeenCalledTimes(1);
        expect(res.status).toHaveBeenCalledWith(201);
        expect(res.send).toHaveBeenCalledWith(savedRole);
        expect(changedPermissionsLogger).toHaveBeenCalledTimes(1);
        expect(changedPermissionsLogger).toHaveBeenCalledWith(req, savedRole);
        expect(ownerKeyCheckedFor()).toEqual(asked ? [requestor] : []);
      });

      it('replies 201 only after the change log is written', async () => {
        grant('putRole');
        let finishLog;
        changedPermissionsLogger.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finishLog = resolve;
            }),
        );
        const { res } = await runUpdate('Volunteer', managerRequestor);
        expect(changedPermissionsLogger).toHaveBeenCalledTimes(1);
        expect(res.status).not.toHaveBeenCalled();
        finishLog();
        await flushPromises();
        expect(res.status).toHaveBeenCalledWith(201);
      });
    });

    describe('deleteRoleById', () => {
      const runDelete = async (storedRoleName, requestor) => {
        jest.spyOn(Role, 'findById').mockResolvedValue({ _id: 'role-1', roleName: storedRoleName });
        jest.spyOn(Role, 'deleteOne').mockResolvedValue({ deletedCount: 1 });
        jest.spyOn(UserProfile, 'updateMany').mockResolvedValue({ modifiedCount: 0 });
        const res = buildRes();
        await makeSut().deleteRoleById(buildReq(requestor), res);
        expect(Role.findById).toHaveBeenCalledWith('role-1');
        return res;
      };

      it.each([
        ['their own role', 'Manager', managerRequestor, ['deleteRole'], false],
        [
          'the Owner role as a Manager without addDeleteEditOwners',
          'Owner',
          managerRequestor,
          ['deleteRole'],
          true,
        ],
      ])('refuses to delete %s', async (_case, storedRoleName, requestor, keys, asked) => {
        grant(...keys);
        const res = await runDelete(storedRoleName, requestor);
        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.send).toHaveBeenCalledWith({
          error: 'You are not authorized to delete this role',
        });
        expect(Role.deleteOne).not.toHaveBeenCalled();
        expect(UserProfile.updateMany).not.toHaveBeenCalled();
        expect(ownerKeyCheckedFor()).toEqual(asked ? [requestor] : []);
      });

      it.each([
        [
          'the Owner role as an Owner with addDeleteEditOwners',
          'Owner',
          ownerRequestor,
          ['deleteRole', 'addDeleteEditOwners'],
          true,
        ],
        [
          'the Owner role as a Manager with addDeleteEditOwners',
          'Owner',
          managerRequestor,
          ['deleteRole', 'addDeleteEditOwners'],
          true,
        ],
        ['another role', 'Mentor', managerRequestor, ['deleteRole'], false],
      ])('deletes %s', async (_case, storedRoleName, requestor, keys, asked) => {
        grant(...keys);
        const res = await runDelete(storedRoleName, requestor);
        expect(res.status).toHaveBeenCalledWith(200);
        expect(Role.deleteOne).toHaveBeenCalledWith({ _id: 'role-1' });
        expect(UserProfile.updateMany).toHaveBeenCalledWith(
          { role: storedRoleName },
          { $set: { role: 'Volunteer' } },
        );
        expect(ownerKeyCheckedFor()).toEqual(asked ? [requestor] : []);
      });
    });
  });
});
