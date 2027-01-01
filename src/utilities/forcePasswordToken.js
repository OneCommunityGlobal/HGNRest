const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../config');

const TOKEN_TYPE = 'force_password';
const TOKEN_LIFETIME = '15m';

// Changes with the password, so each token works once
const passwordStamp = (user) =>
  crypto.createHmac('sha256', config.JWT_SECRET).update(user.password).digest('hex');

/**
 * Token for the Change Password page after a login with the default or a temporary password.
 * It has no userid, role, expiryTimestamp or email, so it never works as a login.
 */
const signForcePasswordToken = (user) =>
  jwt.sign({ type: TOKEN_TYPE, stamp: passwordStamp(user) }, config.JWT_SECRET, {
    subject: String(user._id),
    expiresIn: TOKEN_LIFETIME,
  });

/** @returns the claims, or null if the token is missing, expired or of another kind */
const verifyForcePasswordToken = (token) => {
  try {
    const claims = jwt.verify(token, config.JWT_SECRET);
    return claims.type === TOKEN_TYPE ? claims : null;
  } catch (error) {
    return null;
  }
};

/** @returns true once the password has changed since the token was made */
const isTokenUsed = (claims, user) => claims.stamp !== passwordStamp(user);

module.exports = { signForcePasswordToken, verifyForcePasswordToken, isTokenUsed };
