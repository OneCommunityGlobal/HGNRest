jest.mock('../../utilities/permissions', () => ({
  hasPermission: jest.fn(),
  canRequestorUpdateUser: jest.fn(),
}));
const mockRemoveCache = jest.fn();
jest.mock('../../utilities/nodeCache', () => () => ({ removeCache: mockRemoveCache }));

const { hasPermission, canRequestorUpdateUser } = require('../../utilities/permissions');
const UserProfile = require('../../models/userProfile');
const userProfileController = require('../userProfileController');

const memberId = '64a0000000000000000000ab';
const callerId = '64a0000000000000000000cd';
const newPicture = 'https://example.org/new.png';

const actions = [
  ['removeProfileImage', { $unset: { profilePic: '' } }, 'Image Removed'],
  [
    'updateProfileImageFromWebsite',
    { $set: { profilePic: newPicture }, $unset: { suggestedProfilePics: '' } },
    'Profile Updated',
  ],
];

// The stored profile is found only by its own id, in the forms the database accepts
const run = async (action, { role = 'Volunteer', caller = callerId, sentId = memberId } = {}) => {
  const stored = UserProfile.hydrate({ _id: memberId, role });
  const found = String(sentId).toLowerCase() === memberId ? stored : null;
  const model = {
    findById: jest.fn(() => ({ select: jest.fn().mockResolvedValue(found) })),
    updateOne: jest.fn().mockResolvedValue({ nModified: 1 }),
  };
  const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
  const requestor = { requestorId: caller, role: 'Volunteer' };
  const body = { requestor, user_id: sentId, selectedImage: newPicture };

  await userProfileController(model)[action]({ body }, res);

  expect(res.status).toHaveBeenCalledTimes(1);
  return { status: res.status.mock.calls[0][0], sent: res.send.mock.calls[0][0], model };
};

const allow = (...keys) =>
  hasPermission.mockImplementation(async (_requestor, key) => keys.includes(key));

describe.each(actions)('%s', (action, update, message) => {
  beforeEach(() => {
    jest.clearAllMocks();
    allow();
    canRequestorUpdateUser.mockResolvedValue(true);
  });

  it.each([
    ['the person', 'Volunteer', { caller: memberId }, []],
    ['an Owner on their own profile', 'Owner', { caller: memberId }, []],
    ['an Edit User Profile holder', 'Volunteer', {}, ['putUserProfile']],
    ['an Add/Delete/Edit Owners holder on an Owner', 'Owner', {}, ['addDeleteEditOwners']],
    [
      'an Add/Delete/Edit Owners holder on an Administrator',
      'Administrator',
      {},
      ['addDeleteEditOwners'],
    ],
  ])('saves the change for %s', async (_name, role, caller, keys) => {
    allow(...keys);
    const { status, sent, model } = await run(action, { role, ...caller });

    expect([status, sent]).toEqual([200, { message }]);
    expect(model.updateOne).toHaveBeenCalledTimes(1);
    const [filter, change] = model.updateOne.mock.calls[0];
    expect(String(filter._id)).toBe(memberId);
    expect(change).toEqual(update);
    expect(mockRemoveCache).toHaveBeenCalledWith(`user-${memberId}`);
  });

  it.each([
    ['another person', 'Volunteer', []],
    ['an Edit User Profile holder on an Owner', 'Owner', ['putUserProfile']],
    ['an Edit User Profile holder on an Administrator', 'Administrator', ['putUserProfile']],
    ['a Manage Admin Links holder', 'Volunteer', ['manageAdminLinks', 'editTeamCode']],
  ])('refuses %s', async (_name, role, keys) => {
    allow(...keys);
    const { status, model } = await run(action, { role });

    expect(status).toBe(403);
    expect(model.updateOne).not.toHaveBeenCalled();
    expect(mockRemoveCache).not.toHaveBeenCalled();
  });

  it('refuses a protected account, checked by its stored id', async () => {
    allow('putUserProfile', 'addDeleteEditOwners');
    canRequestorUpdateUser.mockResolvedValue(false);
    const { status, model } = await run(action, { sentId: memberId.toUpperCase() });

    expect(status).toBe(403);
    expect(canRequestorUpdateUser).toHaveBeenCalledWith(callerId, memberId);
    expect(model.updateOne).not.toHaveBeenCalled();
  });

  it('saves to the stored profile, also when the id is sent in capitals', async () => {
    allow('putUserProfile');
    const { model } = await run(action, { sentId: memberId.toUpperCase() });

    expect(String(model.updateOne.mock.calls[0][0]._id)).toBe(memberId);
    expect(mockRemoveCache).toHaveBeenCalledWith(`user-${memberId}`);
  });

  it('answers 404 when there is no such user', async () => {
    allow('putUserProfile');
    const { status, model } = await run(action, { sentId: '64a0000000000000000000ff' });

    expect(status).toBe(404);
    expect(model.updateOne).not.toHaveBeenCalled();
  });
});
