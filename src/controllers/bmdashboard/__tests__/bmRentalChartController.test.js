const mockRentalFind = jest.fn();
const mockRentalAggregate = jest.fn();
const mockBuildingProjectFind = jest.fn();
const mockToolFind = jest.fn();
const mockEquipmentFind = jest.fn();

jest.mock('mongoose', () => {
  const ObjectId = jest.fn((value) => `oid:${value}`);
  ObjectId.isValid = jest.fn();

  return {
    Types: {
      ObjectId,
    },
  };
});

jest.mock('../../../models/bmdashboard/buildingRentalChart', () => ({
  find: mockRentalFind,
  aggregate: mockRentalAggregate,
}));

jest.mock('../../../models/bmdashboard/buildingProject', () => ({
  find: mockBuildingProjectFind,
}));

jest.mock('../../../models/bmdashboard/buildingInventoryItem', () => ({
  buildingTool: { find: mockToolFind },
  buildingEquipment: { find: mockEquipmentFind },
}));

const mongoose = require('mongoose');
const bmRentalChartController = require('../bmRentalChartController');

const VALID_PROJECT_ID = '507f1f77bcf86cd799439011';

const VALID_ITEM_ID = '507f1f77bcf86cd799439022';

// find(filter).select().populate().lean().exec() resolving to docs
const mockFindChain = (findMock, docs) => {
  const exec = jest.fn().mockResolvedValue(docs);
  const lean = jest.fn().mockReturnValue({ exec });
  const populate = jest.fn().mockReturnValue({ lean });
  const select = jest.fn().mockReturnValue({ populate });
  findMock.mockReturnValue({ select });
  return { select, populate };
};

const rentalDoc = (id, name, overrides = {}) => ({
  _id: id,
  itemType: { _id: `type-${id}`, name },
  project: VALID_PROJECT_ID,
  purchaseStatus: 'Rental',
  rentedOnDate: new Date('2024-03-01'),
  rentalDueDate: new Date('2024-03-15'),
  ...overrides,
});

const makeRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnThis();
  res.json = jest.fn().mockReturnThis();
  return res;
};

