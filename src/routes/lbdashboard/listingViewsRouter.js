const express = require('express');
const { recordListingView } = require('../../controllers/lbdashboard/listingViewsController');

const router = express.Router();

router.post('/views', recordListingView);

module.exports = router;
