const express = require('express');
const attendanceController = require('../controllers/attendanceController');

const router = express.Router();
const controller = attendanceController();
const authenticateHelpRequest = require('../middleware/authenticateHelpRequest');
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
// Self on-site check-in is deferred to P3-ATT-01, which adds verified on-site check-in. Until
// then attendance is recorded only through the manager-only routes below.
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
