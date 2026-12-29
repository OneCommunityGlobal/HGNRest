const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const Insight = require('../../models/prAnalytics/prReviewsInsights');
const UserProfile = require('../../models/userProfile');
const createRouter = require('../../routes/prAnalytics/prInsightsRouter');

const ENDPOINT = '/api/analytics/pr-review-insights';
const NOW = '2026-02-15T12:00:00.000Z';
const input = (overrides = {}) => ({
  teamCode: 'TeamA',
  reviewDate: '2026-02-14T12:00:00.000Z',
  actionTaken: 'Approved',
  qualityLevel: 'Exceptional',
  ...overrides,
});
const app = express();
app.use(express.json());
app.use('/api', createRouter(Insight, UserProfile));
let mongo;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri('pr_insights_controller_tests'), {
    useNewUrlParser: true,
    useUnifiedTopology: true,
  });
  await Promise.all([Insight.init(), UserProfile.init()]);
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([Insight.deleteMany({}), UserProfile.collection.deleteMany({})]);
  // Raw disposable fixtures avoid unrelated account-validation and save hooks.
  // GET uses the actual user model's countDocuments query.
  await UserProfile.collection.insertMany([
    { teamCode: 'TeamA', isActive: true, email: 'a1@example.test' },
    { teamCode: 'TeamA', isActive: true, email: 'a2@example.test' },
    { teamCode: 'TeamA', isActive: false, email: 'a3@example.test' },
    { teamCode: 'TeamA', email: 'a4@example.test' },
    { teamCode: 'TeamB', isActive: true, email: 'b1@example.test' },
    { teamCode: 'NoInsights', isActive: true, email: 'empty@example.test' },
  ]);
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const freezeDateOnly = () => {
  // Keep database/network scheduling real while fixing the controller's clock.
  jest.useFakeTimers({
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  });
  jest.setSystemTime(new Date(NOW));
};
const get = (query = {}) => request(app).get(ENDPOINT).query(query);
const post = (data) => request(app).post(ENDPOINT).send(data);
const counts = (rows, field) => Object.fromEntries(rows.map((row) => [row[field], row.count]));

async function seedReviews() {
  await Insight.create([
    input(),
    input({ qualityLevel: 'Sufficient' }),
    input({ actionTaken: 'Changes Requested', qualityLevel: 'Low Quality' }),
    input({ actionTaken: 'Commented' }),
    input({ teamCode: 'TeamB', actionTaken: 'Commented', qualityLevel: 'Not approved' }),
    input({ teamCode: 'TeamB', actionTaken: 'Changes Requested' }),
    input({ teamCode: 'TeamC', actionTaken: 'Commented', qualityLevel: 'Sufficient' }),
  ]);
}

describe('PR insight persistence through the real router and model', () => {
  test('persists a new review and returns only supported submitted fields', async () => {
    const res = await post({ ...input(), extra: 'ignored', memberCount: 999 });
    expect(res.status).toBe(201);
    expect(res.body.message).toBe('PR review insight saved successfully');
    expect(res.body.data).toMatchObject(input());
    expect(res.body.data.extra).toBeUndefined();
    expect(res.body.data.memberCount).toBeUndefined();
    const saved = await Insight.findById(res.body.data._id).lean();
    expect(saved).toMatchObject({
      teamCode: 'TeamA',
      reviewDate: new Date(input().reviewDate),
      actionTaken: 'Approved',
      qualityLevel: 'Exceptional',
    });
    expect(await Insight.countDocuments()).toBe(1);
    const listed = await get({ teams: 'TeamA', duration: 'allTime' });
    expect(listed.status).toBe(200);
    expect(counts(listed.body.teams[0].actionSummary, 'actionTaken')).toEqual({ Approved: 1 });
  });

  test.each(['teamCode', 'reviewDate', 'actionTaken', 'qualityLevel'])(
    'rejects missing %s without creating a record',
    async (field) => {
      const body = input();
      delete body[field];
      const res = await post(body);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'Missing required fields' });
      expect(await Insight.countDocuments()).toBe(0);
    },
  );

  test.each([
    [{ actionTaken: 'Merged' }, 'Invalid actionTaken value'],
    [{ qualityLevel: 'Excellent' }, 'Invalid qualityLevel value'],
  ])('rejects unsupported enum values %j without writing', async (overrides, error) => {
    const res = await post(input(overrides));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error });
    expect(await Insight.countDocuments()).toBe(0);
  });
});

