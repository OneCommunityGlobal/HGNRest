const mongoose = require('mongoose');
const Event = require('../models/event');
const { COMMUNITY_PORTAL_PERMISSIONS: CP } = require('../constants/communityPortalRoles');
const { hasPermission } = require('./permissions');

/**
 * The authenticated caller. The global auth middleware puts the verified token claims on both
 * req.user and req.body.requestor; neither can be set by the client.
 */
const getRequestor = (req) => {
  const requestor = req.body?.requestor || req.user;
  if (!requestor) return null;
  const requestorId = requestor.requestorId || requestor.userid || requestor._id;
  return requestorId ? { ...requestor, requestorId: String(requestorId) } : null;
};

const sameId = (a, b) => Boolean(a) && Boolean(b) && String(a) === String(b);

/**
 * True when the requestor may manage this event: anyone with manageAllCommunityEvents
 * (Owner/Administrator), or the event's creator while they hold manageOwnCommunityEvents.
 */
const canManageEvent = async (requestor, event) => {
  if (!requestor || !event) return false;
  if (await hasPermission(requestor, CP.MANAGE_ALL_EVENTS)) return true;
  if (!sameId(event.createdBy, requestor.requestorId)) return false;
  return hasPermission(requestor, CP.MANAGE_OWN_EVENTS);
};

/**
 * True when the requestor may update this resource of the event: event managers, or a
 * Resource Manager the resource is assigned to (resource.managedBy).
 */
const canManageEventResource = async (requestor, event, resource) => {
  if (!requestor || !event || !resource) return false;
  if (await canManageEvent(requestor, event)) return true;
  if (!sameId(resource.managedBy, requestor.requestorId)) return false;
  return hasPermission(requestor, CP.MANAGE_ASSIGNED_RESOURCES);
};

/**
 * Express middleware: loads the event named by req.params[paramName] and lets the request through
 * only when the requestor manages it. The loaded event is left on req.communityEvent.
 */
const requireEventManager =
  (paramName = 'id') =>
  async (req, res, next) => {
    try {
      const eventId = req.params[paramName];
      if (!mongoose.Types.ObjectId.isValid(eventId)) {
        return res.status(400).json({ error: 'Invalid event id' });
      }
      const event = await Event.findById(eventId);
      if (!event) {
        return res.status(404).json({ error: 'Event not found' });
      }
      const requestor = getRequestor(req);
      if (!(await canManageEvent(requestor, event))) {
        return res.status(403).json({ error: 'You can only manage events you organize' });
      }
      req.communityEvent = event;
      return next();
    } catch (error) {
      return res
        .status(500)
        .json({ error: 'Failed to check event access', details: error.message });
    }
  };

/** Express middleware: lets the request through only when the requestor holds `permission`. */
const requireCommunityPermission = (permission) => async (req, res, next) => {
  try {
    if (!(await hasPermission(getRequestor(req), permission))) {
      return res.status(403).json({ error: 'Access denied. Insufficient permissions.' });
    }
    return next();
  } catch (error) {
    return res.status(500).json({ error: 'Failed to check permissions', details: error.message });
  }
};

module.exports = {
  getRequestor,
  canManageEvent,
  canManageEventResource,
  requireEventManager,
  requireCommunityPermission,
};
