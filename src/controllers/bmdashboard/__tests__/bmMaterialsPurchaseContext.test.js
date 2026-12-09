// Tests for the purchase-request context fields: neededBy, justification,
// estimated cost, and the optional attachment.
jest.mock('../../../utilities/queryParamParser', () => ({ parseMultiSelectQueryParam: jest.fn() }));
jest.mock('../../../utilities/materialCostCorrelationDateUtils', () => ({
  parseAndNormalizeDateRangeUTC: jest.fn(),
  normalizeStartDate: jest.fn(),
}));
jest.mock('../../../utilities/materialCostCorrelationHelpers', () => ({}));
jest.mock('../../../startup/logger', () => ({ logException: jest.fn() }));
jest.mock('../../../models/bmdashboard/buildingProject', () => ({}));
jest.mock('../../../models/bmdashboard/buildingInventoryType', () => ({ invTypeBase: {} }));
jest.mock('../../../utilities/AzureBlobImages', () => ({
  uploadFileToAzureBlobStorage: jest.fn(),
  deleteBlobFromAzureBlobStorage: jest.fn(),
}));

const mongoose = require('mongoose');
const {
  uploadFileToAzureBlobStorage,
  deleteBlobFromAzureBlobStorage,
} = require('../../../utilities/AzureBlobImages');
const bmMaterialsController = require('../bmMaterialsController');

const PROJECT_ID = '507f1f77bcf86cd799439011';
const MAT_TYPE_ID = '507f1f77bcf86cd799439012';
const REQUESTOR_ID = '507f1f77bcf86cd799439013';

const toDateString = (offsetDays) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
};

const makeRes = () => ({
  status: jest.fn().mockReturnThis(),
  send: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
});

const resolvingThenable = () => ({
  then(cb) {
    cb();
    return { catch: jest.fn() };
  },
});

const rejectingThenable = (error) => ({
  then() {
    return {
      catch(cb) {
        return cb(error);
      },
    };
  },
});

