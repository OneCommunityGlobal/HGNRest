jest.mock('../../../models/lbdashboard/listings', () => ({
  find: jest.fn(),
}));
jest.mock('../../../models/lbdashboard/villages', () => ({
  find: jest.fn(),
}));

const Listings = require('../../../models/lbdashboard/listings');
const Village = require('../../../models/lbdashboard/villages');
const bidsDeadlineController = require('../bidDeadlinesController');

// Mimics Model.find(...).select(...).lean()
const queryResult = (data) => ({
  select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(data) }),
});

const BidDeadlines = { find: jest.fn() };
const controller = bidsDeadlineController(BidDeadlines);

const mockRes = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
});

const villageId = '64b000000000000000000001';
const bid = (price, at) => ({ bidPrice: price, createdDatetime: new Date(at) });

describe('getWinningVsAverageBids', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns 400 for an invalid query without querying the database', async () => {
    const res = mockRes();

    await controller.getWinningVsAverageBids({ query: { category: 'city' } }, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'category must be "property" or "village"' });
    expect(BidDeadlines.find).not.toHaveBeenCalled();
  });

  it('looks villages up by id and by name and returns grouped stats', async () => {
    BidDeadlines.find.mockReturnValue(
      queryResult([
        {
          listingId: 'l1',
          isClosed: true,
          endDate: new Date('2026-03-10'),
          biddingHistory: [bid('100', '2026-03-01'), bid('200', '2026-03-05')],
        },
        { listingId: 'l2', biddingHistory: [bid('50', '2026-03-02')] },
      ]),
    );
    Listings.find.mockReturnValue(
      queryResult([
        { _id: 'l1', title: 'Cabin A', village: villageId },
        { _id: 'l2', title: 'Hut B', village: 'Earthbag Village' },
      ]),
    );
    Village.find.mockReturnValue(queryResult([{ _id: villageId, name: 'Eco Village' }]));
    const res = mockRes();

    await controller.getWinningVsAverageBids({ query: { category: 'village' } }, res);

    expect(Village.find).toHaveBeenCalledWith({
      $or: [{ _id: { $in: [villageId] } }, { name: { $in: ['Earthbag Village'] } }],
    });
    expect(res.status).toHaveBeenCalledWith(200);
    const { data } = res.json.mock.calls[0][0];
    expect(data).toEqual([
      expect.objectContaining({ id: villageId, averageBid: 150, winningBid: 200 }),
      expect.objectContaining({ id: 'Earthbag Village', averageBid: 50, winningBid: null }),
    ]);
  });

  it('skips the village lookup when listings have no village', async () => {
    BidDeadlines.find.mockReturnValue(
      queryResult([{ listingId: 'l1', biddingHistory: [bid('10', '2026-03-01')] }]),
    );
    Listings.find.mockReturnValue(queryResult([{ _id: 'l1', title: 'Cabin A' }]));
    const res = mockRes();

    await controller.getWinningVsAverageBids({ query: {} }, res);

    expect(Village.find).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ id: 'l1', averageBid: 10 }),
    ]);
  });

  it('returns 500 when the database query fails', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    BidDeadlines.find.mockImplementation(() => {
      throw new Error('db down');
    });
    const res = mockRes();

    await controller.getWinningVsAverageBids({ query: {} }, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'db down' });
    consoleError.mockRestore();
  });
});
