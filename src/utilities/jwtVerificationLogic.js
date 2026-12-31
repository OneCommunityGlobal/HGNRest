const moment = require('moment');
const jwt = require('jsonwebtoken');
const config = require('../config');

// A token is usable only with a user id, a role and an expiryTimestamp that has not passed
const isPayloadCurrent = (payload) => {
  const hasValidTimestamp = payload?.expiryTimestamp && moment(payload.expiryTimestamp).isValid();
  const isExpired = !hasValidTimestamp || moment().isAfter(payload.expiryTimestamp);
  return Boolean(payload?.userid && payload?.role && !isExpired);
};

const jwtVerificationLogic = (authHeader, res) => {
  if (!authHeader) {
    return res.status(401).json({ error: 'Unauthorized request: No header' });
  }

  let authToken = authHeader;
  if (authHeader.startsWith('Bearer ')) {
    [, authToken] = authHeader.split(' ');
  }

  let payload;
  try {
    payload = jwt.verify(authToken, config.JWT_SECRET);
  } catch (error) {
    return res.status(401).json({ error: 'Invalid token' });
  }
  if (!isPayloadCurrent(payload)) {
    return res.status(401).send('Unauthorized request: Token expired or invalid payload');
  }

  return payload;
};

module.exports = jwtVerificationLogic;
module.exports.isPayloadCurrent = isPayloadCurrent;