describe('bmMaterialsController purchase context', () => {
  let Model;
  let controller;
  const originalEnv = { ...process.env };

  const baseBody = (extra = {}) => ({
    primaryId: PROJECT_ID,
    secondaryId: MAT_TYPE_ID,
    quantity: 10,
    priority: 'High',
    brand: 'Acme',
    requestor: { requestorId: REQUESTOR_ID },
    ...extra,
  });

  const mockPriceHistory = (rows) => {
    Model.aggregate.mockReturnValue({ exec: jest.fn().mockResolvedValue(rows) });
  };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...originalEnv };
    Model = {
      aggregate: jest.fn(),
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation(resolvingThenable),
      findOneAndUpdate: jest.fn(),
    };
    mockPriceHistory([]);
    controller = bmMaterialsController(Model);
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe('validation', () => {
    it('rejects a Needed By date in the past', async () => {
      const res = makeRes();
      await controller.bmPurchaseMaterials({ body: baseBody({ neededBy: toDateString(-5) }) }, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ field: 'neededBy' }));
      expect(Model.create).not.toHaveBeenCalled();
    });

    it('rejects an invalid Needed By date', async () => {
      const res = makeRes();
      await controller.bmPurchaseMaterials({ body: baseBody({ neededBy: 'not-a-date' }) }, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ field: 'neededBy' }));
    });

    it('accepts today as Needed By date', async () => {
      const res = makeRes();
      await controller.bmPurchaseMaterials({ body: baseBody({ neededBy: toDateString(0) }) }, res);
      expect(res.status).toHaveBeenCalledWith(201);
    });

    it('rejects a justification over 500 characters', async () => {
      const res = makeRes();
      await controller.bmPurchaseMaterials(
        { body: baseBody({ justification: 'x'.repeat(501) }) },
        res,
      );
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ field: 'justification' }));
    });
  });

  describe('saved purchase record', () => {
    it('stores neededBy, trimmed justification, brand and server-side cost estimate', async () => {
      mockPriceHistory([{ _id: null, unitCost: 12.5, sampleSize: 3 }]);
      const res = makeRes();
      const neededBy = toDateString(7);
      await controller.bmPurchaseMaterials(
        { body: baseBody({ neededBy, justification: '  Foundation work for Building 3 ' }) },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(201);
      const [record] = Model.create.mock.calls[0][0].purchaseRecord;
      expect(record).toEqual(
        expect.objectContaining({
          brandPref: 'Acme',
          justification: 'Foundation work for Building 3',
          estimatedUnitCost: 12.5,
          estimatedTotalCost: 125,
        }),
      );
      expect(record.neededBy.toISOString().slice(0, 10)).toBe(neededBy);
    });

    it('omits the estimate when there is no price history', async () => {
      const res = makeRes();
      await controller.bmPurchaseMaterials({ body: baseBody() }, res);
      const [record] = Model.create.mock.calls[0][0].purchaseRecord;
      expect(record.estimatedUnitCost).toBeUndefined();
      expect(record.estimatedTotalCost).toBeUndefined();
    });

    it('still saves the request if the estimate lookup fails', async () => {
      Model.aggregate.mockReturnValue({ exec: jest.fn().mockRejectedValue(new Error('boom')) });
      const res = makeRes();
      await controller.bmPurchaseMaterials({ body: baseBody() }, res);
      expect(res.status).toHaveBeenCalledWith(201);
    });
  });

  describe('attachment', () => {
    const file = {
      originalname: 'Vendor Quote.pdf',
      mimetype: 'application/pdf',
      buffer: Buffer.from('pdf'),
    };

    it('returns 503 when Azure storage is not configured', async () => {
      delete process.env.AZURE_STORAGE_CONNECTION_STRING;
      delete process.env.AZURE_STORAGE_CONTAINER_NAME;
      const res = makeRes();
      await controller.bmPurchaseMaterials({ body: baseBody(), file }, res);
      expect(res.status).toHaveBeenCalledWith(503);
      expect(Model.create).not.toHaveBeenCalled();
    });

    it('uploads the file and stores its details on the record', async () => {
      process.env.AZURE_STORAGE_CONNECTION_STRING = 'conn';
      process.env.AZURE_STORAGE_CONTAINER_NAME = 'container';
      uploadFileToAzureBlobStorage.mockResolvedValue('https://blob/quote.pdf');
      const res = makeRes();
      await controller.bmPurchaseMaterials({ body: baseBody(), file }, res);

      expect(res.status).toHaveBeenCalledWith(201);
      const blobName = uploadFileToAzureBlobStorage.mock.calls[0][1];
      expect(blobName).toMatch(/^materials\/purchase\/[a-f0-9]{24}\/\d+_vendor_quote\.pdf$/);
      const [record] = Model.create.mock.calls[0][0].purchaseRecord;
      expect(record.attachment).toEqual({
        url: 'https://blob/quote.pdf',
        fileName: 'Vendor Quote.pdf',
        mimeType: 'application/pdf',
        blobName,
      });
    });

    it('deletes the uploaded blob when the database write fails', async () => {
      process.env.AZURE_STORAGE_CONNECTION_STRING = 'conn';
      process.env.AZURE_STORAGE_CONTAINER_NAME = 'container';
      uploadFileToAzureBlobStorage.mockResolvedValue('https://blob/quote.pdf');
      Model.create.mockImplementation(() => rejectingThenable(new Error('db down')));
      const res = makeRes();
      await controller.bmPurchaseMaterials({ body: baseBody(), file }, res);
      await new Promise(setImmediate);

      expect(deleteBlobFromAzureBlobStorage).toHaveBeenCalledWith(
        uploadFileToAzureBlobStorage.mock.calls[0][1],
      );
      expect(res.status).toHaveBeenCalledWith(500);
    });
  });

  describe('bmGetMaterialCostEstimate', () => {
    it('returns 400 for an invalid material id', async () => {
      const res = makeRes();
      await controller.bmGetMaterialCostEstimate({ params: { matTypeId: 'bad' } }, res);
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('returns the average unit cost', async () => {
      mockPriceHistory([{ _id: null, unitCost: 3.456, sampleSize: 4 }]);
      const res = makeRes();
      await controller.bmGetMaterialCostEstimate({ params: { matTypeId: MAT_TYPE_ID } }, res);
      expect(Model.aggregate.mock.calls[0][0][0].$match.itemType).toBeInstanceOf(
        mongoose.Types.ObjectId,
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ unitCost: 3.46, sampleSize: 4 });
    });

    it('returns a null unit cost when there is no price history', async () => {
      const res = makeRes();
      await controller.bmGetMaterialCostEstimate({ params: { matTypeId: MAT_TYPE_ID } }, res);
      expect(res.json).toHaveBeenCalledWith({ unitCost: null, sampleSize: 0 });
    });
  });
});
