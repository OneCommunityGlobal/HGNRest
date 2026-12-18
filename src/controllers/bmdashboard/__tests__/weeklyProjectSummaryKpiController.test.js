jest.mock('../../../services/bmdashboard/weeklyProjectSummaryKpiService', () => ({
  buildProjectKpiReport: jest.fn(),
}));
jest.mock('../../../startup/logger', () => ({
  logException: jest.fn().mockReturnValue('tracking-id'),
}));

const logger = require('../../../startup/logger');
const {
  buildProjectKpiReport,
} = require('../../../services/bmdashboard/weeklyProjectSummaryKpiService');
const { createKpiHandler, getProjectKpis } = require('../weeklyProjectSummaryKpiController');

const PROJECT = '507f1f77bcf86cd799439011';
const OTHER_PROJECT = '507f1f77bcf86cd799439012';
const USER = '507f1f77bcf86cd799439013';
const query = {
  projectId: PROJECT,
  startDate: '2024-01-01',
  endDate: '2024-01-31',
  trendDays: '7',
};
const user = { requestorId: USER, role: 'irrelevant' };

function response() {
  return { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
}

function report(projectId) {
  return {
    projectId,
    metrics: {
      hours: {
        value: 4,
        unit: 'hours',
        availability: 'PARTIAL',
        unavailableReason: 'Missing history',
        trend: {
          timezone: 'UTC',
          series: { 7: [{ date: '2024-01-31', value: 4, complete: false }], 30: [], 90: [] },
          unavailableReasons: { 30: 'incompatible units' },
        },
        comparisons: { wow: null, mom: null },
        alerts: null,
      },
      materialsCost: {
        value: 12,
        unit: null,
        availability: 'PARTIAL',
        unavailableReason: 'Currency is unverified',
        trend: null,
        comparisons: { wow: null, mom: null },
        alerts: null,
      },
      equipmentCost: {
        value: null,
        unit: 'USD',
        availability: 'UNAVAILABLE',
        unavailableReason: 'Equipment prices are unavailable',
        trend: null,
        comparisons: { wow: null, mom: null },
        alerts: null,
      },
      stockHealth: {
        value: null,
        unit: null,
        availability: 'UNAVAILABLE',
        unavailableReason: 'Stock data is missing',
        trend: null,
        comparisons: { wow: null, mom: null },
        alerts: { availability: 'UNAVAILABLE', unavailableReason: 'No reorder thresholds' },
      },
    },
  };
}

describe('isolated weekly project KPI controller', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('the default handler fails closed without an authorization policy', async () => {
    const res = response();
    await getProjectKpis({ user, query }, res);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith({
      error: 'Service Unavailable',
      message: 'Project-level KPI authorization is not configured.',
    });
    expect(buildProjectKpiReport).not.toHaveBeenCalled();
  });

  test.each([undefined, null, {}, { requestorId: { $ne: null } }, { requestorId: 'invalid' }])(
    'rejects unauthenticated or malformed identities before invoking a resolver: %p',
    async (requestor) => {
      const authorizeAndLoadProjects = jest.fn();
      const res = response();
      await createKpiHandler({ authorizeAndLoadProjects })({ user: requestor, query }, res);
      expect(res.status).toHaveBeenCalledWith(401);
      expect(authorizeAndLoadProjects).not.toHaveBeenCalled();
      expect(buildProjectKpiReport).not.toHaveBeenCalled();
    },
  );

  test.each([
    [{ startDate: '2024-02-30' }, 'startDate'],
    [{ endDate: '2023-12-31' }, 'startDate'],
    [{ endDate: '2999-01-01' }, 'endDate'],
    [{ projectId: 'not-an-id' }, 'projectId'],
    [{ projectId: { $ne: null } }, 'projectId'],
    [{ projectId: [PROJECT, OTHER_PROJECT] }, 'projectId'],
    [{ trendDays: { $in: ['7'] } }, 'trendDays'],
    [{ startDate: ['2024-01-01'] }, 'startDate'],
  ])('rejects invalid or injected query %# before authorization', async (changes, label) => {
    const authorizeAndLoadProjects = jest.fn();
    const res = response();
    await createKpiHandler({ authorizeAndLoadProjects })(
      { user, query: { ...query, ...changes } },
      res,
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].message).toContain(label);
    expect(authorizeAndLoadProjects).not.toHaveBeenCalled();
    expect(buildProjectKpiReport).not.toHaveBeenCalled();
  });

  test.each(['7', '30', '90'])(
    'returns only the requested %s-day trend for a mock-authorized project',
    async (trendDays) => {
      const project = { _id: PROJECT, members: [{}, {}] };
      const source = report(PROJECT);
      const authorizeAndLoadProjects = jest.fn().mockResolvedValue({
        status: 'AUTHORIZED',
        projects: [project],
      });
      buildProjectKpiReport.mockResolvedValue(source);
      const res = response();
      await createKpiHandler({ authorizeAndLoadProjects })(
        { user, query: { ...query, trendDays } },
        res,
      );
      expect(authorizeAndLoadProjects).toHaveBeenCalledWith(user, PROJECT);
      expect(buildProjectKpiReport).toHaveBeenCalledWith(project, {
        startDate: query.startDate,
        endDate: query.endDate,
      });
      expect(authorizeAndLoadProjects.mock.invocationCallOrder[0]).toBeLessThan(
        buildProjectKpiReport.mock.invocationCallOrder[0],
      );
      expect(res.status).toHaveBeenCalledWith(200);
      const payload = res.json.mock.calls[0][0];
      expect(payload.reportingPeriod).toEqual({
        startDate: query.startDate,
        endDate: query.endDate,
        timezone: 'UTC',
      });
      expect(payload.trendDays).toBe(Number(trendDays));
      expect(Object.keys(payload.projects[0].metrics.hours.trend.series)).toEqual([trendDays]);
      expect(payload.projects[0].metrics.hours.trend.unavailableReasons).toEqual(
        trendDays === '30' ? { 30: 'incompatible units' } : {},
      );
      expect(payload.projects[0].metrics.hours.availability).toBe('PARTIAL');
      expect(payload.projects[0].metrics.materialsCost).toEqual(source.metrics.materialsCost);
      expect(payload.projects[0].metrics.equipmentCost).toEqual(source.metrics.equipmentCost);
      expect(payload.projects[0].metrics.stockHealth.alerts.availability).toBe('UNAVAILABLE');
      expect(Object.keys(source.metrics.hours.trend.series)).toEqual(['7', '30', '90']);
    },
  );

  test('does not forward client-supplied alert settings to the report service', async () => {
    const project = { _id: PROJECT };
    const authorizeAndLoadProjects = jest
      .fn()
      .mockResolvedValue({ status: 'AUTHORIZED', projects: [project] });
    buildProjectKpiReport.mockResolvedValue(report(PROJECT));
    const res = response();
    await createKpiHandler({ authorizeAndLoadProjects })(
      { user, query: { ...query, targetPercentage: '10', warningHours: '72' } },
      res,
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(buildProjectKpiReport).toHaveBeenCalledWith(project, {
      startDate: query.startDate,
      endDate: query.endDate,
    });
  });

  test('scopes all-project requests to the explicit mock-authorized projects only', async () => {
    const projects = [{ _id: PROJECT }, { _id: OTHER_PROJECT }];
    const authorizeAndLoadProjects = jest
      .fn()
      .mockResolvedValue({ status: 'AUTHORIZED', projects });
    buildProjectKpiReport.mockImplementation(async (project) => report(project._id));
    const res = response();
    await createKpiHandler({ authorizeAndLoadProjects })(
      { user, query: { ...query, projectId: 'all' } },
      res,
    );
    expect(authorizeAndLoadProjects).toHaveBeenCalledWith(user, 'all');
    expect(buildProjectKpiReport).toHaveBeenCalledTimes(2);
    expect(res.json.mock.calls[0][0].projects.map((item) => item.projectId)).toEqual([
      PROJECT,
      OTHER_PROJECT,
    ]);
  });

  test('returns an empty result for an explicitly authorized empty scope', async () => {
    const authorizeAndLoadProjects = jest.fn().mockResolvedValue({
      status: 'AUTHORIZED',
      projects: [],
    });
    const res = response();
    await createKpiHandler({ authorizeAndLoadProjects })(
      { user, query: { ...query, projectId: 'all' } },
      res,
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].projects).toEqual([]);
    expect(buildProjectKpiReport).not.toHaveBeenCalled();
  });

  test.each([
    ['DENIED', 403],
    ['NOT_FOUND', 404],
  ])('does not call the KPI service on %s', async (status, code) => {
    const authorizeAndLoadProjects = jest.fn().mockResolvedValue({ status });
    const res = response();
    await createKpiHandler({ authorizeAndLoadProjects })({ user, query }, res);
    expect(res.status).toHaveBeenCalledWith(code);
    expect(buildProjectKpiReport).not.toHaveBeenCalled();
  });

  test('does not call the KPI service for a denied all-project request', async () => {
    const authorizeAndLoadProjects = jest.fn().mockResolvedValue({ status: 'DENIED' });
    const res = response();
    await createKpiHandler({ authorizeAndLoadProjects })(
      { user, query: { ...query, projectId: 'all' } },
      res,
    );
    expect(res.status).toHaveBeenCalledWith(403);
    expect(buildProjectKpiReport).not.toHaveBeenCalled();
  });

  test.each([
    ['single project without a resolver', PROJECT, undefined, 503],
    ['all projects without a resolver', 'all', undefined, 503],
    ['denied single project', PROJECT, { status: 'DENIED' }, 403],
    ['denied all projects', 'all', { status: 'DENIED' }, 403],
    ['invalid all-project scope', 'all', { status: 'AUTHORIZED', projects: null }, 500],
    [
      'duplicate all-project scope',
      'all',
      { status: 'AUTHORIZED', projects: [{ _id: PROJECT }, { _id: PROJECT }] },
      500,
    ],
  ])('does not query KPI models for %s', async (label, projectId, access, expectedStatus) => {
    const timeLog = require('../../../models/bmdashboard/buildingTimeLogger');
    const material = require('../../../models/bmdashboard/buildingMaterial');
    const realService = jest.requireActual(
      '../../../services/bmdashboard/weeklyProjectSummaryKpiService',
    );
    const findLogs = jest.spyOn(timeLog, 'find').mockImplementation(() => {
      throw new Error('Unexpected time-log query');
    });
    const findMaterials = jest.spyOn(material, 'find').mockImplementation(() => {
      throw new Error('Unexpected material query');
    });
    const authorizeAndLoadProjects = access ? jest.fn().mockResolvedValue(access) : undefined;
    const res = response();
    await createKpiHandler({
      authorizeAndLoadProjects,
      getReport: realService.buildProjectKpiReport,
    })({ user, query: { ...query, projectId } }, res);

    expect(res.status).toHaveBeenCalledWith(expectedStatus);
    expect(findLogs).not.toHaveBeenCalled();
    expect(findMaterials).not.toHaveBeenCalled();
  });

  test.each([
    { status: 'AUTHORIZED', projects: [{ _id: OTHER_PROJECT }] },
    { status: 'AUTHORIZED', projects: [{ _id: PROJECT }, { _id: PROJECT }] },
    { status: 'AUTHORIZED', projects: [{ _id: { $ne: null } }] },
    { status: 'AUTHORIZED', projects: null },
    { status: 'UNKNOWN' },
    null,
  ])('fails closed on invalid authorization output %#', async (access) => {
    const authorizeAndLoadProjects = jest.fn().mockResolvedValue(access);
    const res = response();
    await createKpiHandler({ authorizeAndLoadProjects })({ user, query }, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(logger.logException).toHaveBeenCalled();
    expect(buildProjectKpiReport).not.toHaveBeenCalled();
  });

  test('logs failures without returning project data or raw exception messages', async () => {
    const authorizeAndLoadProjects = jest.fn().mockResolvedValue({
      status: 'AUTHORIZED',
      projects: [{ _id: PROJECT }],
    });
    const error = new Error('database connection failed');
    buildProjectKpiReport.mockRejectedValue(error);
    const res = response();
    await createKpiHandler({ authorizeAndLoadProjects })({ user, query }, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      error: 'Internal Server Error',
      message: 'An unexpected error occurred while fetching project KPI metrics.',
      trackingId: 'tracking-id',
    });
    expect(logger.logException).toHaveBeenCalledWith(
      error,
      'weeklyProjectSummaryKpiController.getProjectKpis',
      { endpoint: '/api/bm/weekly-project-summary/kpis' },
    );
  });

  test('fails closed if the service returns a report for another project', async () => {
    const authorizeAndLoadProjects = jest.fn().mockResolvedValue({
      status: 'AUTHORIZED',
      projects: [{ _id: PROJECT }],
    });
    buildProjectKpiReport.mockResolvedValue(report(OTHER_PROJECT));
    const res = response();
    await createKpiHandler({ authorizeAndLoadProjects })({ user, query }, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json.mock.calls[0][0]).not.toHaveProperty('projects');
  });

  test('adapts the real KPI service output using isolated model mocks', async () => {
    const timeLog = require('../../../models/bmdashboard/buildingTimeLogger');
    const material = require('../../../models/bmdashboard/buildingMaterial');
    const realService = jest.requireActual(
      '../../../services/bmdashboard/weeklyProjectSummaryKpiService',
    );
    const findLogs = jest.spyOn(timeLog, 'find').mockReturnValue({
      lean: jest.fn().mockResolvedValue([]),
    });
    const findMaterials = jest.spyOn(material, 'find').mockReturnValue({
      populate: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
    });
    const authorizeAndLoadProjects = jest.fn().mockResolvedValue({
      status: 'AUTHORIZED',
      projects: [{ _id: PROJECT, members: [{}, {}] }],
    });
    const res = response();
    await createKpiHandler({
      authorizeAndLoadProjects,
      getReport: realService.buildProjectKpiReport,
    })({ user, query: { ...query, trendDays: '30' } }, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(findLogs.mock.calls[0][0].project.toString()).toBe(PROJECT);
    expect(findMaterials.mock.calls[0][0].project.toString()).toBe(PROJECT);
    const { metrics } = res.json.mock.calls[0][0].projects[0];
    expect(Object.keys(metrics)).toHaveLength(8);
    expect(metrics.members.value).toBe(2);
    expect(metrics.hours.trend.series['30']).toHaveLength(30);
    expect(metrics.hours.trend.series['30'][0].value).toBeNull();
    expect(metrics.materialsCost.availability).toBe('UNAVAILABLE');
    expect(metrics.equipmentCost.availability).toBe('UNAVAILABLE');
    expect(metrics.rentals.availability).toBe('UNAVAILABLE');
    expect(metrics.stockHealth.alerts.availability).toBe('UNAVAILABLE');
  });

  test('preserves actual partial indicators, unknown currency, historical gaps and alert limits', async () => {
    const timeLog = require('../../../models/bmdashboard/buildingTimeLogger');
    const material = require('../../../models/bmdashboard/buildingMaterial');
    const realService = jest.requireActual(
      '../../../services/bmdashboard/weeklyProjectSummaryKpiService',
    );
    jest.spyOn(timeLog, 'find').mockReturnValue({
      lean: jest.fn().mockResolvedValue([
        {
          member: OTHER_PROJECT,
          intervals: [{ startTime: '2024-01-31T10:00:00Z', endTime: '2024-01-31T11:00:00Z' }],
        },
      ]),
    });
    jest.spyOn(material, 'find').mockReturnValue({
      populate: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([
          {
            itemType: { _id: OTHER_PROJECT, name: 'Material', unit: 'kg' },
            purchaseRecord: [
              { date: '2024-01-31', status: 'Approved', quantity: 2, unitPrice: 5 },
              { date: '2024-01-31', status: 'Approved', quantity: 3, unitPrice: 0 },
              { date: '2024-01-31', status: 'Pending', quantity: 10, unitPrice: 20 },
            ],
            updateRecord: [{ date: '2024-01-31', quantityUsed: 8, quantityWasted: 2 }],
            stockBought: 10,
            stockAvailable: 2,
          },
        ]),
      }),
    });
    const authorizeAndLoadProjects = jest.fn().mockResolvedValue({
      status: 'AUTHORIZED',
      projects: [{ _id: PROJECT, members: [] }],
    });
    const res = response();
    await createKpiHandler({
      authorizeAndLoadProjects,
      getReport: realService.buildProjectKpiReport,
    })({ user, query }, res);

    expect(res.status).toHaveBeenCalledWith(200);
    const result = res.json.mock.calls[0][0];
    expect(result.reportingPeriod).toEqual({
      startDate: '2024-01-01',
      endDate: '2024-01-31',
      timezone: 'UTC',
    });
    expect(result.trendDays).toBe(7);
    const { metrics } = result.projects[0];
    expect(metrics.hours).toMatchObject({
      value: 1,
      availability: 'PARTIAL',
      comparisons: { wow: null, mom: null },
    });
    expect(metrics.hours.trend.series['7'].slice(-2)).toEqual([
      { date: '2024-01-30', value: null, complete: false },
      { date: '2024-01-31', value: 1, complete: false },
    ]);
    expect(Object.keys(metrics.hours.trend.series)).toEqual(['7']);
    expect(metrics.materialsCost).toMatchObject({
      value: 10,
      unit: null,
      availability: 'PARTIAL',
      unavailableReason: expect.stringMatching(/unknown currencies/),
      trend: null,
      comparisons: { wow: null, mom: null },
    });
    expect(metrics.wastePercentage).toMatchObject({ value: 20, availability: 'PARTIAL' });
    expect(metrics.members).toMatchObject({ value: 0, availability: 'CURRENT_ONLY', trend: null });
    expect(metrics.equipmentCost).toMatchObject({ value: null, availability: 'UNAVAILABLE' });
    expect(metrics.rentals).toMatchObject({ value: null, availability: 'UNAVAILABLE' });
    expect(metrics.mostBoughtMaterial).toMatchObject({
      value: { approvedRequestCount: 2 },
      availability: 'PARTIAL',
    });
    expect(metrics.stockHealth.alerts).toEqual({
      availability: 'UNAVAILABLE',
      severity: null,
      explanation: null,
      unavailableReason: 'Project-specific reorder thresholds are not available.',
    });
  });
});
