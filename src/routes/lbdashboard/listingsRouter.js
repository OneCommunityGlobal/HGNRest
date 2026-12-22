const express = require('express');
const multer = require('multer');
const { requireListingAndBiddingAdvancedAccess } = require('../../middleware/requirePermission');

const MAX_IMAGE_SIZE_BYTES = 5242880; // 5 MB
const MAX_IMAGES = 10;

const storage = multer.memoryStorage();
const upload = multer({
  storage,
  limits: {
    fileSize: MAX_IMAGE_SIZE_BYTES,
  },
});

const routes = function (ListingHome) {
  const listingRouter = express.Router();
  const controller = require('../../controllers/lbdashboard/listingsController')(ListingHome);

  listingRouter
    .route('/listings')
    .get(controller.getListings)
    .post(
      requireListingAndBiddingAdvancedAccess,
      upload.array('images', MAX_IMAGES),
      controller.createListing,
    );

  listingRouter.route('/listing/getById').post(controller.getListingById);

  listingRouter
    .route('/listings/id')
    .get(controller.getListingById)
    .put(
      requireListingAndBiddingAdvancedAccess,
      upload.array('images', MAX_IMAGES),
      controller.updateListing,
    )
    .delete(requireListingAndBiddingAdvancedAccess, controller.deleteListing);

  return listingRouter;
};

module.exports = routes;
