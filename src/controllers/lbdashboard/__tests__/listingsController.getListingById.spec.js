jest.mock('jsonwebtoken');
jest.mock('../../../models/role');
jest.mock('../../../models/lbdashboard/villages');

const jwt = require('jsonwebtoken');
const moment = require('moment');
const Role = require('../../../models/role');
const listingsController = require('../listingsController');

const listing = { _id: 'listing-1', amenities: ['wifi'], createdBy: { _id: 'host-1' } };

const buildListingModel = () => {
  const lean = jest.fn().mockResolvedValue(listing);
  const populate = jest.fn(() => ({ lean }));
  return { findById: jest.fn(() => ({ populate })) };
};

const buildRes = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
});

describe('listingsController.getListingById', () => {
  let ListingHome;
  let controller;

  beforeEach(() => {
    jest.clearAllMocks();
    jwt.verify.mockReturnValue({
      userid: 'u1',
      role: 'Volunteer',
      expiryTimestamp: moment().add(1, 'day').toISOString(),
    });
    Role.findOne.mockResolvedValue({ permissions: [] });
    ListingHome = buildListingModel();
    controller = listingsController(ListingHome);
  });

  it('reads the listing id from the query string (browser GET)', async () => {
    const req = { headers: { authorization: 'token' }, query: { id: 'listing-1' }, body: {} };
    const res = buildRes();

    await controller.getListingById(req, res);

    expect(ListingHome.findById).toHaveBeenCalledWith('listing-1');
    expect(res.json).toHaveBeenCalledWith({
      status: 200,
      data: expect.objectContaining({ _id: 'listing-1', createdBy: { _id: 'host-1' } }),
    });
  });

  it('still reads the listing id from the body', async () => {
    const req = { headers: { authorization: 'token' }, query: {}, body: { id: 'listing-1' } };
    const res = buildRes();

    await controller.getListingById(req, res);

    expect(ListingHome.findById).toHaveBeenCalledWith('listing-1');
    expect(res.status).not.toHaveBeenCalled();
  });

  it('returns 400 when the id is in neither the query nor the body', async () => {
    const req = { headers: { authorization: 'token' }, query: {}, body: {} };
    const res = buildRes();

    await controller.getListingById(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Missing listing id (query or body)' });
    expect(ListingHome.findById).not.toHaveBeenCalled();
  });
});
