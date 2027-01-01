const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const config = require('../config');
const userProfile = require('../models/userProfile');
const { signForcePasswordToken } = require('../utilities/forcePasswordToken');
const { forcePwd } = require('./forcePwdController')(userProfile);

const ownId = '65cf6c3706d8ac105827bb2e';
const otherId = '65cf6c3706d8ac105827bb2f';
const newPassword = 'newPasswordReset1';
const logInAgain = { error: 'Please log in again to set your password' };

const makeUser = (changes) => ({
  _id: ownId,
  password: 'fakeHash',
  set: jest.fn(),
  save: jest.fn().mockResolvedValue({}),
  ...changes,
});

// Sends the form with a token for ownId and another id in the body
const submit = async ({ user = makeUser(), token = signForcePasswordToken(makeUser()) } = {}) => {
  const findById = jest.spyOn(userProfile, 'findById').mockResolvedValue(user);
  const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
  await forcePwd(
    { headers: { authorization: token }, body: { userId: otherId, newpassword: newPassword } },
    res,
  );
  return { findById, res };
};

const expectAnswer = (res, status, message) => {
  expect(res.status.mock.calls).toEqual([[status]]);
  expect(res.send.mock.calls).toEqual([[message]]);
};

describe('ForcePwdController Unit Tests', () => {
  beforeEach(() => {
    jest.spyOn(bcrypt, 'compare').mockResolvedValue(false);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test.each([
    ['without a token', ''],
    ['with a login token', jwt.sign({ userid: ownId, role: 'Volunteer' }, config.JWT_SECRET)],
  ])('Returns a 401 %s, before reading the database', async (_name, token) => {
    const { findById, res } = await submit({ token });

    expectAnswer(res, 401, logInAgain);
    expect(findById).not.toHaveBeenCalled();
  });

  test('Returns a 401 if the password has changed since the token was made', async () => {
    const user = makeUser({ password: 'hashAfterTheChange' });
    const { res } = await submit({ user });

    expectAnswer(res, 401, logInAgain);
    expect(user.save).not.toHaveBeenCalled();
  });

  test('Takes the account from the token', async () => {
    const { findById } = await submit();

    expect(findById).toHaveBeenCalledTimes(1);
    expect(findById).toHaveBeenCalledWith(ownId, 'password');
  });

  test('Returns a 404 if the user does not exist', async () => {
    const { res } = await submit({ user: null });

    expectAnswer(res, 404, { error: 'User not found' });
  });

  test('Returns a 400 if the new password is the current one', async () => {
    bcrypt.compare.mockResolvedValue(true);
    const user = makeUser();
    const { res } = await submit({ user });

    expectAnswer(res, 400, { error: 'Please do not use default password' });
    expect(user.save).not.toHaveBeenCalled();
  });

  test('Returns a 200 OK status with a success message "password Reset" and ends the temporary password', async () => {
    const user = makeUser();
    const { res } = await submit({ user });

    expectAnswer(res, 200, { message: 'password Reset' });
    expect(user.set.mock.calls).toStrictEqual([[{ password: newPassword, resetPwd: undefined }]]);
    expect(user.save).toHaveBeenCalledTimes(1);
  });

  test('Returns a 500 Internal Error if finding userProfile throws an error', async () => {
    const { res } = await submit({ user: Promise.reject(new Error('no database')) });

    expectAnswer(res, 500, { error: 'Error happened when finding user' });
  });

  test('Returns a 500 Internal Error status if new password fails to save', async () => {
    const user = makeUser({ save: jest.fn().mockRejectedValue(new Error('not saved')) });
    const { res } = await submit({ user });

    expectAnswer(res, 500, { error: 'Error happened when saving user' });
  });
});
