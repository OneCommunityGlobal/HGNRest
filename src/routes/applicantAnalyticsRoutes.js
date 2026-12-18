const express = require('express'); //

const router = express.Router();
const Applicant = require('../models/jobApplicants');
const AnonymousInteraction = require('../models/anonymousInteraction');
const AnonymousApplication = require('../models/anonymousApplication');
const AnalyticsSummary = require('../models/analyticsSummary');
const JobApplication = require('../models/jobApplicationsModel');
const analyticsController = require('../controllers/applicantAnalyticsController');

const {
  getExperienceBreakdown,
  getApplicantSources,
  getAllRoles,
  trackInteraction,
  trackApplication,
  getInteractionSummary,
  getConversionMetrics,
  getDeviceBreakdown,
  triggerAggregation,
} = analyticsController(
  Applicant,
  AnonymousInteraction,
  AnonymousApplication,
  AnalyticsSummary,
  JobApplication,
);

router.get('/experience-breakdown', getExperienceBreakdown);
router.get('/applicant-sources', getApplicantSources);
router.get('/experience-roles', getAllRoles);

// public - no auth required
router.post('/track-interaction', trackInteraction);
router.post('/track-application', trackApplication);

// admin only - auth handled in controller
router.get('/summary', getInteractionSummary);
router.get('/conversions', getConversionMetrics);
router.get('/device-breakdown', getDeviceBreakdown);

// Manual aggregation trigger (admin only - backup for cron job)
router.post('/trigger-aggregation', triggerAggregation);

module.exports = router;
