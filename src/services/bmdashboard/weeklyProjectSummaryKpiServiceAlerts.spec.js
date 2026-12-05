const TimeLog = require('../../models/bmdashboard/buildingTimeLogger');
const BuildingMaterial = require('../../models/bmdashboard/buildingMaterial');
const { buildProjectKpiReport } = require('./weeklyProjectSummaryKpiService');

const PROJECT = '507f1f77bcf86cd799439011';
const OTHER = '507f1f77bcf86cd799439012';
const MATERIAL = '507f1f77bcf86cd799439013';
const period = { startDate: '2024-01-31', endDate: '2024-01-31' };
const asOf = '2024-05-01T12:00:00Z';
const quantity = {
  projectId: PROJECT,
  materialId: MATERIAL,
  unit: 'kg',
  value: 10,
  verified: true,
  availability: 'AVAILABLE',
};
const rental = {
  projectId: PROJECT,
  availability: 'AVAILABLE',
  statusVerified: true,
  status: 'ACTIVE',
  dueDateVerified: true,
  dueAt: '2024-05-04T12:00:00Z',
};
const material = (unit = 'kg') => ({
  itemType: { _id: MATERIAL, name: 'Material', unit },
  purchaseRecord: [],
  updateRecord: [{ date: '2024-01-31', quantityUsed: 8, quantityWasted: 2 }],
});

function context(values = {}) {
  return { projectId: PROJECT, ...values };
}

function resolve(values) {
  return jest.fn().mockResolvedValue(values);
}

function report(values, dates = period, projectId = PROJECT) {
  return buildProjectKpiReport({ _id: projectId, members: [] }, dates, resolve(values));
}

function expectUnavailable(alert) {
  expect(alert).toEqual({
    availability: 'UNAVAILABLE',
    severity: null,
    explanation: null,
    unavailableReason: expect.any(String),
  });
}

