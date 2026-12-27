const mongoose = require('mongoose');
const RescheduleEvent = require('../models/rescheduleEvent');
const Event = require('../models/event');
const { hasPermission } = require('../utilities/permissions');
const logger = require('../startup/logger');
const { getRequestor, canManageEvent } = require('../utilities/communityEventAuthorization');
const { COMMUNITY_PORTAL_PERMISSIONS: CP } = require('../constants/communityPortalRoles');

// Numeric ids are the controller's local mock activity (never accepted in production).
const isMockActivityId = (activityId) =>
  process.env.NODE_ENV !== 'production' && /^\d+$/.test(String(activityId));

/**
 * Finds who organizes the activity. Reschedule polls are stored for RescheduleEvent records
 * (organizer field); Community Portal events (createdBy) are checked too so an event id can
 * never slip past the ownership check.
 */
const findActivityOrganizer = async (activityId) => {
  const rescheduleEvent = await RescheduleEvent.findById(activityId).select('organizer').lean();
  if (rescheduleEvent) return { found: true, organizer: rescheduleEvent.organizer };
  const event = await Event.findById(activityId).select('createdBy').lean();
  if (event) return { found: true, organizer: event.createdBy };
  return { found: false, organizer: null };
};

/**
 * Guards POST /:activityId/reschedule/notify. Only the activity's organizer (with
 * manageOwnCommunityEvents) or someone with manageAllCommunityEvents (Owner/Administrator) may
 * create a reschedule poll and email the participants. Runs before the controller, so no
 * notification is sent for a rejected request.
 */
const requireRescheduleManager = async (req, res, next) => {
  try {
    const { activityId } = req.params;
    const requestor = getRequestor(req);
    if (!requestor) {
      return res.status(401).json({ message: 'Sign in to reschedule an activity' });
    }

    if (isMockActivityId(activityId)) {
      // The mock activity has no real organizer; only full event managers may use it.
      if (await hasPermission(requestor, CP.MANAGE_ALL_EVENTS)) return next();
      return res.status(403).json({ message: 'You can only reschedule activities you organize' });
    }

    if (!mongoose.isValidObjectId(activityId)) {
      return res.status(400).json({ message: 'Invalid activity id' });
    }

    const { found, organizer } = await findActivityOrganizer(activityId);
    if (!found) {
      return res.status(404).json({ message: 'Activity not found' });
    }
    if (!(await canManageEvent(requestor, { createdBy: organizer }))) {
      return res.status(403).json({ message: 'You can only reschedule activities you organize' });
    }
    return next();
  } catch (error) {
    logger.logException(error, 'requireRescheduleManager', { activityId: req.params?.activityId });
    return res.status(500).json({ message: 'Failed to check activity access' });
  }
};

module.exports = { requireRescheduleManager };
