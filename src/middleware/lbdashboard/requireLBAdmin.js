const jwt = require('jsonwebtoken');
const moment = require('moment');
const config = require('../../config');
const { hasPermission } = require('../../utilities/permissions');
const { LISTING_AND_BIDDING_ADVANCED_ACCESS } = require('../requirePermission');

const ADMIN_ROLES = ['Administrator', 'Owner'];
const BEARER_PREFIX = 'Bearer ';

const getToken = (authHeader) => {
  if (!authHeader || typeof authHeader !== 'string') return null;
  const trimmed = authHeader.trim();
  if (!trimmed) return null;
  return trimmed.startsWith(BEARER_PREFIX) ? trimmed.slice(BEARER_PREFIX.length).trim() : trimmed;
};

const verifyPayload = (token) => {
  const payload = jwt.verify(token, config.JWT_SECRET, (err, decoded) => (err ? null : decoded));
  if (!payload || !payload.userid || !payload.role || !payload.expiryTimestamp) return null;

  const isExpired =
    !moment(payload.expiryTimestamp).isValid() || moment().isAfter(payload.expiryTimestamp);
  if (isExpired) return null;

  return {
    userId: payload.userid,
    role: payload.role,
    permissions: payload.permissions,
  };
};

/**
 * Guards the LB dashboard admin routes (/api/lbdashboard/admin/*).
 * Verifies the signed JWT and expiryTimestamp (matching jwtVerificationLogic) and authorizes
 * Administrator/Owner roles or users granted the listingAndBiddingAdvancedAccess permission:
 *   401 { error: 'Authentication required' }
 *   403 { error: 'Admin access required' }
 */
const requireLBAdmin = async (req, res, next) => {
  const authHeader =
    typeof req.header === 'function' ? req.header('Authorization') : req.headers?.authorization;
  const token = getToken(authHeader);
  const verified = token ? verifyPayload(token) : null;

  if (!verified) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const resolvedUser = {
    requestorId: verified.userId,
    role: verified.role,
    permissions: verified.permissions,
  };

  const isAllowed =
    ADMIN_ROLES.includes(resolvedUser.role) ||
    (await hasPermission(resolvedUser, LISTING_AND_BIDDING_ADVANCED_ACCESS));

  if (!isAllowed) {
    return res.status(403).json({ error: 'Admin access required' });
  }

  req.user = resolvedUser;
  return next();
};

module.exports = { requireLBAdmin, ADMIN_ROLES, LISTING_AND_BIDDING_ADVANCED_ACCESS };
