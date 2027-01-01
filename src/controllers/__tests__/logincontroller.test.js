const bcrypt = require('bcryptjs');
const { Types } = require('mongoose');
const userProfile = require('../../models/userProfile');
const { verifyForcePasswordToken } = require('../../utilities/forcePasswordToken');
const { login } = require('../logincontroller')();

const userId = new Types.ObjectId();
const defaultPassword = 'Default-1';
const temporaryPassword = 'Temporary-1';
const ownPassword = 'Own-1';

// Logs in with the typed password; the account holds the stored one
const logIn = async ({ typed, stored = ownPassword, resetPwd }) => {
  jest.spyOn(userProfile, 'findOne').mockResolvedValue({
    _id: userId,
    email: 'sam@example.org',
    role: 'Volunteer',
    isActive: true,
    password: bcrypt.hashSync(stored, 4),
    resetPwd,
  });
  const res = { status: jest.fn().mockReturnThis(), send: jest.fn(), json: jest.fn() };
  await login({ body: { email: 'sam@example.org', password: typed } }, res);
  return { status: res.status.mock.calls[0][0], answer: res.send.mock.calls[0][0] };
};

describe('login', () => {
  const realEnv = process.env;

  beforeAll(() => {
    process.env = {
      ...realEnv,
      DEF_PWD: defaultPassword,
      TOKEN_LIFETIME: '10',
      TOKEN_LIFETIME_UNITS: 'days',
    };
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(() => {
    process.env = realEnv;
  });

  it.each([
    ['the default password', { typed: defaultPassword, stored: defaultPassword }],
    ['a temporary password', { typed: temporaryPassword, resetPwd: temporaryPassword }],
  ])('gives a token for the Change Password page after %s', async (_name, account) => {
    const { status, answer } = await logIn(account);

    expect(status).toBe(200);
    expect(answer).toEqual({ new: true, userId, forcePasswordToken: expect.any(String) });
    expect(verifyForcePasswordToken(answer.forcePasswordToken).sub).toBe(String(userId));
  });

  it('gives only the login token after the own password', async () => {
    const { status, answer } = await logIn({ typed: ownPassword });

    expect(status).toBe(200);
    expect(answer).toEqual({ token: expect.any(String) });
    expect(verifyForcePasswordToken(answer.token)).toBeNull();
  });

  it('gives no token after a wrong password', async () => {
    const { status, answer } = await logIn({ typed: 'Wrong-1', resetPwd: temporaryPassword });

    expect(status).toBe(404);
    expect(answer).toEqual({ message: 'Invalid password.' });
  });
});
