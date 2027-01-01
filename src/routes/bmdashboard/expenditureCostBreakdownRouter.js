const express = require('express');

const router = express.Router();
const {
  getProjectsWithExpenditure,
  getCostBreakdown,
} = require('../../controllers/bmdashboard/expenditureCostBreakdownController');

router.get('/expenditure-cost-breakdown/projects', getProjectsWithExpenditure);
router.get('/expenditure-cost-breakdown/:projectId', getCostBreakdown);

module.exports = router;