describe('bmRentalChartController', () => {
  let controller;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = bmRentalChartController();
  });

  describe('getAllRentalCosts', () => {
    it('returns all rental costs', async () => {
      const rentals = [
        {
          projectId: VALID_PROJECT_ID,
          date: new Date('2024-01-01'),
          toolName: 'Hammer',
          rentalCost: 100,
          totalMaterialCost: 250,
        },
      ];

      const exec = jest.fn().mockResolvedValue(rentals);
      const lean = jest.fn().mockReturnValue({ exec });
      const select = jest.fn().mockReturnValue({ lean });

      mockRentalFind.mockReturnValue({ select });

      const req = {};
      const res = makeRes();

      await controller.getAllRentalCosts(req, res);

      expect(mockRentalFind).toHaveBeenCalledWith({});
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        count: 1,
        data: rentals,
      });
    });

    it('returns 500 when fetching rental costs fails', async () => {
      const exec = jest.fn().mockRejectedValue(new Error('DB failure'));
      const lean = jest.fn().mockReturnValue({ exec });
      const select = jest.fn().mockReturnValue({ lean });

      mockRentalFind.mockReturnValue({ select });

      const req = {};
      const res = makeRes();

      await controller.getAllRentalCosts(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'Server error DB failure',
      });
    });
  });

  describe('getRentalCostOverTime', () => {
    it('returns 400 for an invalid projectId', async () => {
      mongoose.Types.ObjectId.isValid.mockReturnValue(false);

      const req = {
        query: {
          projectId: 'invalid-id',
        },
      };
      const res = makeRes();

      await controller.getRentalCostOverTime(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'Invalid projectId',
      });
      expect(mockRentalAggregate).not.toHaveBeenCalled();
    });

    it('aggregates rental costs without filters', async () => {
      const result = [
        { date: '2024-01-01', value: 100 },
        { date: '2024-01-02', value: 200 },
      ];

      mockRentalAggregate.mockResolvedValue(result);

      const req = { query: {} };
      const res = makeRes();

      await controller.getRentalCostOverTime(req, res);

      expect(mockRentalAggregate).toHaveBeenCalledWith([
        { $match: {} },
        {
          $group: {
            _id: {
              $dateToString: {
                format: '%Y-%m-%d',
                date: '$date',
              },
            },
            value: {
              $sum: '$rentalCost',
            },
          },
        },
        { $sort: { _id: 1 } },
        {
          $project: {
            _id: 0,
            date: '$_id',
            value: 1,
          },
        },
      ]);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(result);
    });

    it('filters rental costs by projectId', async () => {
      mongoose.Types.ObjectId.isValid.mockReturnValue(true);
      mockRentalAggregate.mockResolvedValue([]);

      const req = {
        query: {
          projectId: VALID_PROJECT_ID,
        },
      };
      const res = makeRes();

      await controller.getRentalCostOverTime(req, res);

      const pipeline = mockRentalAggregate.mock.calls[0][0];

      expect(pipeline[0]).toEqual({
        $match: {
          projectId: {
            $in: [VALID_PROJECT_ID, expect.any(mongoose.Types.ObjectId)],
          },
        },
      });

      expect(mongoose.Types.ObjectId).toHaveBeenCalledWith(VALID_PROJECT_ID);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('filters rental costs by start and end date', async () => {
      mockRentalAggregate.mockResolvedValue([]);

      const req = {
        query: {
          startDate: '2024-01-01',
          endDate: '2024-01-31',
        },
      };
      const res = makeRes();

      await controller.getRentalCostOverTime(req, res);

      const pipeline = mockRentalAggregate.mock.calls[0][0];
      const match = pipeline[0].$match;

      expect(match.date.$gte).toEqual(new Date('2024-01-01'));

      const expectedEnd = new Date('2024-01-31');
      expectedEnd.setUTCHours(23, 59, 59, 999);

      expect(match.date.$lte).toEqual(expectedEnd);
    });

    it('returns 500 when aggregation fails', async () => {
      mockRentalAggregate.mockRejectedValue(new Error('Aggregation failed'));

      const req = { query: {} };
      const res = makeRes();

      await controller.getRentalCostOverTime(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'Server error Aggregation failed',
      });
    });

    it('returns 400 for an invalid item id', async () => {
      mongoose.Types.ObjectId.isValid.mockImplementation((id) => id === VALID_PROJECT_ID);

      const req = { query: { projectId: VALID_PROJECT_ID, item: 'bad-id' } };
      const res = makeRes();

      await controller.getRentalCostOverTime(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Invalid item' });
      expect(mockRentalAggregate).not.toHaveBeenCalled();
    });

    it("filters rental costs by the selected item's name within the project", async () => {
      mongoose.Types.ObjectId.isValid.mockReturnValue(true);
      mockFindChain(mockToolFind, []);
      mockFindChain(mockEquipmentFind, [rentalDoc(VALID_ITEM_ID, 'combine harvester')]);
      mockRentalAggregate.mockResolvedValue([{ date: '2024-03-02', value: 40 }]);

      const req = { query: { projectId: VALID_PROJECT_ID, item: VALID_ITEM_ID } };
      const res = makeRes();

      await controller.getRentalCostOverTime(req, res);

      expect(mockToolFind).toHaveBeenCalledWith({ _id: VALID_ITEM_ID, project: VALID_PROJECT_ID });
      expect(mockEquipmentFind).toHaveBeenCalledWith({
        _id: VALID_ITEM_ID,
        project: VALID_PROJECT_ID,
      });
      expect(mockRentalAggregate.mock.calls[0][0][0].$match.toolName).toBe('combine harvester');
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith([{ date: '2024-03-02', value: 40 }]);
    });

    it('returns 404 when the item is not one of the project items', async () => {
      mongoose.Types.ObjectId.isValid.mockReturnValue(true);
      mockFindChain(mockToolFind, []);
      mockFindChain(mockEquipmentFind, []);

      const req = { query: { projectId: VALID_PROJECT_ID, item: VALID_ITEM_ID } };
      const res = makeRes();

      await controller.getRentalCostOverTime(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(mockRentalAggregate).not.toHaveBeenCalled();
    });
  });

  describe('getRentalItems', () => {
    beforeEach(() => {
      mongoose.Types.ObjectId.isValid.mockImplementation((id) => id === VALID_PROJECT_ID);
    });

    it.each([
      ['missing', {}],
      ['invalid', { projectId: 'not-an-id' }],
    ])('returns 400 when projectId is %s', async (_label, query) => {
      const res = makeRes();

      await controller.getRentalItems({ query }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Invalid projectId' });
      expect(mockToolFind).not.toHaveBeenCalled();
    });

    it('returns 400 for an unparseable date', async () => {
      const res = makeRes();

      await controller.getRentalItems(
        { query: { projectId: VALID_PROJECT_ID, startDate: 'nope' } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Invalid date range' });
    });

    it('queries only rental records of the project, so purchased items are excluded', async () => {
      const toolChain = mockFindChain(mockToolFind, []);
      mockFindChain(mockEquipmentFind, []);
      const res = makeRes();

      await controller.getRentalItems({ query: { projectId: VALID_PROJECT_ID } }, res);

      const expectedFilter = {
        project: VALID_PROJECT_ID,
        purchaseStatus: { $in: ['Rental', 'Rented', 'Returned'] },
      };
      expect(mockToolFind).toHaveBeenCalledWith(expectedFilter);
      expect(mockEquipmentFind).toHaveBeenCalledWith(expectedFilter);
      expect(expectedFilter.purchaseStatus.$in).not.toContain('Purchased');
      expect(toolChain.populate).toHaveBeenCalledWith({ path: 'itemType', select: 'name' });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith([]);
    });

    it('returns tools and equipment, sorted by name, labelled by kind', async () => {
      mockFindChain(mockToolFind, [
        rentalDoc('t1', 'sampleTool1'),
        rentalDoc('t2', 'SBN hammer F13'),
        rentalDoc('t3', null, { itemType: null }),
      ]);
      mockFindChain(mockEquipmentFind, [
        rentalDoc('e1', 'combine harvester', { purchaseStatus: 'Rented' }),
      ]);
      const res = makeRes();

      await controller.getRentalItems({ query: { projectId: VALID_PROJECT_ID } }, res);

      const data = res.json.mock.calls[0][0];
      expect(data.map(({ id, name, kind }) => ({ id, name, kind }))).toEqual([
        { id: 'e1', name: 'combine harvester', kind: 'equipment' },
        { id: 't1', name: 'sampleTool1', kind: 'tool' },
        { id: 't2', name: 'SBN hammer F13', kind: 'tool' },
        { id: 't3', name: 'Unnamed tool', kind: 'tool' },
      ]);
      expect(data[0]).toMatchObject({
        status: 'Rented',
        rentedOnDate: new Date('2024-03-01'),
        rentalDueDate: new Date('2024-03-15'),
        rentalReturnedDate: null,
      });
    });

    it('keeps only rentals whose period overlaps the date range, including returned ones', async () => {
      mockFindChain(mockToolFind, [
        // returned inside the range: historical rental, kept
        rentalDoc('returned-in-range', 'Drill', {
          purchaseStatus: 'Returned',
          rentedOnDate: new Date('2024-01-10'),
          rentalReturnedDate: new Date('2024-02-05'),
        }),
        // returned before the range started: dropped
        rentalDoc('returned-before', 'Saw', {
          purchaseStatus: 'Returned',
          rentedOnDate: new Date('2023-11-01'),
          rentalReturnedDate: new Date('2023-12-20'),
        }),
        // returned without a return date: due date ends the rental, kept
        rentalDoc('returned-by-due-date', 'Level', {
          purchaseStatus: 'Returned',
          rentedOnDate: new Date('2023-12-20'),
          rentalDueDate: new Date('2024-01-03'),
        }),
        // still rented since before the range: kept
        rentalDoc('active-old', 'Ladder', { rentedOnDate: new Date('2023-06-01') }),
        // rented after the range ended: dropped
        rentalDoc('rented-after', 'Mixer', { rentedOnDate: new Date('2024-04-01') }),
      ]);
      mockFindChain(mockEquipmentFind, []);
      const res = makeRes();

      await controller.getRentalItems(
        {
          query: { projectId: VALID_PROJECT_ID, startDate: '2024-01-01', endDate: '2024-03-31' },
        },
        res,
      );

      expect(res.json.mock.calls[0][0].map((item) => item.id)).toEqual([
        'returned-in-range',
        'active-old',
        'returned-by-due-date',
      ]);
    });

    it('includes items rented on the last day of the range', async () => {
      mockFindChain(mockToolFind, [
        rentalDoc('last-day', 'Drill', { rentedOnDate: new Date('2024-03-31T18:00:00Z') }),
      ]);
      mockFindChain(mockEquipmentFind, []);
      const res = makeRes();

      await controller.getRentalItems(
        { query: { projectId: VALID_PROJECT_ID, startDate: '2024-03-01', endDate: '2024-03-31' } },
        res,
      );

      expect(res.json.mock.calls[0][0].map((item) => item.id)).toEqual(['last-day']);
    });

    it('returns 500 when the lookup fails', async () => {
      mockToolFind.mockImplementation(() => {
        throw new Error('DB down');
      });
      mockFindChain(mockEquipmentFind, []);
      const res = makeRes();

      await controller.getRentalItems({ query: { projectId: VALID_PROJECT_ID } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Server error DB down' });
    });
  });

  describe('getToolsCostBreakdown', () => {
    it('returns 400 when one of the project IDs is invalid', async () => {
      mongoose.Types.ObjectId.isValid.mockReturnValueOnce(true).mockReturnValueOnce(false);

      const req = {
        query: {
          projects: `${VALID_PROJECT_ID},invalid-id`,
        },
      };
      const res = makeRes();

      await controller.getToolsCostBreakdown(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'One or more project IDs are invalid',
      });
      expect(mockRentalAggregate).not.toHaveBeenCalled();
    });

    it('filters by multiple project IDs', async () => {
      const secondProjectId = '507f191e810c19729de860ea';

      mongoose.Types.ObjectId.isValid.mockReturnValue(true);
      mockRentalAggregate.mockResolvedValue([]);

      mockBuildingProjectFind.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([]),
        }),
      });

      const req = {
        query: {
          projects: `${VALID_PROJECT_ID},${secondProjectId}`,
        },
      };
      const res = makeRes();

      await controller.getToolsCostBreakdown(req, res);

      const pipeline = mockRentalAggregate.mock.calls[0][0];

      expect(pipeline[0].$match.projectId).toEqual({
        $in: [
          VALID_PROJECT_ID,
          expect.any(mongoose.Types.ObjectId),
          secondProjectId,
          expect.any(mongoose.Types.ObjectId),
        ],
      });

      expect(mongoose.Types.ObjectId).toHaveBeenCalledWith(VALID_PROJECT_ID);
      expect(mongoose.Types.ObjectId).toHaveBeenCalledWith(secondProjectId);
    });

    it('filters tool costs by start and end date', async () => {
      mockRentalAggregate.mockResolvedValue([]);

      mockBuildingProjectFind.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([]),
        }),
      });

      const req = {
        query: {
          startDate: '2024-02-01',
          endDate: '2024-02-29',
        },
      };
      const res = makeRes();

      await controller.getToolsCostBreakdown(req, res);

      const pipeline = mockRentalAggregate.mock.calls[0][0];
      const match = pipeline[0].$match;

      expect(match.date.$gte).toEqual(new Date('2024-02-01'));

      const expectedEnd = new Date('2024-02-29');
      expectedEnd.setUTCHours(23, 59, 59, 999);

      expect(match.date.$lte).toEqual(expectedEnd);
    });

    it('returns owned and rented tool costs with project names', async () => {
      mockRentalAggregate.mockResolvedValue([
        {
          _id: VALID_PROJECT_ID,
          rentedToolsCost: 300,
          totalToolsCost: 1000,
        },
      ]);

      mongoose.Types.ObjectId.isValid.mockReturnValue(true);

      const projectIdObject = {
        toString: () => VALID_PROJECT_ID,
      };

      mockBuildingProjectFind.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([
            {
              _id: projectIdObject,
              name: 'Project 1',
            },
          ]),
        }),
      });

      const req = { query: {} };
      const res = makeRes();

      await controller.getToolsCostBreakdown(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith([
        {
          projectId: VALID_PROJECT_ID,
          projectName: 'Project 1',
          ownedToolsCost: 700,
          rentedToolsCost: 300,
        },
      ]);
    });

    it('uses Unknown Project when no project name is found', async () => {
      mockRentalAggregate.mockResolvedValue([
        {
          _id: VALID_PROJECT_ID,
          rentedToolsCost: 100,
          totalToolsCost: 400,
        },
      ]);

      mongoose.Types.ObjectId.isValid.mockReturnValue(true);

      mockBuildingProjectFind.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([]),
        }),
      });

      const req = { query: {} };
      const res = makeRes();

      await controller.getToolsCostBreakdown(req, res);

      expect(res.json).toHaveBeenCalledWith([
        {
          projectId: VALID_PROJECT_ID,
          projectName: 'Unknown Project',
          ownedToolsCost: 300,
          rentedToolsCost: 100,
        },
      ]);
    });

    it('never returns a negative owned tools cost', async () => {
      mockRentalAggregate.mockResolvedValue([
        {
          _id: VALID_PROJECT_ID,
          rentedToolsCost: 500,
          totalToolsCost: 300,
        },
      ]);

      mongoose.Types.ObjectId.isValid.mockReturnValue(true);

      mockBuildingProjectFind.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([]),
        }),
      });

      const req = { query: {} };
      const res = makeRes();

      await controller.getToolsCostBreakdown(req, res);

      expect(res.json).toHaveBeenCalledWith([
        {
          projectId: VALID_PROJECT_ID,
          projectName: 'Unknown Project',
          ownedToolsCost: 0,
          rentedToolsCost: 500,
        },
      ]);
    });

    it('returns 500 when tool cost aggregation fails', async () => {
      mockRentalAggregate.mockRejectedValue(new Error('Aggregation failed'));

      const req = { query: {} };
      const res = makeRes();

      await controller.getToolsCostBreakdown(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'Server error Aggregation failed',
      });
    });
  });
});
