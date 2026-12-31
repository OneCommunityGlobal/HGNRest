const jwt = require('jsonwebtoken');
const config = require('../config');
const { isPayloadCurrent } = require('../utilities/jwtVerificationLogic');

/**
 * Checks the token the timer connection sends. Calls done(null, userId) for a real token
 * that has not reached its end time, otherwise done('401 Unauthorized', null).
 */
const authenticate = (req, done) => {
  const authToken = req.headers?.['sec-websocket-protocol'];
  if (!authToken) {
    done('401 Unauthorized', null);
    return;
  }

  let payload;
  try {
    payload = jwt.verify(authToken, config.JWT_SECRET);
  } catch (error) {
    done('401 Unauthorized', null);
    return;
  }
  // Same rule as web requests, so the token's end time (expiryTimestamp) counts here too
  if (!isPayloadCurrent(payload)) {
    done('401 Unauthorized', null);
    return;
  }
  done(null, payload.userid);
};

module.exports = authenticate;
