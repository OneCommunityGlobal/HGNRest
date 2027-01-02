const mongoose = require('mongoose');
const Listing = require('../../models/lbdashboard/listings');
const Bid = require('../../models/lbdashboard/bidoverview/Bid');
const Notification = require('../../models/lbdashboard/bidoverview/Notification');
const Village = require('../../models/lbdashboard/villages');
const {
  sanitizeObjectIdQuery,
  sanitizeQueryString,
} = require('../../utilities/mongoQuerySanitizer');

/**
 * Highest bid on a listing, compared as numbers. Bids saved before bid_amount became
 * a Number are strings, so every amount is converted before sorting.
 */
const findHighestBid = async (propertyId) => {
  const [highestBid] = await Bid.aggregate([
    { $match: { property_id: propertyId } },
    {
      $addFields: {
        amount: {
          $convert: { input: '$bid_amount', to: 'double', onError: null, onNull: null },
        },
      },
    },
    { $match: { amount: { $gt: 0 } } },
    { $sort: { amount: -1 } },
    { $limit: 1 },
  ]);
  return highestBid || null;
};

/**
 * Validates the submitted amount and dates; returns them, or an error message.
 */
const parseBid = (body) => {
  const bidValue = Number(body.bid_amount);
  if (!Number.isFinite(bidValue) || bidValue <= 0) {
    return { error: 'Bid amount must be a number greater than 0' };
  }

  const startDate = sanitizeQueryString(body.start_date);
  const endDate = sanitizeQueryString(body.end_date);
  const startTime = new Date(startDate || NaN).getTime();
  const endTime = new Date(endDate || NaN).getTime();
  if (Number.isNaN(startTime) || Number.isNaN(endTime)) {
    return { error: 'Valid start and end dates are required' };
  }
  const today = new Date();
  const minimumStartDate = Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    today.getUTCDate() + 14,
  );

  if (startTime < minimumStartDate) {
    return { error: 'The start date must be at least 14 days from today.' };
  }
  if (endTime <= startTime) {
    return { error: 'End date must be after start date' };
  }

  return { bidValue, startDate, endDate };
};

/**
 * API to get bid overview data
 */
const getBidOverview = async (req, res) => {
  try {
    const listingId = sanitizeObjectIdQuery(req.params.id);
    if (!listingId) {
      return res.status(400).json({ message: 'Invalid listing id' });
    }

    const listing = await Listing.findById(listingId);

    if (!listing) {
      return res.status(404).json({ message: 'Listing not found' });
    }

    // fetching village amenities
    let villageAmenities = [];
    if (listing.village) {
      // village is a reference to the village's _id, but some older listings store its name
      const village = await Village.findOne(
        listing.village instanceof mongoose.Types.ObjectId
          ? { _id: listing.village }
          : { name: listing.village },
      );
      if (village && Array.isArray(village.amenities)) {
        villageAmenities = village.amenities;
      }
    }

    const highestBid = await findHighestBid(listingId);

    const listingDetail = {
      id: listing._id,
      title: listing.title,
      description: listing.description,
      images: listing.images,
      unitAmenities: listing.amenities,
      villageAmenities,
      availableFrom: listing.availableFrom,
      availableTo: listing.availableTo,
      bidAmount: highestBid ? highestBid.amount : listing.price || 0,
    };

    res.status(200).json({ listingDetail });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/**
 * API to place bid on a listing. The bidder is always the logged-in user and the
 * listing is the one in the URL; ids sent in the body are ignored.
 */
const placeBid = async (req, res) => {
  try {
    const userId = sanitizeObjectIdQuery(req.body.requestor?.requestorId);
    if (!userId) {
      return res.status(401).json({ message: 'You must be logged in to place a bid' });
    }

    const propertyId = sanitizeObjectIdQuery(req.params.id);
    if (!propertyId) {
      return res.status(400).json({ message: 'Invalid property id' });
    }

    const { error, bidValue, startDate, endDate } = parseBid(req.body);
    if (error) {
      return res.status(400).json({ message: error });
    }

    // check listing existence
    const listing = await Listing.findById(propertyId);
    if (!listing) {
      return res.status(404).json({ message: 'Property not found' });
    }

    // validate bid amount
    if (bidValue <= listing.price) {
      return res.status(400).json({
        message: `Your bid must be higher than the listed price (${listing.price}).`,
      });
    }

    const highestBid = await findHighestBid(propertyId);

    // save new bid
    const newBid = new Bid({
      user_id: userId,
      property_id: propertyId,
      bid_amount: bidValue,
      start_date: startDate,
      end_date: endDate,
    });
    await newBid.save();

    const notifications = [];

    // notification: bid placed
    const bidPlacedNotification = await Notification.create({
      user_id: userId,
      property_id: propertyId,
      message: `You have successfully placed a bid of ${bidValue} on ${listing.title}.`,
    });
    notifications.push(bidPlacedNotification);

    // notification: highest bid
    if (!highestBid || bidValue > highestBid.amount) {
      const highestBidNotification = await Notification.create({
        user_id: userId,
        property_id: propertyId,
        message: `Congratulations! Your bid of ${bidValue} is currently the highest for ${listing.title}.`,
      });
      notifications.push(highestBidNotification);

      // notification: outbid
      if (highestBid && highestBid.user_id.toString() !== userId.toString()) {
        await Notification.create({
          user_id: highestBid.user_id,
          property_id: propertyId,
          message: `You have been outbid on ${listing.title}. Current highest bid is ${bidValue}.`,
        });
      }
    }

    res.status(201).json({
      message: 'Bid placed successfully',
      bid: newBid,
      notifications,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

module.exports = {
  getBidOverview,
  placeBid,
};
