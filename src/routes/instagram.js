const express = require('express');

const router = express.Router();

const {
  createPost,
  schedulePost,
  getScheduledPosts,
  deleteScheduledPost,
  getHistory,
  retryScheduledPost,
} = require('../controllers/instagramController');
router.use(require('../middleware/requireSocialPublishingPermission'));

router.patch('/schedule/:id', schedulePost);
router.post('/post', createPost);
router.post('/schedule', schedulePost);
router.get('/schedule', getScheduledPosts);
router.delete('/schedule/:id', deleteScheduledPost);
router.post('/schedule/:id/retry', retryScheduledPost);
router.get('/history', getHistory);

module.exports = router;