describe('KPI report smart alerts', () => {
  let findLogs;
  let findMaterials;

  beforeEach(() => {
    findLogs = jest.spyOn(TimeLog, 'find').mockReturnValue({
      lean: jest.fn().mockResolvedValue([
        {
          member: OTHER,
          intervals: [{ startTime: '2024-01-31T10:00:00Z', endTime: '2024-01-31T11:00:00Z' }],
        },
      ]),
    });
    findMaterials = jest.spyOn(BuildingMaterial, 'find').mockReturnValue({
      populate: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([material()]) }),
    });
  });

  afterEach(() => jest.restoreAllMocks());

  test.each([
    [10, 'warning'],
    [20, 'normal'],
    [25, 'normal'],
  ])('evaluates complete waste against trusted target %s', async (targetPercentage, severity) => {
    const result = await report(context({ waste: { targetPercentage } }));
    expect(result.metrics.wastePercentage).toMatchObject({
      value: 20,
      unit: '%',
      availability: 'PERIOD_COMPARABLE',
      alerts: {
        availability: 'AVAILABLE',
        severity,
        explanation: expect.stringContaining(`${targetPercentage}%`),
        unavailableReason: null,
      },
    });
  });

  test('preserves all metric values, units, historical data and other alerts', async () => {
    const baseline = await buildProjectKpiReport({ _id: PROJECT, members: [] }, period);
    const withAlerts = await report(context({ waste: { targetPercentage: 10 } }));
    expect(Object.keys(withAlerts.metrics)).toEqual(Object.keys(baseline.metrics));
    Object.keys(baseline.metrics).forEach((key) => {
      const { alerts: before, ...beforeMetric } = baseline.metrics[key];
      const { alerts: after, ...afterMetric } = withAlerts.metrics[key];
      expect(afterMetric).toEqual(beforeMetric);
      if (key !== 'wastePercentage') expect(after).toEqual(before);
    });
    expect(withAlerts.metrics.wastePercentage.trend).toEqual(
      baseline.metrics.wastePercentage.trend,
    );
    expect(withAlerts.metrics.wastePercentage.comparisons).toEqual(
      baseline.metrics.wastePercentage.comparisons,
    );
  });

  test('defaults to unavailable alerts without a resolver or approved target', async () => {
    const baseline = await buildProjectKpiReport({ _id: PROJECT, members: [] }, period);
    expectUnavailable(baseline.metrics.wastePercentage.alerts);
    expectUnavailable(baseline.metrics.rentals.alerts);
    expectUnavailable(baseline.metrics.stockHealth.alerts);
    expectUnavailable((await report(context())).metrics.wastePercentage.alerts);
    expectUnavailable(
      (await report(context({ waste: { targetPercentage: -1 } }))).metrics.wastePercentage.alerts,
    );
  });

  test('suppresses waste alerts for partial and incompatible data', async () => {
    const provider = context({ waste: { targetPercentage: 10 } });
    const partial = await report(provider, { ...period, startDate: '2024-01-30' });
    expect(partial.metrics.wastePercentage.availability).toBe('PARTIAL');
    expectUnavailable(partial.metrics.wastePercentage.alerts);
    findMaterials.mockReturnValue({
      populate: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([material('kg'), material('litres')]),
      }),
    });
    const incompatible = await report(provider);
    expect(incompatible.metrics.wastePercentage.availability).toBe('UNAVAILABLE');
    expectUnavailable(incompatible.metrics.wastePercentage.alerts);
  });

  test.each([
    ['2024-05-01T11:59:59Z', 'critical'],
    ['2024-05-04T12:00:00Z', 'warning'],
    ['2024-05-04T12:00:01Z', 'normal'],
  ])('evaluates a complete verified rental scope with due date %s', async (dueAt, severity) => {
    const result = await report(
      context({
        rentals: {
          complete: true,
          warningHours: 72,
          asOf,
          records: [{ ...rental, dueAt }],
        },
      }),
    );
    expect(result.metrics.rentals).toMatchObject({
      value: null,
      availability: 'UNAVAILABLE',
      alerts: {
        availability: 'AVAILABLE',
        severity,
        explanation: expect.stringContaining('2024-05-01T12:00:00.000Z'),
      },
    });
  });

  test('does not treat a verified returned rental as overdue', async () => {
    const result = await report(
      context({
        rentals: {
          complete: true,
          warningHours: 72,
          asOf,
          records: [{ ...rental, status: 'RETURNED', dueAt: '2024-04-01T00:00:00Z' }],
        },
      }),
    );
    expect(result.metrics.rentals.alerts).toMatchObject({
      availability: 'AVAILABLE',
      severity: 'normal',
      explanation: expect.stringContaining('returned'),
    });
  });

  test('summarizes the highest severity across complete verified record sets', async () => {
    const result = await report(
      context({
        rentals: {
          complete: true,
          warningHours: 72,
          asOf,
          records: [rental, { ...rental, dueAt: '2024-05-01T11:59:59Z' }],
        },
        stock: {
          complete: true,
          records: [
            { stock: { ...quantity, value: 11 }, reorder: quantity },
            { stock: { ...quantity, value: 5 }, reorder: quantity },
          ],
        },
      }),
    );
    expect(result.metrics.rentals.alerts.severity).toBe('critical');
    expect(result.metrics.stockHealth.alerts.severity).toBe('warning');
  });

  test.each([
    { ...rental, status: 'Rented' },
    { ...rental, statusVerified: false },
    { ...rental, dueAt: null },
    { ...rental, dueDateVerified: false },
    { ...rental, projectId: OTHER },
  ])('rejects unknown, incomplete or cross-project rental records: %p', async (record) => {
    const result = await report(
      context({ rentals: { complete: true, warningHours: 72, asOf, records: [record] } }),
    );
    expectUnavailable(result.metrics.rentals.alerts);
  });

  test('does not mark an incomplete project scope healthy and retains known critical evidence', async () => {
    const result = await report(
      context({
        rentals: {
          complete: true,
          warningHours: 72,
          asOf,
          records: [
            rental,
            { ...rental, statusVerified: false },
            { ...rental, dueAt: '2024-05-01T11:59:59Z' },
          ],
        },
      }),
    );
    expectUnavailable(result.metrics.rentals.alerts);
    expect(result.metrics.rentals.alerts.unavailableReason).toMatch(/overdue/);
    const incomplete = await report(
      context({ rentals: { complete: false, warningHours: 72, asOf, records: [rental] } }),
    );
    expectUnavailable(incomplete.metrics.rentals.alerts);
  });

  test.each([
    [5, 'warning'],
    [10, 'warning'],
    [11, 'normal'],
  ])('evaluates verified stock %s against the project reorder level', async (value, severity) => {
    const result = await report(
      context({
        stock: {
          complete: true,
          records: [{ stock: { ...quantity, value }, reorder: quantity }],
        },
      }),
    );
    expect(result.metrics.stockHealth.alerts).toMatchObject({
      availability: 'AVAILABLE',
      severity,
      explanation: expect.any(String),
      unavailableReason: null,
    });
  });

  test.each([
    undefined,
    { complete: true, records: [] },
    { complete: false, records: [{ stock: quantity, reorder: quantity }] },
    { complete: true, records: [{ stock: quantity }] },
    { complete: true, records: [{ stock: quantity, reorder: { ...quantity, unit: 'litres' } }] },
    { complete: true, records: [{ stock: quantity, reorder: { ...quantity, projectId: OTHER } }] },
  ])(
    'leaves unavailable stock alerts without a complete verified matching scope: %p',
    async (stock) => {
      expectUnavailable((await report(context({ stock }))).metrics.stockHealth.alerts);
    },
  );

  test('isolates project configuration and never accepts raw client-shaped alert inputs', async () => {
    const config = context({ waste: { targetPercentage: 10 } });
    const provider = resolve(config);
    const first = await buildProjectKpiReport({ _id: PROJECT, members: [] }, period, provider);
    const second = await buildProjectKpiReport({ _id: OTHER, members: [] }, period, provider);
    expect(provider.mock.calls).toEqual([[PROJECT], [OTHER]]);
    expect(first.metrics.wastePercentage.alerts.severity).toBe('warning');
    expectUnavailable(second.metrics.wastePercentage.alerts);
    expectUnavailable(second.metrics.rentals.alerts);
    expectUnavailable(second.metrics.stockHealth.alerts);
    findLogs.mockClear();
    findMaterials.mockClear();
    await expect(
      buildProjectKpiReport({ _id: PROJECT, members: [] }, period, config),
    ).rejects.toThrow('trusted internal resolver');
    expect(findLogs).not.toHaveBeenCalled();
    expect(findMaterials).not.toHaveBeenCalled();
  });

  test('surfaces resolver errors before querying records', async () => {
    await expect(
      buildProjectKpiReport({ _id: PROJECT, members: [] }, period, async () => {
        throw new Error('Policy source unavailable');
      }),
    ).rejects.toThrow('Policy source unavailable');
    expect(findLogs).not.toHaveBeenCalled();
    expect(findMaterials).not.toHaveBeenCalled();
  });
});
