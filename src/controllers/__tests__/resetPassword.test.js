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

jest.mock('../../utilities/emailSender', () => jest.fn());

const mongoose = require('mongoose');
const { hasPermission, canRequestorUpdateUser } = require('../../utilities/permissions');
const emailSender = require('../../utilities/emailSender');
const userProfileController = require('../userProfileController');

const memberId = '64a000000000000000000001';
const requestorId = '64a000000000000000000002';

const makeResponse = () => {
  const response = { status: jest.fn(), send: jest.fn() };
  response.status.mockReturnValue(response);
  return response;
};

// findById(...).select(...).exec() loads the requestor first, then the target
const makeSubject = (role = 'Volunteer') => {
  const requestorRecord = {
    _id: requestorId,
    firstName: 'Ada',
    lastName: 'Admin',
    email: 'admin@example.com',
    role: 'Administrator',
  };
  const target = {
    _id: new mongoose.Types.ObjectId(memberId),
    firstName: 'Sam',
    lastName: 'Member',
    email: 'member@example.com',
    role,
    save: jest.fn().mockResolvedValue(true),
  };
  const query = (doc) => ({
    select: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(doc) }),
  });
  const model = {
    findById: jest
      .fn()
      .mockReturnValueOnce(query(requestorRecord))
      .mockReturnValueOnce(query(target)),
  };
  return { target, resetPassword: userProfileController(model).resetPassword };
};

const makeRequest = (userId = memberId) => ({
  params: { userId },
  body: {
    requestor: { requestorId, role: 'Administrator', permissions: { frontPermissions: [] } },
    newpassword: 'Fake-Test-Value-1',
    confirmnewpassword: 'Fake-Test-Value-1',
  },
});

describe('resetPassword', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    hasPermission.mockResolvedValue(true);
    canRequestorUpdateUser.mockResolvedValue(true);
  });

  it('refuses a protected account for someone not on the allowed list', async () => {
    canRequestorUpdateUser.mockResolvedValue(false);
    const { target, resetPassword } = makeSubject('Owner');
    const res = makeResponse();

    await resetPassword(makeRequest(), res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(target.save).not.toHaveBeenCalled();
    expect(emailSender).not.toHaveBeenCalled();
  });

  it.each([
    ['a person without Update Password', 403, {}, { allowed: ['addDeleteEditOwners'] }],
    ['an id that is not a user id', 400, { params: { userId: 'not-an-id' } }],
    ['a missing new password', 400, { newpassword: '' }],
    ['a missing second password', 400, { confirmnewpassword: undefined }],
    ['two different passwords', 400, { confirmnewpassword: 'Fake-Test-Value-2' }],
    [
      "an Owner's password without Add/Delete/Edit Owners",
      403,
      {},
      { role: 'Owner', allowed: ['updatePassword'] },
    ],
  ])('refuses %s with %i', async (_name, status, changes, { role, allowed } = {}) => {
    if (allowed) hasPermission.mockImplementation(async (_requestor, key) => allowed.includes(key));
    const { params, ...body } = changes;
    const { target, resetPassword } = makeSubject(role);
    const req = makeRequest();
    const res = makeResponse();

    await resetPassword({ params: params || req.params, body: { ...req.body, ...body } }, res);

    expect(res.status.mock.calls).toEqual([[status]]);
    expect(res.send).toHaveBeenCalledTimes(1);
    expect(target.save).not.toHaveBeenCalled();
    expect(emailSender).not.toHaveBeenCalled();
  });

  it('checks protected accounts by the stored id, also when the link uses capitals', async () => {
    const { resetPassword } = makeSubject();
    const res = makeResponse();

    await resetPassword(makeRequest(memberId.toUpperCase()), res);

    expect(canRequestorUpdateUser).toHaveBeenCalledWith(requestorId, memberId);
  });

  it('resets the password of an account that is not protected', async () => {
    const { target, resetPassword } = makeSubject();
    const res = makeResponse();

    await resetPassword(makeRequest(), res);

    expect(target.save).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith({ message: 'Password Reset' });
  });
});
