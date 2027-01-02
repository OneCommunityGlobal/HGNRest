jest.mock('../../models/lbdashboard/listings', () => ({
  findById: jest.fn(),
}));

jest.mock('../../models/lbdashboard/villages', () => ({
  findOne: jest.fn(),
}));

jest.mock('../../models/lbdashboard/bidoverview/Notification', () => ({
  create: jest.fn(),
}));

const mockBidSave = jest.fn();
const mockBidAggregate = jest.fn();

jest.mock('../../models/lbdashboard/bidoverview/Bid', () => {
  const FakeBid = jest.fn().mockImplementation(function bid(data) {
    Object.assign(this, data);
    this.save = mockBidSave;
  });
  FakeBid.aggregate = (...args) => mockBidAggregate(...args);
  return FakeBid;
});

const mongoose = require('mongoose');
const Listing = require('../../models/lbdashboard/listings');
const Village = require('../../models/lbdashboard/villages');
const Notification = require('../../models/lbdashboard/bidoverview/Notification');
const { getBidOverview, placeBid } = require('./bidOverviewController');

const VALID_LISTING_ID = '507f1f77bcf86cd799439011';
const VALID_USER_ID = '507f1f77bcf86cd799439012';
const VALID_VILLAGE_ID = new mongoose.Types.ObjectId();
const OTHER_USER_ID = '507f1f77bcf86cd799439013';

const createMockRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

