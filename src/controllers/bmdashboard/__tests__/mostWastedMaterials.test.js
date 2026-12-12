jest.mock('../../../startup/logger', () => ({ logException: jest.fn() }));
jest.mock('../../../utilities/cache', () => ({}));
jest.mock('../../../utilities/nodeCache', () => () => ({}));

const mongoose = require('mongoose');
const createController = require('../bmMaterialsController');

const projectId = '507f1f77bcf86cd799439011';
const typeId = '507f1f77bcf86cd799439012';
const otherTypeId = '507f1f77bcf86cd799439013';
const record = (quantityUsed, quantityWasted, date = '2026-12-01T12:00:00.000Z') => ({
  quantityUsed,
  quantityWasted,
  date: new Date(date),
});
const material = (history, id = typeId) => ({
  itemType: { _id: new mongoose.Types.ObjectId(id), name: 'Concrete' },
  updateRecord: history,
  stockBought: 99999,
  stockUsed: 99999,
  stockWasted: 99999,
  purchaseRecord: [{ quantity: 99999 }],
});

describe('GET most wasted materials', () => {
  let model;
  let res;
  let handler;
  beforeEach(() => {
    model = {
      find: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      populate: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue([]),
    };
    res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    handler = createController(model).bmGetMostWastedMaterials;
  });

  it('weights history across inventory documents by type ID and rounds only the result', async () => {
    model.lean.mockResolvedValue([
      material([record(1, 1)]),
      material([record(5, 2)]),
      material([record(0.004, 0.002)], otherTypeId),
    ]);
    await handler({ query: {} }, res);
    expect(model.find).toHaveBeenCalledWith({});
    expect(model.populate).toHaveBeenCalledWith('itemType', '_id name');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith([
      {
        materialId: typeId,
        materialName: 'Concrete',
        totalUsed: 6,
        totalWasted: 3,
        wastagePercentage: 33.33,
      },
      {
        materialId: otherTypeId,
        materialName: 'Concrete',
        totalUsed: 0.004,
        totalWasted: 0.002,
        wastagePercentage: 33.33,
      },
    ]);
  });

  it('combines exact project selection with inclusive UTC day boundaries', async () => {
    model.lean.mockResolvedValue([
      material([
        record(10, 10, '2026-11-30T23:59:59.999Z'),
        record(2, 1, '2026-12-01T00:00:00.000Z'),
        record(4, 1, '2026-12-01T23:59:59.999Z'),
        record(10, 10, '2026-12-02T00:00:00.000Z'),
      ]),
    ]);
    await handler({ query: { projectId, startDate: '2026-12-01', endDate: '2026-12-01' } }, res);
    expect(model.find).toHaveBeenCalledWith({ project: new mongoose.Types.ObjectId(projectId) });
    expect(res.json.mock.calls[0][0][0]).toMatchObject({
      totalUsed: 6,
      totalWasted: 2,
      wastagePercentage: 25,
    });
  });

  it.each([
    [{ startDate: '2026-12-02' }, 3],
    [{ endDate: '2026-12-01' }, 1],
  ])('supports one-sided date filters %j', async (query, expectedUsed) => {
    model.lean.mockResolvedValue([
      material([record(1, 0), record(3, 0, '2026-12-02T00:00:00.000Z')]),
    ]);
    await handler({ query }, res);
    expect(res.json.mock.calls[0][0][0].totalUsed).toBe(expectedUsed);
  });

  it('excludes zero consumption but retains usage with zero wastage and waste-only consumption', async () => {
    model.lean.mockResolvedValue([
      material([record(0, 0)]),
      material([record(4, 0)], otherTypeId),
      material([record(0, 2)], projectId),
    ]);
    await handler({ query: {} }, res);
    expect(res.json.mock.calls[0][0].map((row) => row.wastagePercentage)).toEqual([100, 0]);
  });

  describe.each(['quantityUsed', 'quantityWasted'])('invalid %s history', (field) => {
    it.each([
      ['missing', undefined],
      ['null', null],
      ['negative', -0.001],
      ['numeric string', '2'],
      ['text', 'invalid'],
      ['boolean', false],
      ['object', {}],
      ['array', []],
      ['NaN', NaN],
      ['positive infinity', Infinity],
      ['negative infinity', -Infinity],
    ])('skips %s without affecting valid decimal or zero quantities', async (label, value) => {
      const malformed = record(100, 100);
      if (value === undefined) delete malformed[field];
      else malformed[field] = value;
      model.lean.mockResolvedValue([
        material([record(0.004, 0), malformed, record(0, 0.002), record(0, 0)]),
        material([malformed], otherTypeId),
      ]);
      await handler({ query: {} }, res);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith([
        {
          materialId: typeId,
          materialName: 'Concrete',
          totalUsed: 0.004,
          totalWasted: 0.002,
          wastagePercentage: 33.33,
        },
      ]);
    });
  });

  it.each([
    { projectId: 'partial' },
    { projectId: 'abcdefghijkl' },
    { projectId: '' },
    { projectId: [projectId] },
    { projectId: { $ne: '' } },
    { startDate: '' },
    { startDate: 'invalid' },
    { startDate: '2026-02-30' },
    { endDate: '2025-02-29' },
    { endDate: ['2026-12-01'] },
    { startDate: '2026-12-02', endDate: '2026-12-01' },
  ])('rejects invalid input %j before querying', async (query) => {
    await handler({ query }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: expect.any(String) });
    expect(model.find).not.toHaveBeenCalled();
  });

  it('accepts a leap day and returns an empty array for no matching history', async () => {
    model.lean.mockResolvedValue([material([record(1, 1)])]);
    await handler({ query: { startDate: '2024-02-29', endDate: '2024-02-29' } }, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith([]);
  });

  it('includes the entire current UTC day without a now-minus-five-minutes cutoff', async () => {
    const today = new Date().toISOString().split('T')[0];
    model.lean.mockResolvedValue([material([record(1, 1, `${today}T23:59:59.999Z`)])]);
    await handler({ query: { startDate: today, endDate: today } }, res);
    expect(res.json.mock.calls[0][0][0].wastagePercentage).toBe(50);
  });

  it('returns empty results for a well-formed nonexistent project', async () => {
    await handler({ query: { projectId } }, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith([]);
  });

  it('skips missing type references and undated history', async () => {
    model.lean.mockResolvedValue([
      { itemType: null, updateRecord: [record(1, 2)] },
      material([{ quantityUsed: 1, quantityWasted: 2, date: null }]),
    ]);
    await handler({ query: {} }, res);
    expect(res.json).toHaveBeenCalledWith([]);
  });

  it('returns a generic 500 on database failure', async () => {
    model.lean.mockRejectedValue(new Error('private database details'));
    await handler({ query: {} }, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'Internal Server Error' });
  });
});
