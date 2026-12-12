const mongoose = require('mongoose');
const Bids = require('../../models/lbdashboard/bids');
const Listings = require('../../models/lbdashboard/listings');
const ListingViews = require('../../models/lbdashboard/listingViews');
const MarketplaceVisits = require('../../models/lbdashboard/marketplaceVisits');
const Payments = require('../../models/lbdashboard/payments');
const Village = require('../../models/lbdashboard/villages');

exports.getBidComparison = async (req, res) => {
  try {
    const { category = 'property', limit = '10', selectedIds, startDate, endDate } = req.query;

    if (!['property', 'village'].includes(category)) {
      return res.status(400).json({ error: 'Invalid category' });
    }

    const resultLimit = Number(limit);

    if (!Number.isInteger(resultLimit) || resultLimit < 1 || resultLimit > 50) {
      return res.status(400).json({ error: 'Invalid limit' });
    }

    const filters = { isActive: true };

    if (startDate || endDate) {
      const dateFilter = {};

      if (startDate) {
        const start = new Date(startDate);
        if (Number.isNaN(start.getTime())) {
          return res.status(400).json({ error: 'Invalid start date' });
        }
        dateFilter.$gte = start;
      }

      if (endDate) {
        const end = new Date(endDate);
        if (Number.isNaN(end.getTime())) {
          return res.status(400).json({ error: 'Invalid end date' });
        }
        dateFilter.$lte = end;
      }

      if (startDate && endDate && new Date(startDate) > new Date(endDate)) {
        return res.status(400).json({ error: 'Start date cannot be after end date' });
      }

      filters.biddingHistory = {
        $elemMatch: {
          createdDatetime: dateFilter,
        },
      };
    }

    const bids = await Bids.find(filters).lean();

    const listingIds = [...new Set(bids.map((bid) => String(bid.listingId)))];
    const listings = await Listings.find({ _id: { $in: listingIds } }).lean();
    const listingMap = new Map(listings.map((listing) => [String(listing._id), listing]));
    const villages = await Village.find().select('name').lean();
    const villageMap = new Map(villages.map((village) => [String(village._id), village.name]));
    const selected = selectedIds ? selectedIds.split(',') : [];
    const groups = new Map();

    bids.forEach((bid) => {
      const listing = listingMap.get(String(bid.listingId));
      if (!listing) return;

      const groupId = category === 'property' ? String(listing._id) : String(listing.village);

      if (selected.length && !selected.includes(groupId)) return;

      const identifier =
        category === 'property'
          ? listing.title
          : villageMap.get(String(listing.village)) || 'Unknown Village';

      if (!identifier) return;

      (bid.biddingHistory || []).forEach((history) => {
        const bidDate = new Date(history.createdDatetime);

        if (startDate && bidDate < new Date(startDate)) return;
        if (endDate && bidDate > new Date(endDate)) return;

        const amount = Number(history.bidPrice?.toString());
        if (!Number.isFinite(amount)) return;

        if (!groups.has(groupId)) {
          groups.set(groupId, { identifier, highestBid: 0, total: 0, count: 0 });
        }

        const group = groups.get(groupId);
        group.highestBid = Math.max(group.highestBid, amount);
        group.total += amount;
        group.count += 1;
      });
    });

    const data = [...groups.values()]
      .map((group) => ({
        identifier: group.identifier,
        highestBid: group.highestBid,
        averageBid: Number((group.total / group.count).toFixed(2)),
      }))
      .sort((a, b) => b.highestBid - a.highestBid)
      .slice(0, resultLimit);

    return res.status(200).json({ data });
  } catch (error) {
    console.error('Error fetching bid comparison:', error);
    return res.status(500).json({ error: 'Failed to fetch bid comparison' });
  }
};

exports.getBidsByVillage = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;

    const start = startDate ? new Date(startDate) : null;
    const end = endDate ? new Date(endDate) : null;

    if (
      (start && Number.isNaN(start.getTime())) ||
      (end && Number.isNaN(end.getTime())) ||
      (start && end && start > end)
    ) {
      return res.status(400).json({ error: 'Invalid date range' });
    }

    const bids = await Bids.find({ isActive: true }).lean();

    const listingIds = [...new Set(bids.map((bid) => String(bid.listingId)))];
    const listings = await Listings.find({ _id: { $in: listingIds } }).lean();

    const listingMap = new Map(listings.map((listing) => [String(listing._id), listing]));

    const villages = new Map();

    bids.forEach((bid) => {
      const listing = listingMap.get(String(bid.listingId));
      if (!listing || !listing.village) return;

      const village = String(listing.village);

      (bid.biddingHistory || []).forEach((history) => {
        const bidDate = new Date(history.createdDatetime);

        if (start && !(bidDate >= start)) return;
        if (end && !(bidDate <= end)) return;

        const amount = Number(history.bidPrice?.toString());
        if (!Number.isFinite(amount)) return;

        if (!villages.has(village)) {
          villages.set(village, { village, total: 0, count: 0 });
        }

        const group = villages.get(village);
        group.total += amount;
        group.count += 1;
      });
    });

    const villageDocs = await Village.find({
      _id: { $in: [...villages.keys()].filter((id) => mongoose.isValidObjectId(id)) },
    })
      .select('name')
      .lean();

    const villageNameMap = new Map(villageDocs.map((item) => [String(item._id), item.name]));

    const data = [...villages.values()].map((group) => ({
      village: villageNameMap.get(group.village) || 'Unknown Village',
      numberOfBids: group.count,
      averageBid: Number((group.total / group.count).toFixed(2)),
    }));

    return res.status(200).json({ data });
  } catch (error) {
    console.error('Error fetching bids by village:', error);
    return res.status(500).json({ error: 'Failed to fetch bids by village' });
  }
};

