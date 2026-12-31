const express = require('express');

const router = express.Router();

const {
  rescheduleNotify,
  getReschedulePoll,
  submitRescheduleVote,
} = require('../controllers/rescheduleEventContoller');
const { requireRescheduleManager } = require('../middleware/rescheduleAccess');

// Only the activity's organizer or an Owner/Administrator may send reschedule notifications.
router.post('/:activityId/reschedule/notify', requireRescheduleManager, rescheduleNotify);
router.get('/:activityId/reschedule/poll', getReschedulePoll);
router.post('/:activityId/reschedule/vote', submitRescheduleVote);

module.exports = router;
