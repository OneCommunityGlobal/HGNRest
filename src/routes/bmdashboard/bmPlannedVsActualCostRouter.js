const express = require('express');
const {
  getPlannedVsActual,
  getCostVarianceTrend,
} = require('../../controllers/bmdashboard/bmPlannedVsActualCostController');

const router = express.Router();

// Financials charts on the Total Construction Summary (BM projects only)
router.get('/costs/planned-vs-actual', getPlannedVsActual);
router.get('/costs/variance-trend', getCostVarianceTrend);

module.exports = router;