exports.getConversionFunnel = async (req, res) => {
  try {
    const { startDate, endDate, villageIds, propertyIds } = req.query;
    const start = startDate ? new Date(startDate) : null;
    const end = endDate ? new Date(endDate) : null;

    if ((start && Number.isNaN(start.getTime())) || (end && Number.isNaN(end.getTime()))) {
      return res.status(400).json({ error: 'Invalid date' });
    }

    if (start && end && start > end) {
      return res.status(400).json({ error: 'Start date cannot be after end date' });
    }

    const listingFilter = {};
    if (villageIds) {
      const ids = villageIds.split(',');

      if (ids.some((id) => !mongoose.isValidObjectId(id))) {
        return res.status(400).json({ error: 'Invalid village ID' });
      }

      listingFilter.village = {
        $in: ids.map((id) => new mongoose.Types.ObjectId(id)),
      };
    }

    if (propertyIds) {
      const ids = propertyIds.split(',');

      if (ids.some((id) => !mongoose.isValidObjectId(id))) {
        return res.status(400).json({ error: 'Invalid property ID' });
      }

      listingFilter._id = {
        $in: ids.map((id) => new mongoose.Types.ObjectId(id)),
      };
    }

    const listings = await Listings.aggregate([
      { $match: listingFilter },
      { $project: { _id: 1 } },
    ]);

    const listingIds = listings.map((listing) => listing._id);
    const viewFilter = {
      listingId: { $in: listingIds },
    };

    if (start || end) {
      viewFilter.viewedAt = {};

      if (start) viewFilter.viewedAt.$gte = start;
      if (end) viewFilter.viewedAt.$lte = end;
    }

    const interestedVisitors = await ListingViews.distinct('visitorId', viewFilter);
    const visitFilter = {};

    if (start || end) {
      visitFilter.visitedAt = {};

      if (start) visitFilter.visitedAt.$gte = start;
      if (end) visitFilter.visitedAt.$lte = end;
    }

    const attractedVisitors = await MarketplaceVisits.distinct('visitorId', visitFilter);

    const bidFilter = {
      listingId: { $in: listingIds },
      userId: { $ne: null },
      'biddingHistory.0': { $exists: true },
    };

    if (startDate || endDate) {
      const dateFilter = {};

      if (start) dateFilter.$gte = start;
      if (end) dateFilter.$lte = end;

      bidFilter.biddingHistory = {
        $elemMatch: {
          createdDatetime: dateFilter,
        },
      };
    }

    const biddingUsers = await Bids.distinct('userId', bidFilter);
    const matchingBids = await Bids.find(bidFilter).select('_id userId').lean();

    const bidUserMap = new Map(matchingBids.map((bid) => [String(bid._id), String(bid.userId)]));

    const paymentFilter = {
      status: 'PAYMENT.CAPTURE.COMPLETED',
      bidId: { $in: matchingBids.map((bid) => bid._id) },
    };

    if (start || end) {
      paymentFilter.paypalCreateTime = {};

      if (start) paymentFilter.paypalCreateTime.$gte = start;
      if (end) paymentFilter.paypalCreateTime.$lte = end;
    }

    const completedPayments = await Payments.find(paymentFilter).select('userId bidId').lean();

    const payingUsers = new Set();

    completedPayments.forEach((payment) => {
      payment.bidId.forEach((bidId) => {
        const bidderId = bidUserMap.get(String(bidId));

        if (bidderId && payment.userId.some((userId) => String(userId) === bidderId)) {
          payingUsers.add(bidderId);
        }
      });
    });

    return res.status(200).json({
      data: {
        usersAttracted: villageIds || propertyIds ? null : attractedVisitors.length,
        showedInterest: interestedVisitors.length,
        placedBids: biddingUsers.length,
        payingGuests: payingUsers.size,
      },
      message:
        'Conversion metrics calculated using unique marketplace visitors, listing visitors, bidders, and paying guests. Users attracted is unavailable when property or village filters are applied.',
    });
  } catch (error) {
    console.error('Error fetching conversion funnel:', error);
    return res.status(500).json({
      error: 'Failed to fetch conversion funnel',
    });
  }
};
