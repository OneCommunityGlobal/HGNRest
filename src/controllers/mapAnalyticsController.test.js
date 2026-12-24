jest.mock('../models/application', () => ({ aggregate: jest.fn(), distinct: jest.fn() }));

const Application = require('../models/application');
const cache = require('../utilities/cache');
const controller = require('./mapAnalyticsController');

// Keep the real controller, date helpers, analytics service and cache; mock only database I/O.
const windowQuery = { startDate: '2026-01-01T00:00:00Z', endDate: '2026-01-31T23:59:59.999Z' };
const start = new Date(windowQuery.startDate);
const end = new Date(windowQuery.endDate);
const row = { country: 'USA', count: 8, countryName: 'United States' };
let res;
let next;
const req = (query = windowQuery, params = { country: 'usa' }) => ({ query, params });
const payload = () => res.json.mock.calls[0][0];

beforeEach(() => {
  jest.resetAllMocks();
  cache.clearAll();
  res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  next = jest.fn();
  Application.aggregate.mockResolvedValue([row]);
  Application.distinct.mockResolvedValue(['Designer', 'Engineer']);
});
afterEach(() => cache.clearAll());

describe('map data query and cache behavior', () => {
  test('returns country totals with the exact date-window metadata', async () => {
    await controller.getMapData(req(), res, next);
    expect(payload()).toEqual({
      data: [row],
      meta: {
        startDate: start,
        endDate: end,
        type: 'custom',
        roles: [],
        includeMetadata: false,
        groupByRegion: false,
      },
    });
    const pipeline = Application.aggregate.mock.calls[0][0];
    expect(pipeline[1]).toEqual({ $match: { _ts: { $gte: start, $lte: end } } });
    expect(pipeline[2].$group).toMatchObject({
      _id: '$country',
      count: { $sum: '$numberOfApplicants' },
    });
    expect(pipeline[2].$group).not.toHaveProperty('jobIds');
    expect(next).not.toHaveBeenCalled();
  });

  test('trims role names and discards empty comma-separated entries', async () => {
    await controller.getMapData(
      req({ ...windowQuery, roles: ' Engineer, , Designer ,, ' }),
      res,
      next,
    );
    expect(payload().meta.roles).toEqual(['Engineer', 'Designer']);
    expect(Application.aggregate.mock.calls[0][0][1].$match.role).toEqual({
      $in: ['Engineer', 'Designer'],
    });
  });

  test.each(['', ', ,'])('treats an empty role list %p as unfiltered', async (roles) => {
    await controller.getMapData(req({ ...windowQuery, roles }), res, next);
    expect(payload().meta.roles).toEqual([]);
    expect(Application.aggregate.mock.calls[0][0][1].$match).not.toHaveProperty('role');
  });

  test('includes job/source metadata only for the true query string', async () => {
    await controller.getMapData(req({ ...windowQuery, includeMetadata: 'true' }), res, next);
    expect(payload().meta.includeMetadata).toBe(true);
    expect(Application.aggregate.mock.calls[0][0][2].$group).toMatchObject({
      jobIds: { $addToSet: '$jobId' },
      applicationSources: { $addToSet: '$applicationSource' },
      avgApplicantsPerEntry: { $avg: '$numberOfApplicants' },
    });
  });

  test('groups by region when explicitly requested', async () => {
    await controller.getMapData(req({ ...windowQuery, groupByRegion: 'true' }), res, next);
    expect(payload().meta.groupByRegion).toBe(true);
    expect(Application.aggregate.mock.calls[0][0][2].$group._id).toBe('$region');
  });

  test.each([true, 'TRUE', '1', 'false'])('does not enable map options for %p', async (value) => {
    await controller.getMapData(
      req({ ...windowQuery, includeMetadata: value, groupByRegion: value }),
      res,
      next,
    );
    expect(payload().meta).toMatchObject({ includeMetadata: false, groupByRegion: false });
    expect(Application.aggregate.mock.calls[0][0][2].$group._id).toBe('$country');
  });

  test('serves an identical query from the real cache without a second database call', async () => {
    await controller.getMapData(req(), res, next);
    await controller.getMapData(req(), res, next);
    expect(Application.aggregate).toHaveBeenCalledTimes(1);
    expect(res.json.mock.calls[1][0]).toEqual(res.json.mock.calls[0][0]);
  });

  test.each([
    { roles: 'Designer' },
    { includeMetadata: 'true' },
    { groupByRegion: 'true' },
    { startDate: '2026-01-02T00:00:00Z' },
    { endDate: '2026-01-30T23:59:59.999Z' },
  ])('keeps cache entries separate for %j', async (change) => {
    await controller.getMapData(req(), res, next);
    await controller.getMapData(req({ ...windowQuery, ...change }), res, next);
    expect(Application.aggregate).toHaveBeenCalledTimes(2);
  });
});

