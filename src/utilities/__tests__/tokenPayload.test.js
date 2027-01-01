const config = require('../../config');
const { buildTokenPayload, tokenSignOptions } = require('../tokenPayload');

describe('tokenPayload', () => {
  const user = {
    _id: 'user-1',
    role: 'Owner',
    firstName: 'Ada',
    lastName: 'Lee',
    permissions: { frontPermissions: ['putRole'] },
    email: 'ada@example.org',
    password: 'never-in-a-token',
  };

  it('puts the same sign-in fields in every token, and never the password', () => {
    const payload = buildTokenPayload(user);
    expect(payload).toMatchObject({
      userid: 'user-1',
      role: 'Owner',
      firstName: 'Ada',
      lastName: 'Lee',
      permissions: { frontPermissions: ['putRole'] },
      access: { canAccessBMPortal: false },
      email: 'ada@example.org',
    });
    expect(payload).not.toHaveProperty('password');
    expect(new Date(payload.expiryTimestamp).getTime()).toBeGreaterThan(Date.now());
  });

  it('gives jwt.sign the configured lifetime', () => {
    expect(tokenSignOptions()).toEqual({
      expiresIn: `${config.TOKEN.Lifetime} ${config.TOKEN.Units}`,
    });
  });
});
