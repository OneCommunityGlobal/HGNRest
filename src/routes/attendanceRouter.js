const express = require('express');
const attendanceController = require('../controllers/attendanceController');

const router = express.Router();
const controller = attendanceController();
const authenticateHelpRequest = require('../middleware/authenticateHelpRequest');
const { requireCommunityEventAccess } = require('../middleware/communityEventAccess');
const { canCorrectAttendance } = require('../constants/communityPortalRoles');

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

router.get('/attendance/event/:eventId', controller.getAttendanceByEvent);
router.get('/attendance/event/:eventId/summary', controller.getAttendanceSummary);
router.get('/attendance/event/:eventId/mock', controller.getMockAttendanceForEvent);
// On-site check-in: any signed-in portal user (e.g. a Visitor) checks *themselves* in. The
// participant is always the token's user, so this cannot be used to mark someone else.
router.post(
  '/attendance/event/:eventId/check-in',
  requireCommunityEventAccess,
  controller.selfCheckIn,
);
router.post(
  '/attendance',
  authenticateHelpRequest,
  requireAttendanceManager,
  controller.createAttendanceLog,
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