describe('comparison and dashboard', () => {
  test.each(['weekly', 'monthly', 'yearly'])(
    'returns current and previous %s totals',
    async (filter) => {
      Application.aggregate
        .mockResolvedValueOnce([row])
        .mockResolvedValueOnce([{ country: 'USA', count: 4 }]);
      await controller.getComparisonData(req({ filter, roles: 'Engineer' }), res, next);
      expect(payload()).toMatchObject({
        current: { type: filter },
        previous: { type: filter },
        roles: ['Engineer'],
        comparisonData: { USA: { current: 8, previous: 4, percentageChange: 100 } },
        totals: { current: 8, previous: 4, percentageChange: 100 },
      });
      expect(payload().previous.startDate.getTime()).toBeLessThan(
        payload().current.startDate.getTime(),
      );
      expect(Application.aggregate.mock.calls[0][0][1].$match.role).toEqual({ $in: ['Engineer'] });
    },
  );

  test('rejects custom comparison without accessing the database', async () => {
    await controller.getComparisonData(req(), res, next);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(payload().error).toContain('Comparison not available for custom date ranges');
    expect(Application.aggregate).not.toHaveBeenCalled();
  });

  test('caches preset comparisons and keeps role filters separate', async () => {
    await controller.getComparisonData(req({ filter: 'monthly' }), res, next);
    await controller.getComparisonData(req({ filter: 'monthly' }), res, next);
    expect(Application.aggregate).toHaveBeenCalledTimes(2);
    await controller.getComparisonData(req({ filter: 'monthly', roles: 'Designer' }), res, next);
    expect(Application.aggregate).toHaveBeenCalledTimes(4);
    expect(payload().roles).toEqual([]);
    expect(res.json.mock.calls[2][0].roles).toEqual(['Designer']);
  });

  test('returns the dashboard map and role statistics for a custom range without comparison', async () => {
    Application.aggregate
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([{ role: 'Engineer', count: 8 }]);
    await controller.getDashboardData(
      req({ ...windowQuery, roles: 'Engineer', includeComparison: 'true' }),
      res,
      next,
    );
    expect(payload()).toMatchObject({
      mapData: [row],
      roleStatistics: [{ role: 'Engineer', count: 8 }],
      comparison: null,
      meta: { type: 'custom', roles: ['Engineer'], includeComparison: true },
    });
    expect(payload().meta).not.toHaveProperty('previousRange');
    expect(Application.aggregate).toHaveBeenCalledTimes(2);
    expect(Application.aggregate.mock.calls[0][0][2].$group).toHaveProperty('jobIds');
  });

  test('includes preset comparison data when explicitly enabled', async () => {
    Application.aggregate
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([{ role: 'Engineer' }])
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([{ country: 'USA', count: 2 }]);
    await controller.getDashboardData(
      req({ filter: 'monthly', includeComparison: 'true' }),
      res,
      next,
    );
    expect(payload().comparison.totals).toEqual({ current: 8, previous: 2, percentageChange: 300 });
    expect(payload().meta.previousRange.type).toBe('monthly');
    expect(payload().meta.roles).toEqual([]);
  });

  test('omits comparison when explicitly disabled and caches the combined dashboard', async () => {
    await controller.getDashboardData(
      req({ filter: 'monthly', includeComparison: 'false' }),
      res,
      next,
    );
    await controller.getDashboardData(
      req({ filter: 'monthly', includeComparison: 'false' }),
      res,
      next,
    );
    expect(Application.aggregate).toHaveBeenCalledTimes(2);
    expect(payload().comparison).toBeNull();
    expect(payload().meta.includeComparison).toBe(false);
  });

  test('separates dashboard cache by roles and comparison option', async () => {
    await controller.getDashboardData(
      req({ filter: 'monthly', includeComparison: 'false' }),
      res,
      next,
    );
    await controller.getDashboardData(
      req({ filter: 'monthly', includeComparison: 'false', roles: 'Engineer' }),
      res,
      next,
    );
    await controller.getDashboardData(
      req({ filter: 'monthly', includeComparison: 'true', roles: 'Engineer' }),
      res,
      next,
    );
    expect(Application.aggregate).toHaveBeenCalledTimes(8);
  });
});

