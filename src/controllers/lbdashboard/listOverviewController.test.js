jest.mock('../../models/lbdashboard/listings', () => ({ findById: jest.fn() }));
jest.mock('../../models/lbdashboard/villages', () => ({ findOne: jest.fn() }));
jest.mock('../../models/lbdashboard/listingAvailability', () => ({}));

const mongoose = require('mongoose');
const Listings = require('../../models/lbdashboard/listings');
const Village = require('../../models/lbdashboard/villages');
const { getListOverview } = require('./listOverviewController');

const LISTING_ID = '507f1f77bcf86cd799439011';
const VILLAGE_ID = new mongoose.Types.ObjectId();

const listing = {
  _id: LISTING_ID,
  title: 'Cabin',
  images: ['img.png'],
  amenities: ['wifi'],
  price: 100,
  village: VILLAGE_ID,
};

const getOverview = async (id = LISTING_ID) => {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  await getListOverview({ params: { id } }, res);
  return res;
};

const mockVillage = (value) =>
  Village.findOne.mockReturnValue({ select: jest.fn().mockResolvedValue(value) });

describe('listOverviewController.getListOverview', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Listings.findById.mockResolvedValue(listing);
  });

  it('looks the village up by id and returns its amenities', async () => {
    mockVillage({ amenities: ['pool'] });

    const res = await getOverview();

    expect(Village.findOne).toHaveBeenCalledWith({ _id: VILLAGE_ID });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      listingId: LISTING_ID,
      title: 'Cabin',
      images: ['img.png'],
      unitAmenities: ['wifi'],
      villageAmenities: ['pool'],
      price: 100,
    });
  });

  it('looks the village up by name for older listings that store the name', async () => {
    Listings.findById.mockResolvedValue({ ...listing, village: 'Willow' });
    mockVillage({ amenities: ['pool'] });

    const res = await getOverview();

    expect(Village.findOne).toHaveBeenCalledWith({ name: 'Willow' });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ villageAmenities: ['pool'] }));
  });

  it('still returns the listing when its village no longer exists', async () => {
    mockVillage(null);

    const res = await getOverview();

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ villageAmenities: [] }));
  });

  it('still returns the listing when it has no village', async () => {
    Listings.findById.mockResolvedValue({ ...listing, village: undefined });

    const res = await getOverview();

    expect(Village.findOne).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ villageAmenities: [] }));
  });

  it('returns 400 for an invalid or unknown listing id', async () => {
    expect((await getOverview('bad-id')).status).toHaveBeenCalledWith(400);

    Listings.findById.mockResolvedValue(null);
    expect((await getOverview()).status).toHaveBeenCalledWith(400);
  });
});
