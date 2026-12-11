const express = require('express');
const {
  recordMarketplaceVisit,
} = require('../../controllers/lbdashboard/marketplaceVisitsController');

const router = express.Router();

router.post('/marketplace-visits', recordMarketplaceVisit);

module.exports = router;
