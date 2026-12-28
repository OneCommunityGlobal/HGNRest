jest.mock('../../../models/lbdashboard/villages', () => {
  const Village = jest.fn();
  Village.find = jest.fn();
  Village.findOne = jest.fn();
  Village.findById = jest.fn();
  Village.findByIdAndDelete = jest.fn();
  return Village;
});

const Village = require('../../../models/lbdashboard/villages');
const villagesController = require('../villages');

const makeRes = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
});

const makeReq = (body = {}, params = {}) => ({
  body,
  params,
  query: {},
  headers: {},
  cookies: {},
});

const runValidation = async (req, validations) => {
  await Promise.all(validations.map((validation) => validation.run(req)));
};

describe('villagesController', () => {
  let controller;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = villagesController();
  });

  describe('getAllVillages', () => {
    it('returns all villages', async () => {
      const villages = [{ _id: 'village-1', name: 'Spring Village' }];
      Village.find.mockResolvedValue(villages);
      const res = makeRes();

      await controller.getAllVillages({}, res);

      expect(Village.find).toHaveBeenCalledWith();
      expect(res.json).toHaveBeenCalledWith(villages);
    });

    it('returns 500 when the lookup fails', async () => {
      Village.find.mockRejectedValue(new Error('database unavailable'));
      const res = makeRes();

      await controller.getAllVillages({}, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ message: 'database unavailable' });
    });
  });

  describe('getVillageByRegion', () => {
    it('returns the village for a region', async () => {
      const village = { regionId: 'C', name: 'Spring Village' };
      Village.findOne.mockResolvedValue(village);
      const res = makeRes();

      await controller.getVillageByRegion({ params: { regionId: 'C' } }, res);

      expect(Village.findOne).toHaveBeenCalledWith({ regionId: 'C' });
      expect(res.json).toHaveBeenCalledWith(village);
    });

    it('returns 404 when no village matches the region', async () => {
      Village.findOne.mockResolvedValue(null);
      const res = makeRes();

      await controller.getVillageByRegion({ params: { regionId: 'C' } }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ message: 'Village not found' });
    });
  });

  describe('createVillage', () => {
    it('validates input and saves a village', async () => {
      const body = {
        name: 'Spring Village',
        regionId: 'C',
        listingLinks: [{ name: 'Available homes', url: 'https://example.com/listings' }],
        description: 'A new community',
        imageLink: 'https://example.com/village.png',
        position: { left: '49.75%', top: '48%' },
        properties: [
          {
            unit: 1,
            currentBid: 100,
            description: 'A small home',
            link: 'https://example.com/home',
          },
        ],
        villageMapLink: 'https://example.com/map',
        amenities: ['Water', 'Electricity'],
      };
      const savedVillage = { _id: 'village-1', ...body };
      const save = jest.fn().mockResolvedValue(savedVillage);
      Village.mockImplementationOnce(() => ({ save }));
      const req = makeReq(body);
      await runValidation(req, controller.validateVillage);
      const res = makeRes();

      await controller.createVillage(req, res);

      expect(Village).toHaveBeenCalledWith(body);
      expect(save).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith(savedVillage);
    });

    it('returns validation errors without creating a village', async () => {
      const req = makeReq({ name: 'A' });
      await runValidation(req, controller.validateVillage);
      const res = makeRes();

      await controller.createVillage(req, res);

      expect(Village).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Validation Error',
        errors: expect.arrayContaining([
          expect.objectContaining({ msg: 'Village name must be between 2 and 100 characters' }),
        ]),
      });
    });

    it('returns 400 when saving fails', async () => {
      const req = makeReq({ name: 'Spring Village' });
      await runValidation(req, controller.validateVillage);
      Village.mockImplementationOnce(() => ({
        save: jest.fn().mockRejectedValue(new Error('save failed')),
      }));
      const res = makeRes();

      await controller.createVillage(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ message: 'save failed' });
    });
  });

  describe('getVillageById', () => {
    it('returns the village when found', async () => {
      const village = { _id: 'village-1', name: 'Spring Village' };
      Village.findById.mockResolvedValue(village);
      const res = makeRes();

      await controller.getVillageById({ params: { id: 'village-1' } }, res);

      expect(Village.findById).toHaveBeenCalledWith('village-1');
      expect(res.json).toHaveBeenCalledWith(village);
    });

    it('returns 404 when the village does not exist', async () => {
      Village.findById.mockResolvedValue(null);
      const res = makeRes();

      await controller.getVillageById({ params: { id: 'missing' } }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ message: 'Village not found' });
    });
  });

  describe('updateVillage', () => {
    it('updates the allowed village fields and saves the document', async () => {
      const village = {
        name: 'Old name',
        regionId: '1',
        save: jest.fn().mockResolvedValue({ name: 'Spring Village' }),
      };
      const body = {
        name: 'Spring Village',
        regionId: 'C',
        listingLinks: [],
        description: 'A new community',
        imageLink: 'https://example.com/village.png',
        position: { left: '10%', top: '20%' },
        properties: [],
        villageMapLink: 'https://example.com/map',
        amenities: ['Water'],
        ignored: 'not editable',
      };
      Village.findById.mockResolvedValue(village);
      const req = makeReq(body, { id: 'village-1' });
      await runValidation(req, controller.validateVillage);
      const res = makeRes();

      await controller.updateVillage(req, res);

      expect(village).toMatchObject({
        name: 'Spring Village',
        regionId: 'C',
        listingLinks: [],
        description: 'A new community',
        imageLink: 'https://example.com/village.png',
        position: { left: '10%', top: '20%' },
        properties: [],
        villageMapLink: 'https://example.com/map',
        amenities: ['Water'],
      });
      expect(village.ignored).toBeUndefined();
      expect(village.save).toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith({ name: 'Spring Village' });
    });

    it('returns 400 for invalid input without looking up the village', async () => {
      const req = makeReq({ villageMapLink: 'not a URL' }, { id: 'village-1' });
      await runValidation(req, controller.validateVillage);
      const res = makeRes();

      await controller.updateVillage(req, res);

      expect(Village.findById).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json.mock.calls[0][0].errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ msg: 'Village map link must be a valid URL' }),
        ]),
      );
    });

    it('returns 404 when the village to update does not exist', async () => {
      Village.findById.mockResolvedValue(null);
      const req = makeReq({ name: 'Spring Village' }, { id: 'missing' });
      await runValidation(req, controller.validateVillage);
      const res = makeRes();

      await controller.updateVillage(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ message: 'Village not found' });
    });
  });

  describe('deleteVillage', () => {
    it('deletes the village when found', async () => {
      Village.findByIdAndDelete.mockResolvedValue({ _id: 'village-1' });
      const res = makeRes();

      await controller.deleteVillage({ params: { id: 'village-1' } }, res);

      expect(Village.findByIdAndDelete).toHaveBeenCalledWith('village-1');
      expect(res.json).toHaveBeenCalledWith({ message: 'Village deleted successfully' });
    });

    it('returns 404 when the village to delete does not exist', async () => {
      Village.findByIdAndDelete.mockResolvedValue(null);
      const res = makeRes();

      await controller.deleteVillage({ params: { id: 'missing' } }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ message: 'Village not found' });
    });
  });
});
