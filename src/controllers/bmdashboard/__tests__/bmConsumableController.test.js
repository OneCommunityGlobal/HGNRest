jest.mock('../../../models/bmdashboard/updateHistory', () => ({
  create: jest.fn().mockResolvedValue({}),
}));

const mongoose = require('mongoose');
const UpdateHistory = require('../../../models/bmdashboard/updateHistory');
const bmConsumableController = require('../bmConsumableController');

const flushPromises = () => new Promise(setImmediate);

mongoose.Types.ObjectId = jest.fn((id) => id);

const mockBuildingConsumable = {
  find: jest.fn(),
  findOne: jest.fn(),
  create: jest.fn(),
  findOneAndUpdate: jest.fn(),
  updateOne: jest.fn(),
};

const mockResponse = {
  status: jest.fn().mockReturnThis(),
  send: jest.fn(),
  json: jest.fn(),
};

const controller = bmConsumableController(mockBuildingConsumable);

describe('Building Consumable Controller', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockResponse.status.mockClear();
    mockResponse.send.mockClear();
    mockResponse.json.mockClear();
  });

  describe('fetchBMConsumables', () => {
    it('should return Available calculated as Bought - Used - Wasted', async () => {
      const mockResult = [
        {
          project: { _id: '1', name: 'Project 1' },
          itemType: { _id: '1', name: 'Item 1', unit: 'kg' },
          stockBought: 64,
          stockUsed: 4,
          stockWasted: 3,
          stockAvailable: 43, // stored value that has drifted
        },
        {
          project: { _id: '1', name: 'Project 1' },
          itemType: { _id: '2', name: 'Item 2', unit: 'kg' },
          stockBought: 13,
          stockUsed: 14,
          stockWasted: 0,
          stockAvailable: 49, // Used is more than Bought, so Available is negative
        },
      ];

      mockBuildingConsumable.find.mockReturnValue({
        populate: jest.fn().mockReturnThis(),
        exec: jest.fn().mockReturnValue(Promise.resolve(mockResult)),
      });

      await controller.fetchBMConsumables({}, mockResponse);
      await flushPromises();

      expect(mockBuildingConsumable.find).toHaveBeenCalled();
      expect(mockResponse.status).toHaveBeenCalledWith(200);
      expect(mockResponse.send).toHaveBeenCalledWith([
        { ...mockResult[0], stockAvailable: 57 },
        { ...mockResult[1], stockAvailable: -1 },
      ]);
    });
  });

  describe('bmPurchaseConsumables', () => {
    const mockRequest = {
      body: {
        projectId: '123',
        consumableId: '456',
        quantity: 10,
        priority: 'high',
        brand: 'TestBrand',
        requestor: {
          requestorId: '789',
        },
      },
    };

    it('should create new consumable if none exists', async () => {
      mockBuildingConsumable.findOne.mockResolvedValue(null);
      mockBuildingConsumable.create.mockResolvedValue({});

      await controller.bmPurchaseConsumables(mockRequest, mockResponse);

      expect(mockBuildingConsumable.create).toHaveBeenCalledWith({
        itemType: '456',
        project: '123',
        purchaseRecord: [
          {
            quantity: 10,
            priority: 'high',
            brandPref: 'TestBrand',
            requestedBy: '789',
          },
        ],
      });
      expect(mockResponse.status).toHaveBeenCalledWith(201);
    });

    it('should update existing consumable', async () => {
      const mockExistingDoc = {
        _id: 'existingId',
        project: '123',
        itemType: '456',
      };

      mockBuildingConsumable.findOne.mockResolvedValue(mockExistingDoc);
      mockBuildingConsumable.findOneAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      });

      await controller.bmPurchaseConsumables(mockRequest, mockResponse);

      expect(mockBuildingConsumable.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'existingId' },
        {
          $push: {
            purchaseRecord: {
              quantity: 10,
              priority: 'high',
              brandPref: 'TestBrand',
              requestedBy: '789',
            },
          },
        },
      );
      expect(mockResponse.status).toHaveBeenCalledWith(201);
    });
  });

  describe('bmPostConsumableUpdateRecord', () => {
    const mockRequest = {
      body: {
        quantityUsed: 10,
        quantityWasted: 5,
        qtyUsedLogUnit: 'units',
        qtyWastedLogUnit: 'units',
        stockAvailable: 100,
        consumable: {
          _id: '123',
          stockBought: 170,
          stockUsed: 50,
          stockWasted: 20,
        },
        date: '2025-02-13',
        requestor: {
          requestorId: '789',
        },
      },
    };

    const submitQuantities = async (stockAvailable, used, wasted) => {
      const [quantityUsed, qtyUsedLogUnit = 'unit'] = used;
      const [quantityWasted, qtyWastedLogUnit = 'unit'] = wasted;
      mockBuildingConsumable.updateOne.mockResolvedValue({});
      await controller.bmPostConsumableUpdateRecord(
        {
          body: {
            ...mockRequest.body,
            consumable: { _id: '123', stockBought: stockAvailable, stockUsed: 0, stockWasted: 0 },
            stockAvailable,
            quantityUsed,
            quantityWasted,
            qtyUsedLogUnit,
            qtyWastedLogUnit,
          },
        },
        mockResponse,
      );
      await flushPromises();
    };

    it.each([
      [0.3, [0.1], [0.2], 0.1, 0.2, 0],
      [0.0003, [0.0003], [0], 0.0003, 0, 0],
      [7, [100, 'percent'], [0], 7, 0, 0],
      [0.001, [10, 'percent'], [0], 0.0001, 0, 0.0009],
      [1.0001, [50, 'percent'], [50, 'percent'], 0.5001, 0.5, 0],
      [0.0001, [50, 'percent'], [50, 'percent'], 0.0001, 0, 0],
      [0.0001, [25, 'percent'], [75, 'percent'], 0, 0.0001, 0],
      [0.0002, [0.0001], [50, 'percent'], 0.0001, 0.0001, 0],
      [0.0002, [40, 'percent'], [40, 'percent'], 0.0001, 0.0001, 0],
      [1, [33.33333, 'percent'], [66.66667, 'percent'], 0.3333, 0.6667, 0],
    ])(
      'allocates stock %s for Used %j and Wasted %j',
      async (stock, used, wasted, stockUsed, stockWasted, balance) => {
        await submitQuantities(stock, used, wasted);
        expect(mockResponse.status).toHaveBeenCalledWith(200);
        const change = mockBuildingConsumable.updateOne.mock.calls[0][1];
        expect(change.$set).toEqual({ stockUsed, stockWasted, stockAvailable: balance });
        expect(change.$push.updateRecord).toMatchObject({
          quantityUsed: stockUsed,
          quantityWasted: stockWasted,
        });
        const { changes } = UpdateHistory.create.mock.calls[0][0];
        expect(changes.stockAvailable).toEqual({ old: stock, new: balance });
        expect(changes.stockUsed?.new ?? 0).toBe(stockUsed);
        expect(changes.stockWasted?.new ?? 0).toBe(stockWasted);
      },
    );

    it('keeps cumulative totals and the fetched balance consistent after a decimal update', async () => {
      const consumable = { _id: '123', stockBought: 1, stockUsed: 0.4, stockWasted: 0.3 };
      mockBuildingConsumable.updateOne.mockResolvedValue({});
      await controller.bmPostConsumableUpdateRecord(
        {
          body: {
            ...mockRequest.body,
            consumable,
            stockAvailable: 0.3,
            quantityUsed: 0.1,
            quantityWasted: 0.2,
          },
        },
        mockResponse,
      );
      await flushPromises();
      const change = mockBuildingConsumable.updateOne.mock.calls[0][1];
      expect(change.$set).toEqual({ stockUsed: 0.5, stockWasted: 0.5, stockAvailable: 0 });
      expect(change.$push.updateRecord).toMatchObject({ quantityUsed: 0.1, quantityWasted: 0.2 });
      expect(UpdateHistory.create.mock.calls[0][0].changes).toEqual({
        stockUsed: { old: 0.4, new: 0.5 },
        stockWasted: { old: 0.3, new: 0.5 },
        stockAvailable: { old: 0.3, new: 0 },
      });

      mockBuildingConsumable.find.mockReturnValue({
        populate: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([{ ...consumable, ...change.$set }]),
      });
      await controller.fetchBMConsumables({}, mockResponse);
      await flushPromises();
      expect(mockResponse.send).toHaveBeenLastCalledWith([{ ...consumable, ...change.$set }]);
    });

    it.each([
      [0.3, [0.1], [0.2001], /exceed/i],
      [0.0002, [0.0001], [51, 'percent'], /exceed/i],
      [1, [60, 'percent'], [40.0001, 'percent'], /exceed/i],
      [1, [0.12345], [0], /Used.*4 decimal/i],
      [1, [0], [1e-7], /Wasted.*4 decimal/i],
      [0.001, [1, 'percent'], [0], /round to zero/i],
      [1, [0], [0], /zero/i],
      [1, [null], [0.1], /number/i],
      [1, [0.1], [Infinity], /number/i],
      [1, [NaN], [0.1], /number/i],
    ])(
      'rejects stock %s with Used %j and Wasted %j before writes',
      async (stock, used, wasted, error) => {
        await submitQuantities(stock, used, wasted);
        expect(mockResponse.status.mock.calls[0][0]).toBeGreaterThanOrEqual(400);
        expect(mockResponse.send).toHaveBeenCalledWith({ message: expect.stringMatching(error) });
        expect(mockBuildingConsumable.updateOne).not.toHaveBeenCalled();
        expect(UpdateHistory.create).not.toHaveBeenCalled();
      },
    );

    it('should update consumable records successfully', async () => {
      mockBuildingConsumable.updateOne.mockResolvedValue({});

      await controller.bmPostConsumableUpdateRecord(mockRequest, mockResponse);
      await flushPromises();

      expect(mockBuildingConsumable.updateOne).toHaveBeenCalledWith(
        { _id: '123' },
        {
          $set: {
            stockUsed: 60,
            stockWasted: 25,
            stockAvailable: 85, // 170 bought - 60 used - 25 wasted
          },
          $push: {
            updateRecord: {
              date: '2025-02-13',
              createdBy: '789',
              quantityUsed: 10,
              quantityWasted: 5,
            },
          },
        },
      );
      expect(mockResponse.status).toHaveBeenCalledWith(200);
    });

    it('should handle percentage calculations correctly', async () => {
      const percentRequest = {
        body: {
          ...mockRequest.body,
          quantityUsed: 10,
          quantityWasted: 5,
          qtyUsedLogUnit: 'percent',
          qtyWastedLogUnit: 'percent',
        },
      };

      mockBuildingConsumable.updateOne.mockResolvedValue({});

      await controller.bmPostConsumableUpdateRecord(percentRequest, mockResponse);
      await flushPromises();

      const expectedUsed = 10; // 10% of 100
      const expectedWasted = 5; // 5% of 100
      const newStockUsed = 50 + expectedUsed;
      const newStockWasted = 20 + expectedWasted;
      const newAvailable = 170 - newStockUsed - newStockWasted; // Bought - Used - Wasted

      expect(mockBuildingConsumable.updateOne).toHaveBeenCalledWith(
        { _id: '123' },
        {
          $set: {
            stockUsed: newStockUsed,
            stockWasted: newStockWasted,
            stockAvailable: newAvailable,
          },
          $push: {
            updateRecord: {
              date: '2025-02-13',
              createdBy: '789',
              quantityUsed: expectedUsed,
              quantityWasted: expectedWasted,
            },
          },
        },
      );
      expect(mockResponse.status).toHaveBeenCalledWith(200);
    });

    it('should reject when quantities exceed available stock', async () => {
      const invalidRequest = {
        body: {
          ...mockRequest.body,
          quantityUsed: 60,
          quantityWasted: 50,
        },
      };

      await controller.bmPostConsumableUpdateRecord(invalidRequest, mockResponse);

      expect(mockResponse.status).toHaveBeenCalledWith(500);
      expect(mockResponse.send).toHaveBeenCalledWith({
        message:
          'Please check the used and wasted stock values. Either individual values or their sum exceeds the total stock available.',
      });
    });

    it('should reject negative quantities', async () => {
      const negativeRequest = {
        body: {
          ...mockRequest.body,
          quantityUsed: -10,
          quantityWasted: 5,
        },
      };

      await controller.bmPostConsumableUpdateRecord(negativeRequest, mockResponse);

      expect(mockResponse.status).toHaveBeenCalledWith(500);
      expect(mockResponse.send).toHaveBeenCalledWith({
        message: 'Please check the used and wasted stock values. Negative numbers are invalid.',
      });
    });
  });

  describe('bmUpdateConsumablePurchaseStatus', () => {
    it('should add an approved purchase to both Bought and Available', async () => {
      mockBuildingConsumable.findOne.mockResolvedValue({
        purchaseRecord: [{ _id: 'purchase1', status: 'Pending' }],
      });
      mockBuildingConsumable.findOneAndUpdate.mockResolvedValue({ _id: '123' });

      const request = {
        body: {
          purchaseId: 'purchase1',
          status: 'Approved',
          quantity: 10,
          requestor: { role: 'Owner' },
        },
      };

      await controller.bmUpdateConsumablePurchaseStatus(request, mockResponse);

      expect(mockBuildingConsumable.findOneAndUpdate).toHaveBeenCalledWith(
        { 'purchaseRecord._id': 'purchase1' },
        {
          $set: { 'purchaseRecord.$.status': 'Approved' },
          $inc: { stockBought: 10, stockAvailable: 10 },
        },
        { new: true },
      );
      expect(mockResponse.status).toHaveBeenCalledWith(200);
    });
  });
});