describe('bidOverviewController', () => {
  let res;

  beforeEach(() => {
    jest.clearAllMocks();
    mockBidAggregate.mockReset().mockResolvedValue([]);
    res = createMockRes();
  });

  describe('getBidOverview', () => {
    it('returns 400 when the listing id is not a valid ObjectId', async () => {
      const req = { params: { id: 'not-an-object-id' } };

      await getBidOverview(req, res);

      expect(Listing.findById).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ message: 'Invalid listing id' });
    });

    it('returns 404 when the listing cannot be found', async () => {
      Listing.findById.mockResolvedValue(null);
      const req = { params: { id: VALID_LISTING_ID } };

      await getBidOverview(req, res);

      expect(Listing.findById).toHaveBeenCalledWith(VALID_LISTING_ID);
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ message: 'Listing not found' });
    });

    it('returns listing details with empty village amenities when the listing has no village', async () => {
      const listing = {
        _id: VALID_LISTING_ID,
        title: 'Cabin',
        description: 'A cozy cabin',
        images: ['img.png'],
        amenities: ['wifi'],
        village: null,
        availableFrom: '2026-01-01',
        availableTo: '2026-02-01',
        price: 100,
      };
      Listing.findById.mockResolvedValue(listing);
      const req = { params: { id: VALID_LISTING_ID } };

      await getBidOverview(req, res);

      expect(Village.findOne).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        listingDetail: {
          id: listing._id,
          title: listing.title,
          description: listing.description,
          images: listing.images,
          unitAmenities: listing.amenities,
          villageAmenities: [],
          availableFrom: listing.availableFrom,
          availableTo: listing.availableTo,
          bidAmount: listing.price,
        },
      });
    });

    it('defaults bidAmount to 0 when the listing has no price', async () => {
      const listing = {
        _id: VALID_LISTING_ID,
        title: 'Cabin',
        village: null,
        price: undefined,
      };
      Listing.findById.mockResolvedValue(listing);
      const req = { params: { id: VALID_LISTING_ID } };

      await getBidOverview(req, res);

      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          listingDetail: expect.objectContaining({ bidAmount: 0 }),
        }),
      );
    });

    it('returns the highest bid as bidAmount when the listing has bids', async () => {
      Listing.findById.mockResolvedValue({ _id: VALID_LISTING_ID, title: 'Cabin', price: 50 });
      mockBidAggregate.mockResolvedValue([{ amount: 1000, user_id: OTHER_USER_ID }]);

      await getBidOverview({ params: { id: VALID_LISTING_ID } }, res);

      expect(res.json).toHaveBeenCalledWith({
        listingDetail: expect.objectContaining({ bidAmount: 1000 }),
      });
    });

    it('includes village amenities when the village has an amenities array', async () => {
      const listing = {
        _id: VALID_LISTING_ID,
        title: 'Cabin',
        village: VALID_VILLAGE_ID,
        price: 50,
      };
      Listing.findById.mockResolvedValue(listing);
      Village.findOne.mockResolvedValue({ name: 'Willow Village', amenities: ['pool', 'gym'] });
      const req = { params: { id: VALID_LISTING_ID } };

      await getBidOverview(req, res);

      expect(Village.findOne).toHaveBeenCalledWith({ _id: VALID_VILLAGE_ID });
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          listingDetail: expect.objectContaining({ villageAmenities: ['pool', 'gym'] }),
        }),
      );
    });

    it('looks the village up by name for older listings that store the name', async () => {
      Listing.findById.mockResolvedValue({ _id: VALID_LISTING_ID, village: 'Willow', price: 50 });
      Village.findOne.mockResolvedValue({ name: 'Willow', amenities: ['pool'] });

      await getBidOverview({ params: { id: VALID_LISTING_ID } }, res);

      expect(Village.findOne).toHaveBeenCalledWith({ name: 'Willow' });
      expect(res.json).toHaveBeenCalledWith({
        listingDetail: expect.objectContaining({ villageAmenities: ['pool'] }),
      });
    });

    it('falls back to empty village amenities when the village is not found', async () => {
      const listing = {
        _id: VALID_LISTING_ID,
        title: 'Cabin',
        village: VALID_VILLAGE_ID,
        price: 50,
      };
      Listing.findById.mockResolvedValue(listing);
      Village.findOne.mockResolvedValue(null);
      const req = { params: { id: VALID_LISTING_ID } };

      await getBidOverview(req, res);

      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          listingDetail: expect.objectContaining({ villageAmenities: [] }),
        }),
      );
    });

    it('returns 500 when an unexpected error is thrown', async () => {
      Listing.findById.mockRejectedValue(new Error('DB down'));
      const req = { params: { id: VALID_LISTING_ID } };

      await getBidOverview(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ message: 'DB down' });
    });
  });

  describe('placeBid', () => {
    const buildReq = (overrides = {}) => ({
      params: { id: VALID_LISTING_ID },
      body: {
        requestor: { requestorId: VALID_USER_ID },
        bid_amount: 150,
        start_date: new Date(Date.now() + 20 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
        end_date: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
        ...overrides,
      },
    });

    it('returns 401 when there is no logged-in user', async () => {
      await placeBid(buildReq({ requestor: undefined, user_id: VALID_USER_ID }), res);

      expect(mockBidSave).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
    });

    it('returns 400 when the property id in the URL is invalid', async () => {
      await placeBid({ ...buildReq(), params: { id: 'bad-id' } }, res);

      expect(Listing.findById).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ message: 'Invalid property id' });
    });

    it('bids as the logged-in user and ignores ids sent in the body', async () => {
      Listing.findById.mockResolvedValue({ title: 'Cabin', price: 100 });

      const req = buildReq({ user_id: OTHER_USER_ID, property_id: OTHER_USER_ID });
      await placeBid(req, res);

      expect(Listing.findById).toHaveBeenCalledWith(VALID_LISTING_ID);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          bid: expect.objectContaining({
            user_id: VALID_USER_ID,
            property_id: VALID_LISTING_ID,
            bid_amount: 150,
            start_date: req.body.start_date,
            end_date: req.body.end_date,
          }),
        }),
      );
    });

    it('rejects a bid with a start date less than 14 days from today', async () => {
      const startDate = new Date();
      startDate.setUTCDate(startDate.getUTCDate() + 13);

      const req = buildReq({
        start_date: startDate.toISOString().slice(0, 10),
      });

      await placeBid(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        message: 'The start date must be at least 14 days from today.',
      });
      expect(Listing.findById).not.toHaveBeenCalled();
      expect(mockBidSave).not.toHaveBeenCalled();
    });

    it('accepts a bid starting exactly 14 days from today', async () => {
      const startDate = new Date();
      startDate.setUTCDate(startDate.getUTCDate() + 14);

      Listing.findById.mockResolvedValue({ title: 'Cabin', price: 100 });
      mockBidSave.mockResolvedValue(true);

      const req = buildReq({
        start_date: startDate.toISOString().slice(0, 10),
      });

      await placeBid(req, res);

      expect(res.status).toHaveBeenCalledWith(201);
      expect(mockBidSave).toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Bid placed successfully',
        }),
      );
    });

    it.each([
      ['a non-numeric amount', { bid_amount: 'abc' }, 'Bid amount must be a number greater than 0'],
      ['a missing amount', { bid_amount: undefined }, 'Bid amount must be a number greater than 0'],
      ['a zero amount', { bid_amount: 0 }, 'Bid amount must be a number greater than 0'],
      ['a missing end date', { end_date: undefined }, 'Valid start and end dates are required'],
      ['an invalid start date', { start_date: 'soon' }, 'Valid start and end dates are required'],
      [
        'an end date before the start',
        { end_date: '2025-12-01' },
        'End date must be after start date',
      ],
      [
        'an end date equal to the start',
        { end_date: '2026-01-01' },
        'End date must be after start date',
      ],
    ])('returns 400 for %s', async (_name, overrides, message) => {
      await placeBid(buildReq(overrides), res);

      expect(mockBidSave).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ message });
    });

    it('returns 404 when the property does not exist', async () => {
      Listing.findById.mockResolvedValue(null);
      const req = buildReq();

      await placeBid(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ message: 'Property not found' });
    });

    it('returns 400 when the bid is not higher than the listing price', async () => {
      Listing.findById.mockResolvedValue({ title: 'Cabin', price: 200 });
      const req = buildReq({ bid_amount: 100 });

      await placeBid(req, res);

      expect(mockBidSave).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Your bid must be higher than the listed price (200).',
      });
    });

    it('places a bid and notifies the bidder when there is no existing highest bid', async () => {
      Listing.findById.mockResolvedValue({ title: 'Cabin', price: 100 });
      mockBidAggregate.mockResolvedValue([]);
      mockBidSave.mockResolvedValue(true);
      Notification.create.mockResolvedValue({ message: 'notified' });
      const req = buildReq({ bid_amount: 150 });

      await placeBid(req, res);

      expect(mockBidAggregate.mock.calls[0][0][0]).toEqual({
        $match: { property_id: VALID_LISTING_ID },
      });
      expect(mockBidSave).toHaveBeenCalled();
      expect(Notification.create).toHaveBeenCalledTimes(2);
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Bid placed successfully',
          notifications: expect.arrayContaining([{ message: 'notified' }]),
        }),
      );
    });

    it('only sends the bid-placed notification when the bid is not the new highest', async () => {
      Listing.findById.mockResolvedValue({ title: 'Cabin', price: 100 });
      mockBidAggregate.mockResolvedValue([{ amount: 500, user_id: OTHER_USER_ID }]);
      mockBidSave.mockResolvedValue(true);
      Notification.create.mockResolvedValue({ message: 'notified' });
      const req = buildReq({ bid_amount: 150 });

      await placeBid(req, res);

      expect(Notification.create).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(201);
    });

    it('notifies the previous highest bidder when they are outbid by a different user', async () => {
      Listing.findById.mockResolvedValue({ title: 'Cabin', price: 100 });
      mockBidAggregate.mockResolvedValue([{ amount: 120, user_id: OTHER_USER_ID }]);
      mockBidSave.mockResolvedValue(true);
      Notification.create.mockResolvedValue({ message: 'notified' });
      const req = buildReq({ bid_amount: 150 });

      await placeBid(req, res);

      expect(Notification.create).toHaveBeenCalledTimes(3);
      expect(Notification.create).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: OTHER_USER_ID,
          message: expect.stringContaining('outbid'),
        }),
      );
    });

    it('does not send an outbid notification when the same user already held the highest bid', async () => {
      Listing.findById.mockResolvedValue({ title: 'Cabin', price: 100 });
      mockBidAggregate.mockResolvedValue([{ amount: 120, user_id: VALID_USER_ID }]);
      mockBidSave.mockResolvedValue(true);
      Notification.create.mockResolvedValue({ message: 'notified' });
      const req = buildReq({ bid_amount: 150 });

      await placeBid(req, res);

      expect(Notification.create).toHaveBeenCalledTimes(2);
    });

    it('returns 500 when saving the bid fails', async () => {
      Listing.findById.mockResolvedValue({ title: 'Cabin', price: 100 });
      mockBidAggregate.mockResolvedValue([]);
      mockBidSave.mockRejectedValue(new Error('save failed'));
      const req = buildReq({ bid_amount: 150 });

      await placeBid(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ message: 'save failed' });
    });
  });
});
