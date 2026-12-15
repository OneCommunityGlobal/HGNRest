const express = require('express');
const educationTaskReviewController = require('../controllers/educationTaskReviewController');

const router = express.Router();
const controller = educationTaskReviewController();

const EDUCATOR_ROLES = new Set([
  'admin',
  'educator',
  'Educator',
  'teacher',
  'Teacher',
  'owner',
  'Owner',
  'Administrator',
  'Manager',
]);

const requireEducatorRole = (req, res, next) => {
  const requestor = req.body?.requestor;
  if (!requestor?.requestorId) {
    return res.status(401).json({ message: 'Authentication required' });
  }
  if (!EDUCATOR_ROLES.has(requestor.role)) {
    return res.status(403).json({
      message: 'Insufficient permissions. Educator, admin, teacher, or owner role required.',
      receivedRole: requestor.role,
    });
  }
  return next();
};

router.use(requireEducatorRole);

router.get('/review/:submissionId', controller.getSubmissionForReview);
router.post('/review/:submissionId/progress', controller.saveReviewProgress);
router.post('/review/:submissionId/comments', controller.addPageComment);
router.put('/review/:submissionId/comments/:commentId', controller.updatePageComment);
router.delete('/review/:submissionId/comments/:commentId', controller.deletePageComment);
router.post('/review/:submissionId/submit', controller.submitFinalReview);

module.exports = router;
