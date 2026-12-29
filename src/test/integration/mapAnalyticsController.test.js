const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const Application = require('../../models/application');
const cache = require('../../utilities/cache');
const router = require('../../routes/mapAnalyticsRouter');

// Real routes, controller, services, date helpers, NodeCache and Mongoose. No mocks.
// App-wide authentication is not mounted: these tests do not establish authorization.
const app = express();
app.use('/api/map-analytics', router);
app.use((error, _req, res, _next) =>
  res.status(500).json({ error: 'Integration boundary error', details: error.message }),
);
const dates = { startDate: '2026-01-01T00:00:00Z', endDate: '2026-01-31T23:59:59.999Z' };
const get = (route, query = dates) => request(app).get(`/api/map-analytics/${route}`).query(query);
const fixture = (overrides = {}) => ({
  country: 'USA',
  countryName: 'United States',
  region: 'North America',
  role: 'Engineer',
  timestamp: new Date('2026-01-10T12:00:00Z'),
  numberOfApplicants: 2,
  jobId: 'job-a',
  applicationSource: 'job_listing',
  ...overrides,
});
const by = (rows, field) => Object.fromEntries(rows.map((row) => [row[field], row]));
let mongo;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri('map_analytics_controller_tests'), {
    useNewUrlParser: true,
    useUnifiedTopology: true,
  });
});
beforeEach(async () => {
  cache.clearAll();
  await Application.deleteMany({});
  await Application.create([
    fixture(),
    fixture({
      role: 'Designer',
      numberOfApplicants: 3,
      jobId: 'job-b',
      applicationSource: 'referral_link',
    }),
    fixture({
      country: 'IND',
      countryName: 'India',
      region: 'Asia',
      numberOfApplicants: 7,
      jobId: 'job-c',
    }),
    fixture({ country: 'CAN', countryName: 'Canada', numberOfApplicants: 4, jobId: 'job-d' }),
    fixture({
      role: 'Outside window',
      timestamp: new Date('2025-12-31T23:59:59.999Z'),
      numberOfApplicants: 99,
    }),
    fixture({
      role: 'Outside window',
      timestamp: new Date('2026-02-01T00:00:00Z'),
      numberOfApplicants: 99,
    }),
  ]);
});
afterAll(async () => {
  cache.clearAll();
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

describe('map analytics routes and MongoDB aggregation', () => {
  test('sums applicant weights by country rather than counting documents', async () => {
    const result = await get('data');
    expect(result.status).toBe(200);
    expect(result.body.data.map(({ country, count }) => ({ country, count }))).toEqual([
      { country: 'IND', count: 7 },
      { country: 'USA', count: 5 },
      { country: 'CAN', count: 4 },
    ]);
    expect(result.body.meta).toEqual({
      startDate: new Date(dates.startDate).toISOString(),
      endDate: new Date(dates.endDate).toISOString(),
      type: 'custom',
      roles: [],
      includeMetadata: false,
      groupByRegion: false,
    });
    expect(await Application.countDocuments({})).toBe(6);
  });

  test('includes records on both exact date boundaries and excludes adjacent milliseconds', async () => {
    await Application.deleteMany({});
    await Application.create([
      fixture({ timestamp: new Date(dates.startDate), numberOfApplicants: 2 }),
      fixture({ timestamp: new Date(dates.endDate), numberOfApplicants: 3 }),
      fixture({
        timestamp: new Date(new Date(dates.startDate).getTime() - 1),
        numberOfApplicants: 100,
      }),
      fixture({
        timestamp: new Date(new Date(dates.endDate).getTime() + 1),
        numberOfApplicants: 100,
      }),
    ]);
    expect((await get('data')).body.data[0].count).toBe(5);
    expect((await get('country/USA')).body.data.totalApplicants).toBe(5);
  });

  test('trims multiple roles and ignores empty list items', async () => {
    const result = await get('data', { ...dates, roles: ' Engineer, ,Designer, ' });
    expect(result.status).toBe(200);
    expect(by(result.body.data, 'country').USA.count).toBe(5);
    expect(result.body.meta.roles).toEqual(['Engineer', 'Designer']);
  });

  test('isolates role-filtered map data from the unfiltered cache', async () => {
    expect(by((await get('data')).body.data, 'country').USA.count).toBe(5);
    const result = await get('data', { ...dates, roles: 'Engineer' });
    expect(by(result.body.data, 'country').USA.count).toBe(2);
    expect(result.body.meta.roles).toEqual(['Engineer']);
    expect((await get('data', { ...dates, roles: 'Unknown' })).body.data).toEqual([]);
  });

  test('returns metadata with unique jobs, sources and weighted-entry averages', async () => {
    const result = await get('data', { ...dates, includeMetadata: 'true' });
    const usa = by(result.body.data, 'country').USA;
    expect(usa.count).toBe(5);
    expect(usa.jobIds.sort()).toEqual(['job-a', 'job-b']);
    expect(usa.applicationSources.sort()).toEqual(['job_listing', 'referral_link']);
    expect(usa.avgApplicantsPerEntry).toBe(2.5);
    expect(by((await get('data')).body.data, 'country').USA).not.toHaveProperty('jobIds');
  });

  test('groups countries into regions with independent regional totals', async () => {
    const result = await get('data', { ...dates, groupByRegion: 'true' });
    expect(result.status).toBe(200);
    const rows = by(result.body.data, 'region');
    expect(rows['North America'].count).toBe(9);
    expect(rows['North America'].countries.sort()).toEqual(['CAN', 'USA']);
    expect(rows.Asia.count).toBe(7);
    expect(result.body.meta.groupByRegion).toBe(true);
  });

  test('serves cached results until analytics cache is explicitly invalidated', async () => {
    const first = await get('data');
    await Application.create(fixture({ numberOfApplicants: 10 }));
    const cached = await get('data');
    expect(cached.body).toEqual(first.body);
    cache.analytics.flush();
    expect(by((await get('data')).body.data, 'country').USA.count).toBe(15);
  });

  test('keeps map and country caches separate across different date windows', async () => {
    await get('data');
    await get('country/USA');
    const outside = { startDate: '2025-12-01T00:00:00Z', endDate: '2025-12-31T23:59:59.999Z' };
    expect((await get('data', outside)).body.data[0].count).toBe(99);
    expect((await get('country/USA', outside)).body.data.totalApplicants).toBe(99);
  });

  test('normalizes valid stored lowercase country input through the model', async () => {
    await Application.create(fixture({ country: 'usa', numberOfApplicants: 1 }));
    expect((await get('country/usa')).body.data.totalApplicants).toBe(6);
    expect((await get('country/USA')).body.data.country).toBe('USA');
  });

  test('returns country details with role/job/source sets and arithmetic mean', async () => {
    const result = await get('country/usa');
    expect(result.status).toBe(200);
    expect(result.body.data).toMatchObject({
      country: 'USA',
      totalApplicants: 5,
      avgApplicantsPerEntry: 2.5,
      countryName: 'United States',
      region: 'North America',
    });
    expect(result.body.data.roles.sort()).toEqual(['Designer', 'Engineer']);
    expect(result.body.data.jobIds.sort()).toEqual(['job-a', 'job-b']);
    expect(result.body.data.applicationSources.sort()).toEqual(['job_listing', 'referral_link']);
    expect(
      (await get('country/USA', { ...dates, roles: 'Engineer' })).body.data.totalApplicants,
    ).toBe(2);
  });

  test('returns the zero-data shape for an unmatched country', async () => {
    const result = await get('country/DEU');
    expect(result.status).toBe(200);
    expect(result.body.data).toEqual({
      country: 'DEU',
      totalApplicants: 0,
      roles: [],
      jobIds: [],
      applicationSources: [],
      avgApplicantsPerEntry: 0,
      countryName: null,
      region: null,
    });
  });

  test.each(['US', 'USAA'])('rejects an invalid country code length %s', async (code) => {
    const result = await get(`country/${code}`);
    expect(result.status).toBe(400);
    expect(result.body.error).toBe('Country code must be a 3-letter ISO code.');
  });

  test('lists sorted distinct roles across all stored dates and refreshes after static cache flush', async () => {
    const first = await get('roles', {});
    expect(first.body).toEqual({ roles: ['Designer', 'Engineer', 'Outside window'] });
    await Application.create(fixture({ role: 'Analyst' }));
    expect((await get('roles', {})).body).toEqual(first.body);
    cache.static.flush();
    expect((await get('roles', {})).body.roles).toEqual([
      'Analyst',
      'Designer',
      'Engineer',
      'Outside window',
    ]);
  });

  test('returns role totals, unique country sets and per-entry averages within the window', async () => {
    const result = await get('role-statistics');
    expect(result.status).toBe(200);
    const rows = by(result.body.data, 'role');
    expect(rows.Engineer).toMatchObject({
      count: 13,
      countryCount: 3,
      avgApplicantsPerEntry: 13 / 3,
    });
    expect(rows.Engineer.uniqueCountries.sort()).toEqual(['CAN', 'IND', 'USA']);
    expect(rows.Designer).toMatchObject({ count: 3, countryCount: 1 });
    expect(rows).not.toHaveProperty('Outside window');
  });

  test('caches role statistics until invalidation', async () => {
    const first = await get('role-statistics');
    await Application.create(fixture({ role: 'Analyst' }));
    expect((await get('role-statistics')).body).toEqual(first.body);
    cache.analytics.flush();
    expect(by((await get('role-statistics')).body.data, 'role')).toHaveProperty('Analyst');
  });

  test('returns dashboard map metadata and statistics without comparing custom windows', async () => {
    const result = await get('dashboard', {
      ...dates,
      roles: 'Engineer',
      includeComparison: 'true',
    });
    expect(result.status).toBe(200);
    expect(by(result.body.mapData, 'country').USA.count).toBe(2);
    expect(by(result.body.mapData, 'country').USA.jobIds).toEqual(['job-a']);
    expect(by(result.body.roleStatistics, 'role').Engineer.count).toBe(13);
    expect(result.body.comparison).toBeNull();
    expect(result.body.meta).toMatchObject({
      type: 'custom',
      roles: ['Engineer'],
      includeComparison: true,
    });
    expect(result.body.meta).not.toHaveProperty('previousRange');
  });

  test('serves an identical custom dashboard from cache', async () => {
    const first = await get('dashboard');
    await Application.create(fixture({ numberOfApplicants: 100 }));
    expect((await get('dashboard')).body).toEqual(first.body);
    cache.analytics.flush();
    expect(by((await get('dashboard')).body.mapData, 'country').USA.count).toBe(105);
  });

  test.each(['data', 'roles', 'role-statistics'])(
    'returns empty results from %s with an empty collection',
    async (route) => {
      await Application.deleteMany({});
      const result = await get(route);
      expect(result.status).toBe(200);
      expect(route === 'roles' ? result.body.roles : result.body.data).toEqual([]);
    },
  );

  test('normalizes legacy string timestamps in both map and country pipelines', async () => {
    await Application.collection.insertOne({
      ...fixture({ numberOfApplicants: 6 }),
      timestamp: '2026-01-15T12:00:00Z',
    });
    expect(by((await get('data')).body.data, 'country').USA.count).toBe(11);
    expect((await get('country/USA')).body.data.totalApplicants).toBe(11);
  });

  test('forwards an aggregation failure without poisoning the cache or changing records', async () => {
    const corrupt = await Application.collection.insertOne({
      ...fixture(),
      timestamp: 'invalid-date',
    });
    const failed = await get('data');
    expect(failed.status).toBe(500);
    expect(failed.body.error).toBe('Integration boundary error');
    expect(await Application.countDocuments({})).toBe(7);
    await Application.deleteOne({ _id: corrupt.insertedId });
    expect((await get('data')).status).toBe(200);
  });
});

describe('period comparisons with persisted applicant weights', () => {
  beforeEach(async () => {
    await Application.deleteMany({});
    const now = new Date();
    const current = new Date(now.getFullYear(), now.getMonth(), 10, 12);
    const previous = new Date(now.getFullYear(), now.getMonth() - 1, 10, 12);
    await Application.create([
      fixture({ timestamp: current, numberOfApplicants: 8 }),
      fixture({ timestamp: previous, numberOfApplicants: 4 }),
      fixture({ country: 'IND', countryName: 'India', timestamp: current, numberOfApplicants: 3 }),
      fixture({ role: 'Designer', timestamp: current, numberOfApplicants: 100 }),
    ]);
  });

  test('compares preset monthly counts, new countries and exact overall change', async () => {
    const result = await get('comparison', { filter: 'monthly', roles: 'Engineer' });
    expect(result.status).toBe(200);
    expect(result.body.comparisonData.USA).toMatchObject({
      current: 8,
      previous: 4,
      percentageChange: 100,
    });
    expect(result.body.comparisonData.IND).toMatchObject({
      current: 3,
      previous: 0,
      percentageChange: 100,
    });
    expect(result.body.totals).toEqual({ current: 11, previous: 4, percentageChange: 175 });
    expect(result.body.roles).toEqual(['Engineer']);
  });

  test('caches comparisons but isolates a different role query', async () => {
    const first = await get('comparison', { filter: 'monthly', roles: 'Engineer' });
    await Application.create(fixture({ timestamp: new Date(), numberOfApplicants: 10 }));
    expect((await get('comparison', { filter: 'monthly', roles: 'Engineer' })).body).toEqual(
      first.body,
    );
    expect(
      (await get('comparison', { filter: 'monthly', roles: 'Designer' })).body.totals.current,
    ).toBe(100);
  });

  test('includes comparison in the preset dashboard only when explicitly requested', async () => {
    const result = await get('dashboard', {
      filter: 'monthly',
      roles: 'Engineer',
      includeComparison: 'true',
    });
    expect(result.status).toBe(200);
    expect(result.body.comparison.totals).toEqual({
      current: 11,
      previous: 4,
      percentageChange: 175,
    });
    expect(result.body.meta.previousRange.type).toBe('monthly');
    const disabled = await get('dashboard', { filter: 'monthly', includeComparison: 'false' });
    expect(disabled.body.comparison).toBeNull();
    expect(disabled.body.meta.includeComparison).toBe(false);
  });

  test('rejects custom comparisons', async () => {
    const result = await get('comparison');
    expect(result.status).toBe(400);
    expect(result.body.error).toContain('Comparison not available for custom');
  });
});

describe('HTTP input validation', () => {
  test.each(['data', 'comparison', 'role-statistics', 'dashboard', 'country/USA'])(
    '%s returns 422 without a date filter',
    async (route) => {
      const result = await get(route, {});
      expect(result.status).toBe(422);
      expect(result.body.error).toContain('Missing required query');
    },
  );

  test.each([
    { filter: 'invalid' },
    { startDate: 'invalid', endDate: dates.endDate },
    { startDate: dates.startDate },
    { endDate: dates.endDate },
  ])('rejects invalid date input %j', async (query) => {
    expect((await get('data', query)).status).toBe(422);
  });

  test.each(['data', 'comparison', 'dashboard', 'country/USA'])(
    '%s rejects array role parameters',
    async (route) => {
      const result = await get(route, { filter: 'monthly', 'roles[]': ['Engineer', 'Designer'] });
      expect(result.status).toBe(400);
      expect(result.body.error).toBe('roles must be a comma-separated string.');
    },
  );
});
