const mongoose = require('mongoose');
const TimeLog = require('../../models/bmdashboard/buildingTimeLogger');
const BuildingMaterial = require('../../models/bmdashboard/buildingMaterial');
const {
  calculateDatedMetrics,
  calculateStockHealth,
} = require('./weeklyProjectSummaryKpiCalculations');
const { buildProjectKpiReport } = require('./weeklyProjectSummaryKpiService');

const PROJECT = '507f1f77bcf86cd799439011';
const MEMBER = '507f1f77bcf86cd799439012';
const OTHER_MEMBER = '507f1f77bcf86cd799439013';
const DAY = 86400000;
const type = (id, unit = 'kg') => ({ _id: id, name: id, unit });
const purchase = (date, quantity, unitPrice, status = 'Approved') => ({
  date,
  quantity,
  unitPrice,
  status,
});
const material = (itemType, purchaseRecord = [], updateRecord = []) => ({
  itemType,
  purchaseRecord,
  updateRecord,
});
const interval = (startTime, endTime, member = MEMBER) => ({
  member,
  intervals: [{ startTime, endTime }],
});

beforeAll(() => jest.useFakeTimers().setSystemTime(new Date('2025-05-01T12:00:00Z')));
afterAll(() => jest.useRealTimers());
afterEach(() => jest.restoreAllMocks());

