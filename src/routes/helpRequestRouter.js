const express = require('express');
const authenticateHelpRequest = require('../middleware/authenticateHelpRequest');
const ownersOnly = require('../middleware/ownersOnly');
const {
  createHelpRequest,
  checkIfModalShouldShow,
  updateRequestDate,
  getAllHelpRequests,
  checkHelpRequestEligibility,
} = require('../controllers/helpRequestController');

const router = express.Router();

router.post('/create', authenticateHelpRequest, createHelpRequest);

router.get('/check-modal/:userId', checkIfModalShouldShow);
router.put('/update-date', ownersOnly, updateRequestDate);
router.get('/all', ownersOnly, getAllHelpRequests);
router.get('/eligibility', authenticateHelpRequest, checkHelpRequestEligibility);

module.exports = router;
