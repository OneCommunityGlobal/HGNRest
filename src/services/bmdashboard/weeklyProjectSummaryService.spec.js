const VALID_PROJECT_ID = '507f1f77bcf86cd799439011';
const CURRENT_START = '2026-08-30';
const CURRENT_END = '2026-09-05';
const COMPARISON_START = '2026-08-23';
const COMPARISON_END = '2026-08-29';
const HISTORICAL_START = '2001-01-01';
const HISTORICAL_END = '2001-01-07';
const TODAY = '2026-09-03';
const YESTERDAY = '2026-09-02';
const TOMORROW = '2026-09-04';
const SNAPSHOT_METRICS = [
  'totalProjects',
  'activeProjects',
  'delayedProjects',
  'materialAvailable',
];

jest.mock('../../models/bmdashboard/buildingMaterial', () => ({
  aggregate: jest.fn(),
}));
jest.mock('../../models/bmdashboard/buildingProject', () => ({
  findById: jest.fn(),
}));
jest.mock('../../models/laborCost', () => ({
  aggregate: jest.fn(),
}));
jest.mock('../../models/projectStatus', () => ({
  aggregate: jest.fn(),
}));
jest.mock('../../models/bmdashboard/buildingIssue', () => ({
  countDocuments: jest.fn(),
}));

const BuildingMaterial = require('../../models/bmdashboard/buildingMaterial');
const BuildingProject = require('../../models/bmdashboard/buildingProject');
const LaborCost = require('../../models/laborCost');
const ProjectStatus = require('../../models/projectStatus');
const BuildingIssue = require('../../models/bmdashboard/buildingIssue');
const {
  COMPARISON_TYPES,
  calculatePercentageChange,
  getWeeklyProjectSummaryProjectStatus,
} = require('./weeklyProjectSummaryService');

function mockProject(project = { _id: VALID_PROJECT_ID, name: 'One Community' }) {
  BuildingProject.findById.mockReturnValue({
    select: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue(project),
    }),
  });
}

function mockAggregates({
  statusRows = [
    { _id: 'Active', count: 4 },
    { _id: 'Completed', count: 2 },
    { _id: 'Delayed', count: 1 },
  ],
  completedRows = [{ completedProjects: 2, avgDurationMs: 36 * 60 * 60 * 1000 }],
  usageRows = [{ totalMaterialUsed: 20, materialWasted: 5 }],
  purchaseRows = [{ totalMaterialCost: 100 }],
  availableRows = [{ materialAvailable: 50 }],
  laborRows = [{ totalLaborCost: 75 }],
  openIssues = 3,
} = {}) {
  ProjectStatus.aggregate.mockResolvedValueOnce(statusRows).mockResolvedValueOnce(completedRows);
  BuildingMaterial.aggregate
    .mockResolvedValueOnce(usageRows)
    .mockResolvedValueOnce(purchaseRows)
    .mockResolvedValueOnce(availableRows);
  LaborCost.aggregate.mockResolvedValueOnce(laborRows);
  BuildingIssue.countDocuments.mockResolvedValueOnce(openIssues);
}

