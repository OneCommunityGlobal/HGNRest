const express = require('express');
const attendanceController = require('../controllers/attendanceController');
const attendanceCheckInController = require('../controllers/attendanceCheckInController');
const { hasPermission } = require('../utilities/permissions');
const logger = require('../startup/logger');

const router = express.Router();
const controller = attendanceController();
const checkInController = attendanceCheckInController();
const authenticateHelpRequest = require('../middleware/authenticateHelpRequest');
const {
  canCorrectAttendance,
  COMMUNITY_PORTAL_PERMISSIONS,
} = require('../constants/communityPortalRoles');

// Manual attendance correction: Owners and Administrators only (Visitors, Activity Organizers,
// Resource Managers and every other role get 403).
const requireAttendanceManager = (req, res, next) => {
  if (!req.user || !canCorrectAttendance(req.user.role)) {
    return res.status(403).json({
      message: 'Access denied. Insufficient permissions.',
    });
  }

  next();
};

// On-site scanning is separate from manual correction: Owners and
// Administrators can always scan, and other roles (e.g. Activity Organizer)
// can be granted the checkInEventAttendees permission. Scanning only marks a
// valid, event-bound code as checked in; it never edits other records.
const requireCheckInScanner = async (req, res, next) => {
  try {
    if (!req.user) {
      return res.status(401).json({ message: 'Authentication required.' });
    }

    const isManager = ['Owner', 'Administrator'].includes(req.user.role);
    if (isManager || (await hasPermission(req.user, COMMUNITY_PORTAL_PERMISSIONS.CHECK_IN_ATTENDEES))) {
      return next();
    }

    return res.status(403).json({
      message: 'Access denied. You are not allowed to scan event check-ins.',
    });
  } catch (error) {
    logger.logException(error);
    return res.status(500).json({ message: 'Unable to verify check-in permission.' });
  }
};

router.get('/attendance/event/:eventId', controller.getAttendanceByEvent);
router.get('/attendance/event/:eventId/summary', controller.getAttendanceSummary);
router.get('/attendance/event/:eventId/mock', controller.getMockAttendanceForEvent);
// Self on-site check-in is deferred to P3-ATT-01, which adds verified on-site check-in. Until
// then attendance is recorded only through the manager-only routes below.
router.post(
  '/attendance',
  authenticateHelpRequest,
  requireAttendanceManager,
  controller.createAttendanceLog,
);

router.post(
  '/attendance/event/:eventId/check-in',
  authenticateHelpRequest,
  requireCheckInScanner,
  checkInController.checkInByCode,
);

router.get(
  '/attendance/event/:eventId/check-in-codes',
  authenticateHelpRequest,
  requireCheckInScanner,
  checkInController.getCheckInCodes,
);

router.get(
  '/attendance/event/:eventId/my-check-in-code',
  authenticateHelpRequest,
  checkInController.getMyCheckInCode,
);

router.post(
  '/attendance/event/:eventId/seed',
  authenticateHelpRequest,
  requireAttendanceManager,
  controller.seedAttendanceForEvent,
);

router.put(
  '/attendance/:attendanceId',
  authenticateHelpRequest,
  requireAttendanceManager,
  controller.updateAttendanceLog,
);

router.delete(
  '/attendance/:attendanceId',
  authenticateHelpRequest,
  requireAttendanceManager,
  controller.deleteAttendanceLog,
);

module.exports = router;
module.exports.requireAttendanceManager = requireAttendanceManager;
module.exports.requireCheckInScanner = requireCheckInScanner;
