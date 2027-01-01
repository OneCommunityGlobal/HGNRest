jest.mock('../../../models/lbdashboard/villages', () => ({ findById: jest.fn() }));
jest.mock('../../../models/lbdashboard/bidoverview/Bid', () => ({
  aggregate: jest.fn().mockResolvedValue([]),
}));

const mongoose = require('mongoose');
const Village = require('../../../models/lbdashboard/villages');
const BidOverview = require('../../../models/lbdashboard/bidoverview/Bid');
const listingsController = require('../listingsController');
const biddingController = require('../biddingController');

const village = new mongoose.Types.ObjectId('507f1f77bcf86cd799439011');
const otherVillage = new mongoose.Types.ObjectId('507f1f77bcf86cd799439012');

const mockResponse = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
});

beforeEach(() => {
  Village.findById.mockReturnValue({ select: () => ({ lean: async () => null }) });
  BidOverview.aggregate.mockReset();
  BidOverview.aggregate.mockResolvedValue([]);
});

const makeModel = (rows = []) => {
  const matchingRows = (query) =>
    rows.filter((row) => {
      if (!query.$or) return !query.village || query.village.equals(row.village);
      const [byId, byName] = query.$or;
      const { regex, options } = byName.$expr.$regexMatch;
      return (
        byId.village.equals(row.village) ||
        (typeof row.village === 'string' && new RegExp(regex, options).test(row.village))
      );
    });
  return {
    countDocuments: jest.fn(async (query) => matchingRows(query).length),
    find: jest.fn((query) => {
      const matches = matchingRows(query);
      return {
        populate: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        skip: (offset) => ({
          limit: (size) => ({
            lean: () => ({ exec: async () => matches.slice(offset, offset + size) }),
          }),
        }),
      };
    }),
  };
};

describe.each([
  ['listings', listingsController, 'getListings'],
  ['biddings', biddingController, 'getBidListings'],
])('%s village filters', (_name, createController, handler) => {
  it('applies query filters before counting and paging, and gives query parameters precedence', async () => {
    const model = makeModel([
      { _id: 'first-unfiltered', village: otherVillage },
      { _id: 'first-match', village },
      { _id: 'second-match', village },
    ]);
    const res = mockResponse();

    await createController(model)[handler](
      {
        query: { village: String(village), page: '2', size: '1' },
        headers: { village: String(otherVillage), page: '1', size: '10' },
      },
      res,
    );

    expect(model.countDocuments).toHaveBeenCalledWith({ village });
    expect(model.find).toHaveBeenCalledWith({ village });
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          items: [expect.objectContaining({ _id: 'second-match' })],
          pagination: { total: 2, totalPages: 2, currentPage: 2, pageSize: 1 },
        },
      }),
    );
  });

  it('accepts the legacy headers and returns empty results with zero totals', async () => {
    const model = makeModel([{ _id: 'unrelated', village: otherVillage }]);
    const res = mockResponse();

    await createController(model)[handler](
      { query: {}, headers: { village: String(village), size: '1' } },
      res,
    );

    expect(model.find).toHaveBeenCalledWith({ village });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          items: [],
          pagination: { total: 0, totalPages: 0, currentPage: 1, pageSize: 1 },
        },
      }),
    );
  });

  it('includes legacy names with the ID before paging and excludes similar names', async () => {
    Village.findById.mockReturnValueOnce({
      select: () => ({ lean: async () => ({ name: '  Cob (East)\tVillage\u00a0VILLAGE  ' }) }),
    });
    const model = makeModel([
      { _id: 'similar-name', village: 'Cob East Village' },
      { _id: 'similar-prefix', village: 'Cob (East) Annex Village' },
      { _id: 'object-id', village },
      { _id: 'legacy-name', village: '  coB (East)  ' },
    ]);
    const res = mockResponse();

    await createController(model)[handler](
      { query: { village: String(village), page: '2', size: '1' }, headers: {} },
      res,
    );

    expect(Village.findById).toHaveBeenCalledWith(village);
    expect(model.find).toHaveBeenCalledWith(model.countDocuments.mock.calls[0][0]);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          items: [expect.objectContaining({ _id: 'legacy-name' })],
          pagination: { total: 2, totalPages: 2, currentPage: 2, pageSize: 1 },
        },
      }),
    );
  });

  it.each([
    ['page', '0', 'Invalid page number'],
    ['size', '101', 'Invalid page size (1-100)'],
  ])('rejects an invalid %s before querying the database', async (parameter, value, error) => {
    const model = makeModel();
    const res = mockResponse();

    await createController(model)[handler]({ query: { [parameter]: value }, headers: {} }, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error });
    expect(model.countDocuments).not.toHaveBeenCalled();
    expect(model.find).not.toHaveBeenCalled();
  });

  it('rejects an invalid village ID before querying the database', async () => {
    const model = makeModel();
    const res = mockResponse();

    await createController(model)[handler]({ query: { village: 'Cob' }, headers: {} }, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(model.countDocuments).not.toHaveBeenCalled();
    expect(model.find).not.toHaveBeenCalled();
  });
});