describe('weeklyProjectSummaryService', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-09-03T12:00:00.000Z'));
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('returns current-period metrics without placeholder or fallback values', async () => {
    mockAggregates();

    const result = await getWeeklyProjectSummaryProjectStatus({
      startDate: CURRENT_START,
      endDate: CURRENT_END,
    });

    expect(result.projectId).toBe('all');
    expect(result.comparison).toBeNull();
    expect(result.current.metrics.totalProjects).toMatchObject({
      value: 7,
      comparisonType: COMPARISON_TYPES.CURRENT_ONLY,
      percentageChange: null,
    });
    expect(result.current.metrics.completedProjects).toMatchObject({
      value: 2,
      comparisonType: COMPARISON_TYPES.PERIOD_COMPARABLE,
    });
    expect(result.current.metrics.avgProjectDuration).toMatchObject({
      value: 36,
      unit: 'hrs',
    });
    expect(result.current.metrics.totalMaterialCost.value).toBe(100);
    expect(result.current.metrics.totalMaterialUsed.value).toBe(20);
    expect(result.current.metrics.materialWasted.value).toBe(5);
    expect(result.current.metrics.openIssues).toMatchObject({
      value: 3,
      comparisonType: COMPARISON_TYPES.PERIOD_COMPARABLE,
    });
    const openIssuesQuery = BuildingIssue.countDocuments.mock.calls[0][0];
    expect(openIssuesQuery).toEqual({
      issueDate: { $lte: expect.any(Date) },
      $or: [{ status: 'open' }, { closedDate: { $gt: expect.any(Date) } }],
    });
    expect(result.current.metrics.totalLaborCost.value).toBe(75);
    expect(result.current.metrics.totalLaborHoursInvested).toMatchObject({
      value: null,
      comparisonType: COMPARISON_TYPES.UNAVAILABLE,
    });
    expect(JSON.stringify(result)).not.toContain('426');
    expect(JSON.stringify(result)).not.toContain('27.6');
    expect(JSON.stringify(result)).not.toContain('18.4');
  });

  test('counts open issues only for the selected project', async () => {
    mockProject();
    mockAggregates({ openIssues: 2 });

    const result = await getWeeklyProjectSummaryProjectStatus({
      projectId: VALID_PROJECT_ID,
      startDate: CURRENT_START,
      endDate: CURRENT_END,
    });

    expect(result.current.metrics.openIssues.value).toBe(2);
    expect(BuildingIssue.countDocuments).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: VALID_PROJECT_ID }),
    );
  });

  test('returns current and comparison metrics with percentage changes only for period-comparable metrics', async () => {
    mockAggregates();
    mockAggregates({
      statusRows: [{ _id: 'Active', count: 2 }],
      completedRows: [{ completedProjects: 1, avgDurationMs: 18 * 60 * 60 * 1000 }],
      usageRows: [{ totalMaterialUsed: 10, materialWasted: 10 }],
      purchaseRows: [{ totalMaterialCost: 50 }],
      availableRows: [{ materialAvailable: 45 }],
      laborRows: [{ totalLaborCost: 25 }],
      openIssues: 2,
    });

    const result = await getWeeklyProjectSummaryProjectStatus({
      startDate: CURRENT_START,
      endDate: CURRENT_END,
      comparisonStartDate: COMPARISON_START,
      comparisonEndDate: COMPARISON_END,
    });

    expect(result.comparison.startDate).toBe(COMPARISON_START);
    SNAPSHOT_METRICS.forEach((metricName) => {
      expect(result.comparison.metrics[metricName]).toMatchObject({
        value: null,
        comparisonType: COMPARISON_TYPES.UNAVAILABLE,
        percentageChange: null,
      });
    });
    expect(result.current.metrics.completedProjects.percentageChange).toBe(1);
    expect(result.current.metrics.totalMaterialUsed.percentageChange).toBe(1);
    expect(result.current.metrics.totalMaterialCost.percentageChange).toBe(1);
    expect(result.current.metrics.materialWasted.percentageChange).toBe(-0.5);
    expect(result.current.metrics.totalLaborCost.percentageChange).toBe(2);
    expect(result.current.metrics.openIssues.percentageChange).toBe(0.5);
    expect(result.comparison.metrics.openIssues.value).toBe(2);
    expect(result.current.metrics.totalProjects.percentageChange).toBeNull();
    expect(result.current.metrics.activeProjects.percentageChange).toBeNull();
    expect(result.current.metrics.delayedProjects.percentageChange).toBeNull();
    expect(result.current.metrics.materialAvailable.percentageChange).toBeNull();
    expect(result.current.metrics.totalLaborHoursInvested.percentageChange).toBeNull();
  });

  test('preserves legitimate zero values when aggregate rows exist', async () => {
    mockAggregates({
      statusRows: [],
      completedRows: [{ completedProjects: 0, avgDurationMs: 0 }],
      usageRows: [{ totalMaterialUsed: 0, materialWasted: 0 }],
      purchaseRows: [{ totalMaterialCost: 0 }],
      availableRows: [{ materialAvailable: 0 }],
      laborRows: [{ totalLaborCost: 0 }],
      openIssues: 0,
    });

    const result = await getWeeklyProjectSummaryProjectStatus({
      startDate: CURRENT_START,
      endDate: CURRENT_END,
    });

    expect(result.current.metrics.totalProjects).toMatchObject({
      value: 0,
      comparisonType: COMPARISON_TYPES.CURRENT_ONLY,
    });
    expect(result.current.metrics.activeProjects).toMatchObject({
      value: 0,
      comparisonType: COMPARISON_TYPES.CURRENT_ONLY,
    });
    expect(result.current.metrics.delayedProjects).toMatchObject({
      value: 0,
      comparisonType: COMPARISON_TYPES.CURRENT_ONLY,
    });
    expect(result.current.metrics.materialAvailable).toMatchObject({
      value: 0,
      comparisonType: COMPARISON_TYPES.CURRENT_ONLY,
    });
    expect(result.current.metrics.completedProjects).toMatchObject({
      value: 0,
      comparisonType: COMPARISON_TYPES.PERIOD_COMPARABLE,
    });
    expect(result.current.metrics.avgProjectDuration).toMatchObject({
      value: 0,
      unit: 'hrs',
      comparisonType: COMPARISON_TYPES.PERIOD_COMPARABLE,
    });
    expect(result.current.metrics.totalMaterialCost).toMatchObject({
      value: 0,
      unit: 'USD',
      comparisonType: COMPARISON_TYPES.PERIOD_COMPARABLE,
    });
    expect(result.current.metrics.totalMaterialUsed).toMatchObject({
      value: 0,
      comparisonType: COMPARISON_TYPES.PERIOD_COMPARABLE,
    });
    expect(result.current.metrics.materialWasted).toMatchObject({
      value: 0,
      comparisonType: COMPARISON_TYPES.PERIOD_COMPARABLE,
    });
    expect(result.current.metrics.totalLaborCost).toMatchObject({
      value: 0,
      unit: 'USD',
      comparisonType: COMPARISON_TYPES.PERIOD_COMPARABLE,
    });
    expect(result.current.metrics.openIssues).toMatchObject({
      value: 0,
      comparisonType: COMPARISON_TYPES.PERIOD_COMPARABLE,
    });
  });

  test('marks current-only snapshot metrics unavailable for historical periods', async () => {
    mockAggregates();

    const result = await getWeeklyProjectSummaryProjectStatus({
      startDate: HISTORICAL_START,
      endDate: HISTORICAL_END,
    });

    SNAPSHOT_METRICS.forEach((metricName) => {
      expect(result.current.metrics[metricName]).toMatchObject({
        value: null,
        comparisonType: COMPARISON_TYPES.UNAVAILABLE,
        percentageChange: null,
        unavailableReason: 'Historical snapshots are not available for the selected period.',
      });
    });
    expect(result.current.metrics.completedProjects.value).toBe(2);
    expect(result.current.metrics.totalMaterialUsed.value).toBe(20);
    expect(result.current.metrics.openIssues).toMatchObject({
      value: 3,
      comparisonType: COMPARISON_TYPES.PERIOD_COMPARABLE,
    });
  });

  test('classifies snapshot metrics inclusively at today boundary dates', async () => {
    const cases = [
      { startDate: TODAY, endDate: TOMORROW, comparisonType: COMPARISON_TYPES.CURRENT_ONLY },
      { startDate: YESTERDAY, endDate: TODAY, comparisonType: COMPARISON_TYPES.CURRENT_ONLY },
      { startDate: YESTERDAY, endDate: YESTERDAY, comparisonType: COMPARISON_TYPES.UNAVAILABLE },
      { startDate: TOMORROW, endDate: TOMORROW, comparisonType: COMPARISON_TYPES.UNAVAILABLE },
    ];

    await cases.reduce(async (previousCase, testCase) => {
      await previousCase;
      mockAggregates();
      const result = await getWeeklyProjectSummaryProjectStatus({
        startDate: testCase.startDate,
        endDate: testCase.endDate,
      });

      SNAPSHOT_METRICS.forEach((metricName) => {
        expect(result.current.metrics[metricName].comparisonType).toBe(testCase.comparisonType);
      });
    }, Promise.resolve());
  });

  test('handles current and comparison snapshot availability independently', async () => {
    mockAggregates();
    mockAggregates({
      statusRows: [{ _id: 'Active', count: 2 }],
      availableRows: [{ materialAvailable: 45 }],
    });

    const currentWithHistoricalComparison = await getWeeklyProjectSummaryProjectStatus({
      startDate: CURRENT_START,
      endDate: CURRENT_END,
      comparisonStartDate: HISTORICAL_START,
      comparisonEndDate: HISTORICAL_END,
    });

    expect(currentWithHistoricalComparison.current.metrics.totalProjects).toMatchObject({
      value: 7,
      comparisonType: COMPARISON_TYPES.CURRENT_ONLY,
    });
    expect(currentWithHistoricalComparison.comparison.metrics.totalProjects).toMatchObject({
      value: null,
      comparisonType: COMPARISON_TYPES.UNAVAILABLE,
    });

    jest.clearAllMocks();
    mockAggregates();
    mockAggregates({
      statusRows: [{ _id: 'Active', count: 2 }],
      availableRows: [{ materialAvailable: 45 }],
    });

    const historicalWithCurrentComparison = await getWeeklyProjectSummaryProjectStatus({
      startDate: HISTORICAL_START,
      endDate: HISTORICAL_END,
      comparisonStartDate: CURRENT_START,
      comparisonEndDate: CURRENT_END,
    });

    expect(historicalWithCurrentComparison.current.metrics.totalProjects).toMatchObject({
      value: null,
      comparisonType: COMPARISON_TYPES.UNAVAILABLE,
    });
    expect(historicalWithCurrentComparison.comparison.metrics.totalProjects).toMatchObject({
      value: 2,
      comparisonType: COMPARISON_TYPES.CURRENT_ONLY,
    });
  });

  test('rounds monetary metrics to two decimal places', async () => {
    mockAggregates({
      purchaseRows: [{ totalMaterialCost: 10.005000000000003 }],
      laborRows: [{ totalLaborCost: 20.335000000000004 }],
    });

    const result = await getWeeklyProjectSummaryProjectStatus({
      startDate: CURRENT_START,
      endDate: CURRENT_END,
    });

    expect(result.current.metrics.totalMaterialCost).toMatchObject({
      value: 10.01,
      unit: 'USD',
    });
    expect(result.current.metrics.totalLaborCost).toMatchObject({
      value: 20.34,
      unit: 'USD',
    });
  });

  test('marks period-comparable metrics unavailable when current-period source rows are missing', async () => {
    mockAggregates({
      completedRows: [],
      usageRows: [],
      purchaseRows: [],
      laborRows: [],
    });

    const result = await getWeeklyProjectSummaryProjectStatus({
      startDate: CURRENT_START,
      endDate: CURRENT_END,
    });

    [
      'completedProjects',
      'avgProjectDuration',
      'totalMaterialCost',
      'totalMaterialUsed',
      'materialWasted',
      'totalLaborCost',
    ].forEach((metricName) => {
      expect(result.current.metrics[metricName]).toMatchObject({
        value: null,
        comparisonType: COMPARISON_TYPES.UNAVAILABLE,
        percentageChange: null,
        unavailableReason: 'No data exists for the selected period.',
      });
    });

    expect(result.current.metrics.totalProjects.comparisonType).toBe(COMPARISON_TYPES.CURRENT_ONLY);
    expect(result.current.metrics.activeProjects.comparisonType).toBe(
      COMPARISON_TYPES.CURRENT_ONLY,
    );
    expect(result.current.metrics.delayedProjects.comparisonType).toBe(
      COMPARISON_TYPES.CURRENT_ONLY,
    );
    expect(result.current.metrics.materialAvailable.comparisonType).toBe(
      COMPARISON_TYPES.CURRENT_ONLY,
    );
    expect(result.current.metrics.totalLaborHoursInvested).toMatchObject({
      value: null,
      comparisonType: COMPARISON_TYPES.UNAVAILABLE,
    });
  });

  test('reports no comparison data when comparison-period source rows are missing', async () => {
    mockAggregates();
    mockAggregates({
      completedRows: [],
      usageRows: [],
      purchaseRows: [],
      laborRows: [],
    });

    const result = await getWeeklyProjectSummaryProjectStatus({
      startDate: CURRENT_START,
      endDate: CURRENT_END,
      comparisonStartDate: COMPARISON_START,
      comparisonEndDate: COMPARISON_END,
    });

    [
      'completedProjects',
      'avgProjectDuration',
      'totalMaterialCost',
      'totalMaterialUsed',
      'materialWasted',
      'totalLaborCost',
    ].forEach((metricName) => {
      expect(result.current.metrics[metricName]).toMatchObject({
        comparisonValue: null,
        percentageChange: 'No Comparison Data',
      });
      expect(result.comparison.metrics[metricName]).toMatchObject({
        value: null,
        comparisonType: COMPARISON_TYPES.UNAVAILABLE,
      });
    });
  });

  test('handles zero comparison values without changing normal comparison behavior', async () => {
    mockAggregates({
      completedRows: [{ completedProjects: 0, avgDurationMs: 0 }],
      usageRows: [{ totalMaterialUsed: 0, materialWasted: 0 }],
      purchaseRows: [{ totalMaterialCost: 0 }],
      laborRows: [{ totalLaborCost: 0 }],
    });
    mockAggregates({
      completedRows: [{ completedProjects: 0, avgDurationMs: 0 }],
      usageRows: [{ totalMaterialUsed: 0, materialWasted: 0 }],
      purchaseRows: [{ totalMaterialCost: 0 }],
      laborRows: [{ totalLaborCost: 0 }],
    });

    const zeroResult = await getWeeklyProjectSummaryProjectStatus({
      startDate: CURRENT_START,
      endDate: CURRENT_END,
      comparisonStartDate: COMPARISON_START,
      comparisonEndDate: COMPARISON_END,
    });

    expect(zeroResult.current.metrics.completedProjects.percentageChange).toBe(0);
    expect(zeroResult.current.metrics.totalMaterialUsed.percentageChange).toBe(0);
    expect(zeroResult.current.metrics.totalMaterialCost.percentageChange).toBe(0);
    expect(zeroResult.current.metrics.materialWasted.percentageChange).toBe(0);
    expect(zeroResult.current.metrics.totalLaborCost.percentageChange).toBe(0);

    jest.clearAllMocks();
    mockAggregates();
    mockAggregates({
      completedRows: [{ completedProjects: 0, avgDurationMs: 0 }],
      usageRows: [{ totalMaterialUsed: 0, materialWasted: 0 }],
      purchaseRows: [{ totalMaterialCost: 0 }],
      laborRows: [{ totalLaborCost: 0 }],
    });

    const noComparisonDataResult = await getWeeklyProjectSummaryProjectStatus({
      startDate: CURRENT_START,
      endDate: CURRENT_END,
      comparisonStartDate: COMPARISON_START,
      comparisonEndDate: COMPARISON_END,
    });

    expect(noComparisonDataResult.current.metrics.completedProjects.percentageChange).toBe(
      'No Comparison Data',
    );
    expect(noComparisonDataResult.current.metrics.totalMaterialUsed.percentageChange).toBe(
      'No Comparison Data',
    );
    expect(noComparisonDataResult.current.metrics.totalMaterialCost.percentageChange).toBe(
      'No Comparison Data',
    );
    expect(noComparisonDataResult.current.metrics.materialWasted.percentageChange).toBe(
      'No Comparison Data',
    );
    expect(noComparisonDataResult.current.metrics.totalLaborCost.percentageChange).toBe(
      'No Comparison Data',
    );
  });

  test('filters selected projects through BuildingProject id, material project id, and name-based weak mappings', async () => {
    mockProject();
    mockAggregates();

    await getWeeklyProjectSummaryProjectStatus({
      projectId: VALID_PROJECT_ID,
      startDate: CURRENT_START,
      endDate: CURRENT_END,
    });

    expect(BuildingProject.findById).toHaveBeenCalledWith(VALID_PROJECT_ID);
    expect(ProjectStatus.aggregate.mock.calls[0][0][0]).toEqual({
      $match: { name: 'One Community' },
    });
    expect(ProjectStatus.aggregate.mock.calls[1][0][0].$match.name).toBe('One Community');
    expect(BuildingMaterial.aggregate.mock.calls[0][0][0]).toEqual({
      $match: { project: VALID_PROJECT_ID },
    });
    expect(LaborCost.aggregate.mock.calls[0][0][0].$match.project_name).toBe('One Community');
  });

  test('all-project filtering does not restrict models by project', async () => {
    mockAggregates();

    await getWeeklyProjectSummaryProjectStatus({
      projectId: 'all',
      startDate: CURRENT_START,
      endDate: CURRENT_END,
    });

    expect(BuildingProject.findById).not.toHaveBeenCalled();
    expect(ProjectStatus.aggregate.mock.calls[0][0][0]).toEqual({
      $group: { _id: '$status', count: { $sum: 1 } },
    });
    expect(BuildingMaterial.aggregate.mock.calls[0][0][0]).toEqual({ $match: {} });
    expect(LaborCost.aggregate.mock.calls[0][0][0]).toEqual({
      $match: { date: expect.objectContaining({ $gte: expect.any(Date), $lte: expect.any(Date) }) },
    });
  });

  test('material aggregation includes approved and received purchases within date ranges', async () => {
    mockAggregates();

    await getWeeklyProjectSummaryProjectStatus({
      startDate: CURRENT_START,
      endDate: CURRENT_END,
    });

    const usagePipeline = BuildingMaterial.aggregate.mock.calls[0][0];
    const purchasePipeline = BuildingMaterial.aggregate.mock.calls[1][0];

    expect(usagePipeline).toEqual(
      expect.arrayContaining([
        { $unwind: '$updateRecord' },
        {
          $group: expect.objectContaining({
            totalMaterialUsed: { $sum: '$updateRecord.quantityUsed' },
            materialWasted: { $sum: '$updateRecord.quantityWasted' },
          }),
        },
      ]),
    );
    expect(purchasePipeline).toEqual(
      expect.arrayContaining([
        { $unwind: '$purchaseRecord' },
        {
          $match: expect.objectContaining({
            'purchaseRecord.status': { $in: ['Approved', 'Received'] },
            'purchaseRecord.date': expect.objectContaining({
              $gte: expect.any(Date),
              $lte: expect.any(Date),
            }),
          }),
        },
      ]),
    );
  });

  test('throws a 404 error when selected project does not exist', async () => {
    mockProject(null);

    await expect(
      getWeeklyProjectSummaryProjectStatus({
        projectId: VALID_PROJECT_ID,
        startDate: CURRENT_START,
        endDate: CURRENT_END,
      }),
    ).rejects.toMatchObject({ status: 404, message: 'Building project not found' });
  });

  test('calculates numeric percentage changes', () => {
    expect(calculatePercentageChange(0, 0)).toBe(0);
    expect(calculatePercentageChange(10, 0)).toBe(0);
    expect(calculatePercentageChange(15, 10)).toBe(0.5);
  });
});