describe('dated KPI calculations', () => {
  test('clips intervals to UTC days and merges overlaps for each member', () => {
    const logs = [
      interval('2025-01-01T23:00:00Z', '2025-01-02T02:00:00Z'),
      interval('2025-01-02T01:00:00Z', '2025-01-02T03:00:00Z'),
      interval('2025-01-02T01:00:00Z', '2025-01-02T02:00:00Z', OTHER_MEMBER),
      interval('2025-01-03T00:00:00Z', '2025-01-03T01:00:00Z'),
    ];
    const { hours } = calculateDatedMetrics(logs, [], '2025-01-02', '2025-01-02');
    expect(hours.value).toBe(4);
    expect(hours.availability).toBe('PERIOD_COMPARABLE');
    expect(hours.trend.series['7'].slice(-1)[0]).toEqual({
      date: '2025-01-02',
      value: 4,
      complete: true,
    });
  });

  test('marks incomplete and undated legacy hours partial without using cumulative totals', () => {
    const logs = [
      interval('2025-01-02T00:00:00Z', '2025-01-02T01:00:00Z'),
      { member: MEMBER, intervals: [], totalElapsedTime: DAY },
      { member: MEMBER, intervals: [{ startTime: '2025-01-02T01:00:00Z' }] },
    ];
    const { hours } = calculateDatedMetrics(logs, [], '2025-01-02', '2025-01-02');
    expect(hours.value).toBe(1);
    expect(hours.availability).toBe('PARTIAL');
    expect(hours.comparisons).toEqual({ wow: null, mom: null });
  });

  test('distinguishes recorded zero duration from unknown days', () => {
    const logs = [interval('2025-01-02T00:00:00Z', '2025-01-02T00:00:00Z')];
    const { hours } = calculateDatedMetrics(logs, [], '2025-01-01', '2025-01-02');
    expect(hours.value).toBe(0);
    expect(hours.availability).toBe('PARTIAL');
    expect(hours.trend.series['7'].slice(-2)).toEqual([
      { date: '2025-01-01', value: null, complete: false },
      { date: '2025-01-02', value: 0, complete: false },
    ]);
  });

  test('does not create a zero bucket for an interval ending at the history boundary', () => {
    const logs = [interval('2024-12-31T23:00:00Z', '2025-01-01T00:00:00Z')];
    const { hours } = calculateDatedMetrics(logs, [], '2025-03-31', '2025-03-31');
    expect(hours.trend.series['90'][0]).toEqual({
      date: '2025-01-01',
      value: null,
      complete: false,
    });
  });

  test('treats missing intervals, invalid members, and open timers as incomplete history', () => {
    const logs = [
      interval('2025-01-02T00:00:00Z', '2025-01-02T01:00:00Z'),
      { member: MEMBER, intervals: [] },
      interval('2025-01-02T01:00:00Z', '2025-01-02T02:00:00Z', 'not-an-id'),
      { member: MEMBER, intervals: [], currentIntervalStarted: '2025-01-02T02:00:00Z' },
    ];
    const { hours } = calculateDatedMetrics(logs, [], '2025-01-02', '2025-01-02');
    expect(hours.value).toBe(1);
    expect(hours.availability).toBe('PARTIAL');
  });

  test('produces 7/30/90 buckets and rolling comparisons only from recorded days', () => {
    const end = Date.parse('2025-03-31T00:00:00Z');
    const logs = Array.from({ length: 60 }, (_, i) => {
      const start = end - i * DAY;
      const duration = i < 7 ? 2 : 1;
      return interval(new Date(start), new Date(start + duration * 3600000));
    });
    const { hours } = calculateDatedMetrics(logs, [], '2025-03-25', '2025-03-31');
    expect([7, 30, 90].map((n) => hours.trend.series[n].length)).toEqual([7, 30, 90]);
    expect(hours.comparisons.wow).toEqual({ current: 14, previous: 7, percentageChange: 100 });
    expect(hours.comparisons.mom).toEqual({
      current: 37,
      previous: 30,
      percentageChange: expect.closeTo((100 * 7) / 30),
    });
    expect(hours.trend.series['90'][0].value).toBeNull();
  });

  test('does not divide by zero for a zero baseline', () => {
    const end = Date.parse('2025-03-31T00:00:00Z');
    const logs = Array.from({ length: 14 }, (_, i) => {
      const start = end - i * DAY;
      return interval(new Date(start), new Date(start + (i < 7 ? 3600000 : 0)));
    });
    const { hours } = calculateDatedMetrics(logs, [], '2025-03-31', '2025-03-31');
    expect(hours.comparisons.wow).toEqual({ current: 7, previous: 0, percentageChange: null });
    expect(hours.comparisons.mom).toBeNull();
  });

  test('suppresses confident comparisons and buckets when the selected period is partial', () => {
    const end = Date.parse('2025-03-31T00:00:00Z');
    const logs = Array.from({ length: 14 }, (_, i) => {
      const start = end - i * DAY;
      return interval(new Date(start), new Date(start + 3600000));
    });
    const { hours } = calculateDatedMetrics(logs, [], '2025-03-17', '2025-03-31');
    expect(hours.availability).toBe('PARTIAL');
    expect(hours.comparisons).toEqual({ wow: null, mom: null });
    expect(hours.trend.series['7'].every((bucket) => !bucket.complete)).toBe(true);
  });

  test('rejects ambiguous local timestamps and invalid calendar dates', () => {
    const logs = [
      interval('2025-01-02T00:00:00Z', '2025-01-02T01:00:00Z'),
      interval('2025-01-02T01:00:00', '2025-01-02T02:00:00'),
      interval('2025-02-30T00:00:00Z', '2025-03-02T01:00:00Z'),
    ];
    const { hours } = calculateDatedMetrics(logs, [], '2025-01-02', '2025-01-02');
    expect(hours.value).toBe(1);
    expect(hours.availability).toBe('PARTIAL');
  });

  test('only includes approved dated purchases with positive finite prices and quantities', () => {
    const materials = [
      material(type('a'), [
        purchase('2025-01-02T00:00:00Z', 2, 5),
        purchase('2025-01-02T23:59:59Z', 3, 10),
        purchase('2025-01-02T12:00:00Z', 5, 0),
        purchase('2025-01-02T12:00:00Z', 5, null),
        purchase('2025-01-02T12:00:00Z', 5, NaN),
        purchase('2025-01-02T12:00:00Z', 5, 10, 'Pending'),
        purchase('2025-01-02T12:00:00Z', 5, 10, 'Rejected'),
        purchase('2025-01-03T00:00:00Z', 9, 10),
      ]),
    ];
    const { materialsCost } = calculateDatedMetrics([], materials, '2025-01-02', '2025-01-02');
    expect(materialsCost.value).toBe(40);
    expect(materialsCost.availability).toBe('PARTIAL');
    expect(materialsCost.comparisons).toEqual({ wow: null, mom: null });
    expect(materialsCost.unit).toBeNull();
    expect(materialsCost.unavailableReason).toMatch(/defaulted prices/);
    expect(materialsCost.trend).toBeNull();
  });

  test('marks undated purchases and invalid-only prices unavailable rather than zero', () => {
    const materials = [material(type('a'), [purchase(null, 2, 5), purchase('2025-01-02', 2, 0)])];
    const { materialsCost, mostBoughtMaterial } = calculateDatedMetrics(
      [],
      materials,
      '2025-01-02',
      '2025-01-02',
    );
    expect(materialsCost.value).toBeNull();
    expect(mostBoughtMaterial.availability).toBe('PARTIAL');
  });

  test('ranks approved purchase record counts rather than incompatible quantities, with stable ties', () => {
    const materials = [
      material(type('b', 'litres'), [purchase('2025-01-02', 1000, 0)]),
      material(type('a', 'kg'), [purchase('2025-01-02', 1, 0)]),
    ];
    const { mostBoughtMaterial } = calculateDatedMetrics([], materials, '2025-01-02', '2025-01-02');
    expect(mostBoughtMaterial.value).toEqual({
      materialId: 'a',
      name: 'a',
      unit: 'kg',
      approvedRequestCount: 1,
    });
    expect(mostBoughtMaterial.availability).toBe('PARTIAL');
  });

  test('computes waste from dated usage and waste only in the same unit', () => {
    const materials = [
      material(type('a'), [], [{ date: '2025-01-02', quantityUsed: 8, quantityWasted: 2 }]),
      material(type('b', 'kg'), [], [{ date: '2025-01-02', quantityUsed: 0, quantityWasted: 0 }]),
    ];
    const { wastePercentage } = calculateDatedMetrics([], materials, '2025-01-02', '2025-01-02');
    expect(wastePercentage.value).toBe(20);
    expect(wastePercentage.trend.series['7'].at(-1).value).toBe(20);
    materials[1].itemType.unit = 'litres';
    expect(
      calculateDatedMetrics([], materials, '2025-01-02', '2025-01-02').wastePercentage.value,
    ).toBeNull();
  });

  test('does not conflate case-sensitive units or combine units across trend windows', () => {
    const materials = [
      material(type('a', 'mg'), [], [{ date: '2025-01-08', quantityUsed: 8, quantityWasted: 2 }]),
      material(type('b', 'Mg'), [], [{ date: '2025-01-01', quantityUsed: 8, quantityWasted: 2 }]),
    ];
    const { wastePercentage } = calculateDatedMetrics([], materials, '2025-01-08', '2025-01-08');
    expect(wastePercentage.value).toBe(20);
    expect(wastePercentage.trend.series['7'].at(-1).value).toBe(20);
    expect(wastePercentage.trend.series['30'].every((bucket) => bucket.value === null)).toBe(true);
    expect(wastePercentage.trend.unavailableReasons['30']).toMatch(/incompatible/);
    materials[1].updateRecord[0].date = '2025-01-08';
    const incompatible = calculateDatedMetrics([], materials, '2025-01-08', '2025-01-08');
    expect(incompatible.wastePercentage.value).toBeNull();
    expect(incompatible.wastePercentage.unavailableReason).toMatch(/incompatible/);
  });

  test('does not reject a period due to incompatible units outside every reporting window', () => {
    const materials = [
      material(type('a', 'kg'), [], [{ date: '2025-03-31', quantityUsed: 8, quantityWasted: 2 }]),
      material(
        type('b', 'litres'),
        [],
        [{ date: '2024-12-01', quantityUsed: 8, quantityWasted: 2 }],
      ),
    ];
    const { wastePercentage } = calculateDatedMetrics([], materials, '2025-03-31', '2025-03-31');
    expect(wastePercentage.value).toBe(20);
    expect(wastePercentage.trend.series['90'].at(-1).value).toBe(20);
  });

  test('does not compare waste periods with different units', () => {
    const end = Date.parse('2025-03-31T00:00:00Z');
    const current = [];
    const previous = [];
    for (let i = 0; i < 14; i += 1) {
      const record = {
        date: new Date(end - i * DAY),
        quantityUsed: 8,
        quantityWasted: 2,
      };
      if (i < 7) current.push(record);
      else previous.push(record);
    }
    const materials = [
      material(type('a', 'kg'), [], current),
      material(type('b', 'litres'), [], previous),
    ];
    const { wastePercentage } = calculateDatedMetrics([], materials, '2025-03-31', '2025-03-31');
    expect(wastePercentage.value).toBe(20);
    expect(wastePercentage.comparisons.wow).toBeNull();
  });

  test('rejects undefined denominators and missing usage fields', () => {
    const materials = [
      material(
        type('a'),
        [],
        [
          { date: '2025-01-02', quantityUsed: 0, quantityWasted: 0 },
          { date: '2025-01-02', quantityUsed: 3 },
        ],
      ),
    ];
    const { wastePercentage } = calculateDatedMetrics([], materials, '2025-01-02', '2025-01-02');
    expect(wastePercentage.value).toBeNull();
    expect(wastePercentage.availability).toBe('UNAVAILABLE');
  });

  test('does not mark the current UTC day complete', () => {
    const logs = [interval('2025-05-01T00:00:00Z', '2025-05-01T01:00:00Z')];
    const { hours } = calculateDatedMetrics(logs, [], '2025-05-01', '2025-05-01');
    expect(hours.value).toBe(1);
    expect(hours.availability).toBe('PARTIAL');
  });

  test('marks waste partial when cumulative values indicate undated legacy records', () => {
    const materials = [
      {
        ...material(type('a'), [], [{ date: '2025-01-02', quantityUsed: 8, quantityWasted: 2 }]),
        stockUsed: 10,
        stockWasted: 2,
      },
    ];
    const { wastePercentage } = calculateDatedMetrics([], materials, '2025-01-02', '2025-01-02');
    expect(wastePercentage.value).toBe(20);
    expect(wastePercentage.availability).toBe('PARTIAL');
    expect(wastePercentage.trend.series['7'].at(-1).complete).toBe(false);
  });

  test('treats overflow and missing approval statuses as incomplete instead of zero', () => {
    const materials = [
      material(type('a'), [
        purchase('2025-01-02', Number.MAX_VALUE, 2),
        purchase('2025-01-02', 2, 5, null),
      ]),
    ];
    const { materialsCost } = calculateDatedMetrics([], materials, '2025-01-02', '2025-01-02');
    expect(materialsCost.value).toBeNull();
    expect(materialsCost.availability).toBe('UNAVAILABLE');
  });
});

