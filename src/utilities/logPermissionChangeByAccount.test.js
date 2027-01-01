// jest.mock is not hoisted in this repo, so the mocks sit above the requires
const mockLogEntries = [];
const mockLogSave = jest.fn();
let mockLatestLog = null;
let mockLatestLogError = null;
let mockEditorProfile = null;
let mockEditorError = null;
const mockSort = jest.fn(() => ({
  exec: (callback) => callback(mockLatestLogError, mockLatestLog),
}));

jest.mock('../models/permissionChangeLog', () => {
  const PermissionChangeLog = jest.fn().mockImplementation((entry) => {
    mockLogEntries.push(entry);
    return { save: mockLogSave };
  });
  PermissionChangeLog.findOne = jest.fn(() => ({ sort: mockSort }));
  return PermissionChangeLog;
});

jest.mock('../models/userProfile', () => ({
  findById: jest.fn(() => ({
    select: () => ({
      lean: () => ({
        exec: () =>
          mockEditorError ? Promise.reject(mockEditorError) : Promise.resolve(mockEditorProfile),
      }),
    }),
  })),
}));

const PermissionChangeLog = require('../models/permissionChangeLog');
const UserProfile = require('../models/userProfile');
const changedPermissionsLogger = require('./logPermissionChangeByAccount');

// The body's own role fields differ on purpose: the logger must not use them
const buildReq = () => ({
  params: { roleId: 'role-from-url' },
  body: {
    requestor: { requestorId: 'editor-1', role: 'Owner' },
    roleId: 'role-from-body',
    roleName: 'Name from body',
    permissions: ['fromBody'],
    role: 'Role from body',
    email: 'body@example.com',
  },
});
const savedRole = { roleName: 'Saved name', permissions: ['seeUsers', 'putRole'] };

describe('changedPermissionsLogger', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockLogEntries.length = 0;
    mockLatestLog = null;
    mockLatestLogError = null;
    mockEditorProfile = { email: 'editor@example.com' };
    mockEditorError = null;
    mockLogSave.mockResolvedValue(undefined);
  });

  it('saves one row from the saved role, the URL id and the signed-in editor', async () => {
    await changedPermissionsLogger(buildReq(), savedRole);

    expect(PermissionChangeLog.findOne).toHaveBeenCalledWith({ roleId: 'role-from-url' });
    expect(UserProfile.findById).toHaveBeenCalledWith('editor-1');
    expect(mockLogSave).toHaveBeenCalledTimes(1);
    expect(mockLogEntries[0]).toEqual(
      expect.objectContaining({
        roleId: 'role-from-url',
        roleName: 'Saved name',
        permissions: ['seeUsers', 'putRole'],
        permissionsAdded: ['seeUsers', 'putRole'],
        permissionsRemoved: [],
        requestorId: 'editor-1',
        requestorRole: 'Owner',
        requestorEmail: 'editor@example.com',
        logDateTime: expect.any(String),
      }),
    );
  });

  it('lists added and removed permissions against the latest row', async () => {
    mockLatestLog = { permissions: ['seeUsers', 'deleteRole'] };

    await changedPermissionsLogger(buildReq(), savedRole);

    expect(mockSort).toHaveBeenCalledWith({ logDateTime: -1 });
    expect(mockLogEntries[0]).toEqual(
      expect.objectContaining({
        permissionsAdded: ['putRole'],
        permissionsRemoved: ['deleteRole'],
      }),
    );
  });

  it('saves nothing when the permissions did not change', async () => {
    mockLatestLog = { permissions: ['seeUsers', 'putRole'] };

    await changedPermissionsLogger(buildReq(), savedRole);

    expect(mockLogSave).not.toHaveBeenCalled();
    expect(UserProfile.findById).not.toHaveBeenCalled();
  });

  it("uses 'unknown' when the editor's profile is not found", async () => {
    mockEditorProfile = null;

    await changedPermissionsLogger(buildReq(), savedRole);

    expect(mockLogEntries[0].requestorEmail).toBe('unknown');
  });

  it.each([
    [
      'reading the latest row',
      () => {
        mockLatestLogError = new Error('read failed');
      },
    ],
    [
      "reading the editor's email",
      () => {
        mockEditorError = new Error('read failed');
      },
    ],
    [
      'saving the row',
      () => {
        mockLogSave.mockRejectedValue(new Error('write failed'));
      },
    ],
  ])('resolves and logs the error when %s fails', async (_step, makeItFail) => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    makeItFail();

    await expect(changedPermissionsLogger(buildReq(), savedRole)).resolves.toBeUndefined();
    expect(consoleError).toHaveBeenCalledWith(
      'Error logging permission change:',
      expect.any(Error),
    );

    consoleError.mockRestore();
  });
});
