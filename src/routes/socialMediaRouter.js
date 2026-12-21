const express = require('express');
const { hasPermission } = require('../utilities/permissions');
const controller = require('../controllers/socialMediaControllers');
const Schedule = require('../models/pinterestSchedule');
const Guidance = require('../models/pinterestGuidance');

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
router.get('/pinterest/failures', async (_req, res, next) => {
  try {
    return res.json(await Schedule.find({ status: 'failed' }, '_id lastError'));
  } catch (error) {
    return next(error);
  }
});
router.get('/pinterest/guidance', async (_req, res, next) => {
  try {
    const guide = await Guidance.findById('pinterest');
    return res.json({ text: guide?.text || '' });
  } catch (error) {
    return next(error);
  }
});
router.put('/pinterest/guidance', async (req, res, next) => {
  if (req.user.role !== 'Owner') return res.sendStatus(403);
  const { text } = req.body;
  if (typeof text !== 'string' || !text.trim() || text.length > 2000) return res.sendStatus(400);
  try {
    await Guidance.updateOne(
      { _id: 'pinterest' },
      { $set: { text: text.trim() } },
      { upsert: true, runValidators: true },
    );
    return res.json({ text: text.trim() });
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
