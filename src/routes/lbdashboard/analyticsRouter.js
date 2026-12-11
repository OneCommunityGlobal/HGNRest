const express = require('express');
const controller = require('../../controllers/lbdashboard/analyticsController');

const router = express.Router();

router.get('/bid-comparison', controller.getBidComparison);
router.get('/bids-by-village', controller.getBidsByVillage);
router.get('/conversion-funnel', controller.getConversionFunnel);

module.exports = router;
