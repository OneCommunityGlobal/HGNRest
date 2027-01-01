const moment = require('moment');
const config = require('../config');

/**
 * The claims inside a sign-in token. Login and the token refresh both use this,
 * so a refreshed token carries the same fields as a new one.
 */
const buildTokenPayload = (user) => ({
  userid: user._id,
  role: user.role,
  firstName: user.firstName,
  lastName: user.lastName,
  permissions: user.permissions,
  access: {
    canAccessBMPortal: false,
  },
  email: user.email,
  expiryTimestamp: moment().add(config.TOKEN.Lifetime, config.TOKEN.Units).toISOString(),
});

/** jwt.sign options: the same lifetime as the expiryTimestamp claim. */
const tokenSignOptions = () => ({
  expiresIn: `${config.TOKEN.Lifetime} ${config.TOKEN.Units}`,
});

module.exports = { buildTokenPayload, tokenSignOptions };
