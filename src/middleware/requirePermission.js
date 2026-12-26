const { hasPermission } = require('../utilities/permissions');
const logger = require('../startup/logger');

const LISTING_AND_BIDDING_ADVANCED_ACCESS = 'listingAndBiddingAdvancedAccess';

/**
 * Express middleware factory that only lets requests through when the authenticated requestor
 * (set on req.body.requestor by the global JWT middleware) holds `action`.
 *
 * Mount it before body-replacing middleware such as multer, which overwrites req.body.
 */
const requirePermission = (action) => async (req, res, next) => {
  const requestor = req.body?.requestor;
  if (!requestor?.requestorId) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  try {
    if (!(await hasPermission(requestor, action))) {
      return res.status(403).json({ error: `You do not have the ${action} permission.` });
    }
    return next();
  } catch (error) {
    logger.logException(error, `requirePermission(${action}) failed`);
    return res.status(500).json({ error: 'Failed to verify permissions.' });
  }
};

// Listing and Bidding admin operations: create/update/delete listings, bidding listings and
// villages, and setting bid deadlines. Browsing, bidding, booking and payments stay open to users.
const requireListingAndBiddingAdvancedAccess = requirePermission(
  LISTING_AND_BIDDING_ADVANCED_ACCESS,
);

module.exports = {
  requirePermission,
  requireListingAndBiddingAdvancedAccess,
  LISTING_AND_BIDDING_ADVANCED_ACCESS,
};
