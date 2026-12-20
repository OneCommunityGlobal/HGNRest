const express = require('express');
const multer = require('multer');
const { requireListingAndBiddingAdvancedAccess } = require('../../middleware/requirePermission');
const BiddingHome = require('../../models/lbdashboard/biddings');

const MAX_IMAGE_SIZE_BYTES = 5242880; // 5 MB
const MAX_IMAGES = 10;

const storage = multer.memoryStorage();
const upload = multer({
  storage,
  limits: {
    fileSize: MAX_IMAGE_SIZE_BYTES,
  },
});

const routes = function () {
  const biddingRouter = express.Router();
  const controller = require('../../controllers/lbdashboard/biddingController')(BiddingHome);

  biddingRouter.get('/biddings', controller.getBidListings);
  biddingRouter.get('/bidding/id', controller.getBidListingById);
  biddingRouter.post(
    '/bidding',
    requireListingAndBiddingAdvancedAccess,
    upload.array('images', MAX_IMAGES),
    controller.createBidListing,
  );
  biddingRouter.put(
    '/bidding',
    requireListingAndBiddingAdvancedAccess,
    upload.array('images', MAX_IMAGES),
    controller.updateBidListing,
  );
  biddingRouter.delete(
    '/bidding',
    requireListingAndBiddingAdvancedAccess,
    controller.deleteBidListing,
  );

  return biddingRouter;
};

module.exports = routes;
