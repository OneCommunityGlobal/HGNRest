const express = require('express');
const { requireListingAndBiddingAdvancedAccess } = require('../../middleware/requirePermission');
const BidDeadlines = require('../../models/lbdashboard/bidDeadline');
const bidDeadlinesController = require('../../controllers/lbdashboard/bidDeadlinesController')(
  BidDeadlines,
);

const bidDeadlinesRouter = express.Router();
bidDeadlinesRouter
  .route('/bidDeadlines/winningVsAverage')
  .get(bidDeadlinesController.getWinningVsAverageBids);
bidDeadlinesRouter
  .route('/bidDeadlines')
  .get(bidDeadlinesController.getBidDeadlines)
  .post(requireListingAndBiddingAdvancedAccess, bidDeadlinesController.postBidDeadlines);

module.exports = bidDeadlinesRouter;
