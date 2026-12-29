const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i;

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;

const parseDateParam = (value) => (value ? new Date(value) : null);
const isInvalidDate = (date) => date !== null && Number.isNaN(date.getTime());

const parseIdList = (ids) =>
  ids
    ? String(ids)
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
    : [];

/**
 * Validates and normalizes the winning vs average bid query string.
 * Returns { error } for bad input, otherwise { start, end, category, ids, limit }.
 */
const parseWinningVsAverageQuery = ({ startDate, endDate, category = 'property', ids, limit }) => {
  if (!['property', 'village'].includes(category)) {
    return { error: 'category must be "property" or "village"' };
  }

  const start = parseDateParam(startDate);
  const end = parseDateParam(endDate);
  if (isInvalidDate(start) || isInvalidDate(end)) {
    return { error: 'Invalid startDate or endDate' };
  }
  if (start && end && start > end) {
    return { error: 'startDate must be before endDate' };
  }

  const parsedLimit = limit === undefined ? DEFAULT_LIMIT : Number.parseInt(limit, 10);
  if (Number.isNaN(parsedLimit) || parsedLimit < 1 || parsedLimit > MAX_LIMIT) {
    return { error: `limit must be between 1 and ${MAX_LIMIT}` };
  }

  const idList = parseIdList(ids);
  // Village ids can be names for listings that store the village by name
  if (category === 'property' && idList.some((id) => !OBJECT_ID_PATTERN.test(id))) {
    return { error: 'ids must be valid listing ObjectIds' };
  }

  return { start, end, category, ids: idList, limit: parsedLimit };
};

const toNumber = (value) => {
  if (value === null || value === undefined) return null;
  const parsed = parseFloat(value.toString());
  return Number.isFinite(parsed) ? parsed : null;
};

const isInRange = (date, start, end) => {
  if (!start && !end) return true;
  if (!date) return false;
  const time = new Date(date).getTime();
  if (Number.isNaN(time)) return false;
  if (start && time < start.getTime()) return false;
  if (end && time > end.getTime()) return false;
  return true;
};

const round2 = (value) => Math.round(value * 100) / 100;

const byName = (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/**
 * Builds Winning Bid vs Average Bid stats from bid deadline records.
 *
 * - averageBid: mean of every bid placed (createdDatetime) inside the date range.
 * - winningBid: mean of the confirmed winning bids, i.e. the highest bid of each
 *   closed auction (isClosed, set by the bid winner cron job) whose endDate is in range.
 * Output order is deterministic so identical filters return identical results.
 */
const summarizeWinningVsAverageBids = ({
  deadlines = [],
  listings = [],
  villages = [],
  start = null,
  end = null,
  category = 'property',
  ids = [],
  limit = 10,
}) => {
  const listingById = new Map(listings.map((l) => [String(l._id), l]));
  // Listings may reference a village by ObjectId or, in existing data, by name
  const villageByRef = new Map();
  villages.forEach((v) => {
    villageByRef.set(String(v._id), v);
    if (v.name) villageByRef.set(v.name, v);
  });
  const resolveVillage = (ref) => {
    if (!ref) return { villageId: null, villageName: null };
    const raw = String(ref);
    const doc = villageByRef.get(raw);
    if (doc) return { villageId: String(doc._id), villageName: doc.name };
    return { villageId: raw, villageName: OBJECT_ID_PATTERN.test(raw) ? 'Unknown village' : raw };
  };
  const listingOptions = new Map();
  const villageOptions = new Map();
  const groups = new Map();

  deadlines.forEach((deadline) => {
    const listingId = deadline.listingId ? String(deadline.listingId) : null;
    const listing = listingId ? listingById.get(listingId) : null;
    if (!listing) return;

    const { villageId, villageName } = resolveVillage(listing.village);
    listingOptions.set(listingId, { id: listingId, name: listing.title, villageId });
    if (villageId) villageOptions.set(villageId, { id: villageId, name: villageName });

    const groupId = category === 'village' ? villageId : listingId;
    if (!groupId || (ids.length > 0 && !ids.includes(groupId))) return;

    const bids = (deadline.biddingHistory || [])
      .map((bid) => ({ price: toNumber(bid.bidPrice), at: bid.createdDatetime }))
      .filter((bid) => bid.price !== null);

    const group = groups.get(groupId) || {
      id: groupId,
      name: category === 'village' ? villageName : listing.title,
      bidTotal: 0,
      bidCount: 0,
      winningTotal: 0,
      winningCount: 0,
    };

    bids
      .filter((bid) => isInRange(bid.at, start, end))
      .forEach((bid) => {
        group.bidTotal += bid.price;
        group.bidCount += 1;
      });

    if (deadline.isClosed && bids.length > 0 && isInRange(deadline.endDate, start, end)) {
      group.winningTotal += Math.max(...bids.map((bid) => bid.price));
      group.winningCount += 1;
    }

    groups.set(groupId, group);
  });

  const data = [...groups.values()]
    .filter((g) => g.bidCount > 0 || g.winningCount > 0)
    .map((g) => ({
      id: g.id,
      name: g.name,
      type: category,
      averageBid: g.bidCount > 0 ? round2(g.bidTotal / g.bidCount) : null,
      winningBid: g.winningCount > 0 ? round2(g.winningTotal / g.winningCount) : null,
      totalBids: g.bidCount,
      closedAuctions: g.winningCount,
    }))
    .sort(
      (a, b) =>
        (b.winningBid ?? -1) - (a.winningBid ?? -1) ||
        (b.averageBid ?? -1) - (a.averageBid ?? -1) ||
        byName(a, b),
    )
    .slice(0, limit);

  return {
    data,
    filters: {
      listings: [...listingOptions.values()].sort(byName),
      villages: [...villageOptions.values()].sort(byName),
    },
  };
};

module.exports = {
  summarizeWinningVsAverageBids,
  parseWinningVsAverageQuery,
  toNumber,
  isInRange,
  OBJECT_ID_PATTERN,
};
