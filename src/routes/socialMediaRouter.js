const express = require('express');
const { hasPermission } = require('../utilities/permissions');
const controller = require('../controllers/socialMediaControllers');

const router = express.Router();
router.get('/pinterest/auth/callback', controller.handlePinterestCallback);
router.use('/pinterest', async (req, res, next) => {
  try {
    if (!req.user || !(await hasPermission(req.user, 'sendEmails'))) return res.sendStatus(403);
    return next();
  } catch (error) {
    return next(error);
  }
});
router.post('/pinterest/auth', (req, res) => {
  if (req.user.role !== 'Owner') return res.sendStatus(403);
  return controller.initiatePinterestAuth(req, res);
});
router.post('/pinterest/createPin', controller.createPin);
router.post('/pinterest/schedule', controller.schedulePin);
router.get('/pinterest/schedule', controller.fetchScheduledPin);
router.put('/pinterest/schedule/:id', controller.schedulePin);
router.post('/pinterest/schedule/:id/publish', controller.publishScheduledPin);
router.delete('/pinterest/schedule/:id', controller.deletedScheduledPin);
module.exports = router;
