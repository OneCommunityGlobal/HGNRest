const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../../config');
const jwtVerificationLogic = require('../jwtVerificationLogic');
const {
  signForcePasswordToken,
  verifyForcePasswordToken,
  isTokenUsed,
} = require('../forcePasswordToken');

const user = { _id: '64a000000000000000000001', password: 'hash-before' };
const minutes = (count) => count * 60 * 1000;

describe('forcePasswordToken', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('names the user and hides the password hash', () => {
    const claims = verifyForcePasswordToken(signForcePasswordToken(user));

    expect(claims.sub).toBe(user._id);
    expect(claims.stamp).not.toContain(user.password);
  });

  it('works for 15 minutes', () => {
    const start = Date.now();
    const token = signForcePasswordToken(user);

    jest.spyOn(Date, 'now').mockReturnValue(start + minutes(14));
    expect(verifyForcePasswordToken(token)).not.toBeNull();

    Date.now.mockReturnValue(start + minutes(16));
    expect(verifyForcePasswordToken(token)).toBeNull();
  });

  it('works until the password changes', () => {
    const claims = verifyForcePasswordToken(signForcePasswordToken(user));

    expect(isTokenUsed(claims, user)).toBe(false);
    expect(isTokenUsed(claims, { ...user, password: 'hash-after' })).toBe(true);
  });

  it('never works as a login', () => {
    const token = signForcePasswordToken(user);
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn(), send: jest.fn() };
    jwtVerificationLogic(token, res);

    expect(res.status).toHaveBeenCalledWith(401);
    // No userid, role, expiryTimestamp or email, which the other token checks read
    expect(Object.keys(jwt.decode(token)).sort()).toEqual(['exp', 'iat', 'stamp', 'sub', 'type']);
  });

  it.each([
    ['a missing token', undefined],
    ['text that is not a token', 'not-a-token'],
    [
      'a token signed with another key',
      jwt.sign({ type: 'force_password' }, 'another-key', { subject: user._id }),
    ],
    [
      'a login token',
      jwt.sign({ userid: user._id, role: 'Volunteer' }, JWT_SECRET, { subject: user._id }),
    ],
  ])('refuses %s', (_name, token) => {
    expect(verifyForcePasswordToken(token)).toBeNull();
  });
});
