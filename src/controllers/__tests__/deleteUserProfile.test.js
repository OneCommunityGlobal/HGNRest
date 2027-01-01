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

jest.mock('../../models/followUp', () => ({ findOneAndDelete: jest.fn().mockResolvedValue(null) }));
jest.mock('../../models/timeentry', () => ({ updateMany: jest.fn().mockResolvedValue({}) }));

const { hasPermission, canRequestorUpdateUser } = require('../../utilities/permissions');
const followUp = require('../../models/followUp');
const TimeEntry = require('../../models/timeentry');
const userProfileController = require('../userProfileController');

const memberId = '64a000000000000000000001';
const requestorId = '64a000000000000000000002';
const administrator = { requestorId, role: 'Administrator', permissions: { frontPermissions: [] } };

const makeResponse = () => {
  const response = { status: jest.fn(), send: jest.fn() };
  response.status.mockReturnValue(response);
  return response;
};

const makeSubject = (role) => {
  const stored = {
    _id: memberId,
    email: 'member@example.com',
    role,
    toObject: () => ({ _id: memberId, email: 'member@example.com', role }),
  };
  const model = {
    findById: jest.fn().mockResolvedValue(stored),
    findOne: jest.fn().mockResolvedValue({ _id: '64a000000000000000000003' }),
    deleteOne: jest.fn().mockResolvedValue({}),
  };
  return { model, deleteUserProfile: userProfileController(model).deleteUserProfile };
};

// The page sends the option and the user id, never the role
const makeRequest = (option) => ({ body: { option, userId: memberId, requestor: administrator } });

// Delete Users is granted; Add/Delete/Edit Owners as given
const allowOwnerEdits = (canEditOwners) =>
  hasPermission.mockImplementation(async (_requestor, key) =>
    key === 'addDeleteEditOwners' ? canEditOwners : true,
  );

describe('deleteUserProfile', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    canRequestorUpdateUser.mockResolvedValue(true);
  });

  it.each(['delete', 'archive'])(
    'refuses to %s an Owner without Add/Delete/Edit Owners',
    async (option) => {
      allowOwnerEdits(false);
      const { model, deleteUserProfile } = makeSubject('Owner');
      const res = makeResponse();

      await deleteUserProfile(makeRequest(option), res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(model.findOne).not.toHaveBeenCalled();
      expect(model.deleteOne).not.toHaveBeenCalled();
      expect(followUp.findOneAndDelete).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['a list of ids', [memberId, '64a000000000000000000004']],
    ['an object', { $ne: null }],
    ['a malformed id', '64a00000000000000000001'],
  ])(
    'refuses a user id given as %s, before reading or writing anything',
    async (_label, userId) => {
      allowOwnerEdits(false);
      const { model, deleteUserProfile } = makeSubject('Volunteer');
      const res = makeResponse();

      await deleteUserProfile(
        { body: { option: 'archive', userId, requestor: administrator } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(model.findById).not.toHaveBeenCalled();
      expect(model.findOne).not.toHaveBeenCalled();
      expect(TimeEntry.updateMany).not.toHaveBeenCalled();
      expect(model.deleteOne).not.toHaveBeenCalled();
      expect(followUp.findOneAndDelete).not.toHaveBeenCalled();
    },
  );

  it('deletes an Owner for someone with Add/Delete/Edit Owners', async () => {
    allowOwnerEdits(true);
    const { model, deleteUserProfile } = makeSubject('Owner');
    const res = makeResponse();

    await deleteUserProfile(makeRequest('delete'), res);

    expect(model.deleteOne).toHaveBeenCalledWith({ _id: memberId });
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('deletes someone who is not an Owner without asking for Add/Delete/Edit Owners', async () => {
    allowOwnerEdits(false);
    const { model, deleteUserProfile } = makeSubject('Volunteer');
    const res = makeResponse();

    await deleteUserProfile(makeRequest('delete'), res);

    expect(hasPermission).not.toHaveBeenCalledWith(expect.anything(), 'addDeleteEditOwners');
    expect(model.deleteOne).toHaveBeenCalledWith({ _id: memberId });
    expect(res.status).toHaveBeenCalledWith(200);
  });
});
