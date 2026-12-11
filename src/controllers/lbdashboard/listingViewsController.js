const mongoose = require('mongoose');
const ListingViews = require('../../models/lbdashboard/listingViews');
const Listings = require('../../models/lbdashboard/listings');

const recordListingView = async (req, res) => {
  try {
    const { listingId, visitorId } = req.body;

    if (
      !mongoose.isValidObjectId(listingId) ||
      typeof visitorId !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(visitorId)
    ) {
      return res.status(400).json({ error: 'Invalid listing or visitor ID' });
    }

    const listingExists = await Listings.exists({ _id: listingId });

    if (!listingExists) {
      return res.status(404).json({ error: 'Listing not found' });
    }

    await ListingViews.create({
      listingId,
      visitorId,
      viewedAt: new Date(),
    });

    return res.status(201).json({
      message: 'Listing view recorded successfully',
    });
  } catch (error) {
    return res.status(500).json({
      error: 'Unable to record listing view',
    });
  }
};

module.exports = { recordListingView };
