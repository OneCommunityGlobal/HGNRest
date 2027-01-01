const jwt = require('jsonwebtoken');
const moment = require('moment');
const config = require('../../config');
const authenticate = require('../authenticate');

const tokenWith = (claims) => jwt.sign(claims, config.JWT_SECRET);

// Runs the timer connection's sign-in check and returns its callback
const connect = (token) => {
  const done = jest.fn();
  authenticate({ headers: token ? { 'sec-websocket-protocol': token } : {} }, done);
  return done;
};

describe('timer connection sign-in check', () => {
  const user = { userid: 'user-1', role: 'Volunteer' };

  it('accepts a token whose end time is still ahead', () => {
    const token = tokenWith({ ...user, expiryTimestamp: moment().add(1, 'day').toISOString() });
    expect(connect(token)).toHaveBeenCalledWith(null, 'user-1');
  });

  it('refuses a token whose end time has passed, even with no exp claim', () => {
    const token = tokenWith({
      ...user,
      expiryTimestamp: moment().subtract(1, 'minute').toISOString(),
    });
    expect(connect(token)).toHaveBeenCalledWith('401 Unauthorized', null);
  });

  it('refuses a token with no end time', () => {
    expect(connect(tokenWith(user))).toHaveBeenCalledWith('401 Unauthorized', null);
  });

  it('refuses a missing or forged token', () => {
    expect(connect(undefined)).toHaveBeenCalledWith('401 Unauthorized', null);
    expect(connect('not-a-token')).toHaveBeenCalledWith('401 Unauthorized', null);
  });
});