describe('stock health', () => {
  test('uses the existing material insight thresholds and flags defaulted zero as unknown', () => {
    const result = calculateStockHealth([
      { stockBought: 100, stockAvailable: 20 },
      { stockBought: 100, stockAvailable: 40 },
      { stockBought: 100, stockAvailable: 41 },
      { stockBought: 100, stockAvailable: 0 },
      { stockBought: 0, stockAvailable: 0 },
    ]);
    expect(result.value).toEqual({ healthy: 1, low: 1, critical: 1, unknown: 2 });
    expect(result.availability).toBe('PARTIAL');
    expect(result.alerts).toEqual({
      availability: 'UNAVAILABLE',
      unavailableReason: expect.stringMatching(/reorder thresholds/),
    });
  });

  test('keeps reorder alerts unavailable when there are no stock records', () => {
    const result = calculateStockHealth([]);
    expect(result.availability).toBe('UNAVAILABLE');
    expect(result.value).toBeNull();
    expect(result.alerts.availability).toBe('UNAVAILABLE');
  });
});

describe('project-scoped internal report', () => {
  test('queries only the supplied project and keeps unsupported metrics unavailable', async () => {
    const logs = jest
      .spyOn(TimeLog, 'find')
      .mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
    const populate = jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
    const materials = jest.spyOn(BuildingMaterial, 'find').mockReturnValue({ populate });
    const report = await buildProjectKpiReport(
      { _id: PROJECT, members: [{}] },
      { startDate: '2025-01-01', endDate: '2025-01-02' },
    );
    expect(logs).toHaveBeenCalledWith({ project: new mongoose.Types.ObjectId(PROJECT) });
    expect(materials).toHaveBeenCalledWith({ project: new mongoose.Types.ObjectId(PROJECT) });
    expect(report.metrics.members.value).toBe(1);
    expect(report.metrics.hours.value).toBeNull();
    expect(report.metrics.equipmentCost.availability).toBe('UNAVAILABLE');
    expect(report.metrics.rentals.availability).toBe('UNAVAILABLE');
  });

  test('isolates calculated records when reporting on two projects', async () => {
    const otherProject = '507f1f77bcf86cd799439014';
    const logsByProject = {
      [PROJECT]: [interval('2025-01-02T00:00:00Z', '2025-01-02T01:00:00Z')],
      [otherProject]: [interval('2025-01-02T00:00:00Z', '2025-01-02T03:00:00Z')],
    };
    jest.spyOn(TimeLog, 'find').mockImplementation(({ project }) => ({
      lean: jest.fn().mockResolvedValue(logsByProject[project.toString()]),
    }));
    jest.spyOn(BuildingMaterial, 'find').mockReturnValue({
      populate: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
    });
    const options = { startDate: '2025-01-02', endDate: '2025-01-02' };
    const first = await buildProjectKpiReport({ _id: PROJECT, members: [] }, options);
    const second = await buildProjectKpiReport({ _id: otherProject, members: [] }, options);
    expect(first.metrics.hours.value).toBe(1);
    expect(second.metrics.hours.value).toBe(3);
  });

  test('rejects invalid scope and dates before querying, and propagates database errors', async () => {
    const logs = jest.spyOn(TimeLog, 'find');
    await expect(buildProjectKpiReport({ _id: 'all' }, {})).rejects.toThrow(TypeError);
    await expect(
      buildProjectKpiReport({ _id: PROJECT }, { startDate: '2025-02-30', endDate: '2025-03-01' }),
    ).rejects.toThrow(TypeError);
    await expect(
      buildProjectKpiReport({ _id: PROJECT }, { startDate: '2025-05-01', endDate: '2025-05-02' }),
    ).rejects.toThrow(TypeError);
    expect(logs).not.toHaveBeenCalled();
    logs.mockReturnValue({ lean: jest.fn().mockRejectedValue(new Error('database failed')) });
    jest.spyOn(BuildingMaterial, 'find').mockReturnValue({
      populate: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
    });
    await expect(
      buildProjectKpiReport({ _id: PROJECT }, { startDate: '2025-01-01', endDate: '2025-01-02' }),
    ).rejects.toThrow('database failed');
  });
});