describe('PR insight analytics with real MongoDB aggregation and membership queries', () => {
  test('returns an empty team list when no reviews exist', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ teams: [] });
  });

  test('counts each action and quality once per review without multiplying cross-category totals', async () => {
    await seedReviews();
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.teams.map((team) => team._id).sort()).toEqual(['TeamA', 'TeamB', 'TeamC']);
    const a = res.body.teams.find((team) => team._id === 'TeamA');
    expect(counts(a.actionSummary, 'actionTaken')).toEqual({
      Approved: 2,
      'Changes Requested': 1,
      Commented: 1,
    });
    expect(counts(a.qualityDistribution, 'qualityLevel')).toEqual({
      Exceptional: 2,
      Sufficient: 1,
      'Low Quality': 1,
    });
    expect(a.memberCount).toBe(2);
    const b = res.body.teams.find((team) => team._id === 'TeamB');
    expect(counts(b.actionSummary, 'actionTaken')).toEqual({
      Commented: 1,
      'Changes Requested': 1,
    });
    expect(counts(b.qualityDistribution, 'qualityLevel')).toEqual({
      'Not approved': 1,
      Exceptional: 1,
    });
    expect(b.memberCount).toBe(1);
    expect(res.body.teams.find((team) => team._id === 'TeamC').memberCount).toBe(0);
    expect(await Insight.countDocuments()).toBe(7);
  });

  test('filters a single team and comma-separated teams without changing review counts', async () => {
    await seedReviews();
    const single = await get({ teams: 'TeamB' });
    expect(single.status).toBe(200);
    expect(single.body.teams.map((team) => team._id)).toEqual(['TeamB']);
    expect(counts(single.body.teams[0].actionSummary, 'actionTaken')).toEqual({
      Commented: 1,
      'Changes Requested': 1,
    });
    const multiple = await get({ teams: 'TeamA,TeamC' });
    expect(multiple.status).toBe(200);
    expect(multiple.body.teams.map((team) => team._id).sort()).toEqual(['TeamA', 'TeamC']);
  });

  test('returns no teams when the requested team has no reviews', async () => {
    await seedReviews();
    const res = await get({ teams: 'NoInsights' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ teams: [] });
  });

  test.each([{}, { duration: 'allTime' }])(
    'keeps old records when there is no duration restriction %j',
    async (query) => {
      await Insight.create(input({ reviewDate: '2000-01-01T00:00:00.000Z' }));
      const res = await get(query);
      expect(res.status).toBe(200);
      expect(counts(res.body.teams[0].actionSummary, 'actionTaken')).toEqual({ Approved: 1 });
    },
  );

  test.each([
    ['lastWeek', '2026-02-08T12:00:00.000Z'],
    ['last2weeks', '2026-02-01T12:00:00.000Z'],
    ['lastMonth', '2026-01-15T12:00:00.000Z'],
  ])(
    'includes the exact %s boundary and excludes the prior millisecond',
    async (duration, boundary) => {
      freezeDateOnly();
      await Insight.create([
        input({ reviewDate: new Date(new Date(boundary).getTime() - 1), actionTaken: 'Commented' }),
        input({ reviewDate: boundary, actionTaken: 'Changes Requested' }),
        input({ reviewDate: NOW }),
      ]);
      const res = await get({ duration });
      expect(res.status).toBe(200);
      expect(res.body.teams).toHaveLength(1);
      expect(counts(res.body.teams[0].actionSummary, 'actionTaken')).toEqual({
        Approved: 1,
        'Changes Requested': 1,
      });
      expect(counts(res.body.teams[0].qualityDistribution, 'qualityLevel')).toEqual({
        Exceptional: 2,
      });
    },
  );

  test('applies date and team restrictions together while membership counts remain current', async () => {
    freezeDateOnly();
    await seedReviews();
    await Insight.create(
      input({ reviewDate: '2026-01-01T00:00:00.000Z', qualityLevel: 'Not approved' }),
    );
    const res = await get({ duration: 'lastWeek', teams: 'TeamA' });
    expect(res.status).toBe(200);
    expect(res.body.teams).toHaveLength(1);
    expect(res.body.teams[0].memberCount).toBe(2);
    expect(counts(res.body.teams[0].actionSummary, 'actionTaken')).toEqual({
      Approved: 2,
      'Changes Requested': 1,
      Commented: 1,
    });
    expect(counts(res.body.teams[0].qualityDistribution, 'qualityLevel')).toEqual({
      Exceptional: 2,
      Sufficient: 1,
      'Low Quality': 1,
    });
  });

  test('rejects an unsupported duration without mutating saved reviews', async () => {
    await seedReviews();
    const res = await get({ duration: 'lastYear' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Invalid duration parameter' });
    expect(await Insight.countDocuments()).toBe(7);
  });
});