describe('roles, statistics and country detail', () => {
  test('sorts available roles and serves the next request from the static cache', async () => {
    Application.distinct.mockResolvedValue(['Engineer', 'Designer']);
    await controller.getAvailableRoles(req({}), res, next);
    await controller.getAvailableRoles(req({}), res, next);
    expect(payload()).toEqual({ roles: ['Designer', 'Engineer'] });
    expect(Application.distinct).toHaveBeenCalledTimes(1);
    expect(Application.distinct).toHaveBeenCalledWith('role');
  });

  test('returns empty available roles', async () => {
    Application.distinct.mockResolvedValue([]);
    await controller.getAvailableRoles(req({}), res, next);
    expect(payload()).toEqual({ roles: [] });
  });

  test('returns role statistics and caches them by range', async () => {
    Application.aggregate.mockResolvedValue([{ role: 'Engineer', count: 8 }]);
    await controller.getRoleStatistics(req(), res, next);
    await controller.getRoleStatistics(req(), res, next);
    expect(payload()).toEqual({
      data: [{ role: 'Engineer', count: 8 }],
      meta: { startDate: start, endDate: end, type: 'custom' },
    });
    expect(Application.aggregate).toHaveBeenCalledTimes(1);
    await controller.getRoleStatistics(req({ ...windowQuery, startDate: '2026-01-02' }), res, next);
    expect(Application.aggregate).toHaveBeenCalledTimes(2);
  });

  test('normalizes the country code, applies roles and returns the aggregate result', async () => {
    await controller.getCountryDetails(
      req({ ...windowQuery, roles: 'Engineer,Designer' }),
      res,
      next,
    );
    expect(payload().data).toEqual(row);
    expect(payload().meta.roles).toEqual(['Engineer', 'Designer']);
    expect(Application.aggregate.mock.calls[0][0][1].$match).toEqual({
      country: 'USA',
      role: { $in: ['Engineer', 'Designer'] },
      _ts: { $gte: start, $lte: end },
    });
  });

  test('returns the complete zero-data country shape without a role restriction', async () => {
    Application.aggregate.mockResolvedValue([]);
    await controller.getCountryDetails(req(), res, next);
    expect(payload()).toEqual({
      data: {
        country: 'USA',
        totalApplicants: 0,
        roles: [],
        jobIds: [],
        applicationSources: [],
        avgApplicantsPerEntry: 0,
        countryName: null,
        region: null,
      },
      meta: { startDate: start, endDate: end, type: 'custom', roles: [] },
    });
    expect(Application.aggregate.mock.calls[0][0][1].$match).not.toHaveProperty('role');
  });

  test('shares the country cache across letter case but separates countries and roles', async () => {
    await controller.getCountryDetails(req(), res, next);
    await controller.getCountryDetails(req(windowQuery, { country: 'USA' }), res, next);
    expect(Application.aggregate).toHaveBeenCalledTimes(1);
    await controller.getCountryDetails(req(windowQuery, { country: 'IND' }), res, next);
    await controller.getCountryDetails(req({ ...windowQuery, roles: 'Engineer' }), res, next);
    expect(Application.aggregate).toHaveBeenCalledTimes(3);
  });

  test.each([undefined, '', 'US', 'USAA'])(
    'rejects invalid-length country code %p',
    async (country) => {
      await controller.getCountryDetails(req(windowQuery, { country }), res, next);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(payload()).toEqual({ error: 'Country code must be a 3-letter ISO code.' });
      expect(Application.aggregate).not.toHaveBeenCalled();
    },
  );
});

describe('validation and error forwarding', () => {
  test.each([
    'getMapData',
    'getComparisonData',
    'getRoleStatistics',
    'getDashboardData',
    'getCountryDetails',
  ])('%s rejects a missing date filter', async (handler) => {
    await controller[handler](req({}), res, next);
    expect(res.status).toHaveBeenCalledWith(422);
    expect(payload().error).toContain('Missing required query');
    expect(Application.aggregate).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  test.each(['getMapData', 'getComparisonData', 'getDashboardData', 'getCountryDetails'])(
    '%s rejects non-string role filters',
    async (handler) => {
      await controller[handler](req({ filter: 'monthly', roles: ['Engineer'] }), res, next);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(payload()).toEqual({ error: 'roles must be a comma-separated string.' });
      expect(Application.aggregate).not.toHaveBeenCalled();
    },
  );

  test.each([
    'getMapData',
    'getComparisonData',
    'getRoleStatistics',
    'getDashboardData',
    'getCountryDetails',
    'getAvailableRoles',
  ])('%s forwards unexpected database errors and does not cache them', async (handler) => {
    const error = new Error('database unavailable');
    Application.aggregate.mockRejectedValueOnce(error);
    Application.distinct.mockRejectedValueOnce(error);
    const input = req({ filter: 'monthly' });
    await controller[handler](input, res, next);
    expect(next).toHaveBeenCalledWith(error);
    expect(res.json).not.toHaveBeenCalled();
    Application.aggregate.mockResolvedValue([row]);
    Application.distinct.mockResolvedValue(['Engineer']);
    await controller[handler](input, res, next);
    expect(res.json).toHaveBeenCalledTimes(1);
  });
});