it('combines the listings village filter with the requested date overlap', async () => {
  const model = makeModel();
  const res = mockResponse();

  await listingsController(model).getListings(
    {
      query: { village: String(village), availableFrom: '2026-11-01' },
      headers: { availableto: '2026-11-08' },
    },
    res,
  );

  const query = {
    village,
    $and: [
      { availableTo: { $gte: new Date('2026-11-01') } },
      { availableFrom: { $lte: new Date('2026-11-08') } },
    ],
  };
  expect(model.countDocuments).toHaveBeenCalledWith(query);
  expect(model.find).toHaveBeenCalledWith(query);
});

it.each(['availableFrom', 'availableTo'])(
  'rejects an invalid %s before querying listings',
  async (parameter) => {
    const model = makeModel();
    const res = mockResponse();

    await listingsController(model).getListings(
      { query: { [parameter]: 'invalid-date' }, headers: {} },
      res,
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: `Invalid ${parameter} date` });
    expect(model.countDocuments).not.toHaveBeenCalled();
    expect(model.find).not.toHaveBeenCalled();
  },
);

it('returns the highest bid amount for each listing', async () => {
  const model = makeModel([
    {
      _id: 'listing-1',
      village,
      price: 100,
    },
    {
      _id: 'listing-2',
      village,
      price: 200,
    },
  ]);

  BidOverview.aggregate.mockResolvedValueOnce([
    { _id: 'listing-1', highestBid: 350 },
    { _id: 'listing-2', highestBid: 450 },
  ]);

  const res = mockResponse();

  await listingsController(model).getListings(
    { query: { village: String(village) }, headers: {} },
    res,
  );

  const response = res.json.mock.calls[0][0];
  const { items } = response.data;

  expect(items).toEqual([
    expect.objectContaining({ _id: 'listing-1', bidAmount: 350 }),
    expect.objectContaining({ _id: 'listing-2', bidAmount: 450 }),
  ]);

  expect(BidOverview.aggregate).toHaveBeenCalledTimes(1);
});

it('uses the listing price when no bids exist', async () => {
  BidOverview.aggregate.mockResolvedValueOnce([]);

  const model = makeModel([
    {
      _id: 'listing-no-bids',
      village,
      price: 150,
    },
  ]);

  const res = mockResponse();

  await listingsController(model).getListings(
    { query: { village: String(village) }, headers: {} },
    res,
  );

  const response = res.json.mock.calls[0][0];
  const { items } = response.data;

  expect(items).toEqual([
    expect.objectContaining({
      _id: 'listing-no-bids',
      bidAmount: 150,
    }),
  ]);

  expect(BidOverview.aggregate).toHaveBeenCalledTimes(1);
});
