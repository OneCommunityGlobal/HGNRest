// Real calendar router, production models and disposable MongoDB; no shared database.
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const CalendarEvent = require('../../models/calendarEvent');
const ProcessingProject = require('../../models/processingProject');
const router = require('../../routes/calendarRouter');

const app = express();
app.use(express.json());
app.use('/calendar', router(CalendarEvent, ProcessingProject));
let mongo;
const event = (extra = {}) => ({
  title: 'Harvest',
  module: 'garden',
  event_type: 'harvest',
  scheduled_date: new Date(2026, 5, 15, 12),
  ...extra,
});
const project = (extra = {}) => ({
  item_name: 'Apples',
  process_name: 'Preserve',
  quantity: 10,
  scheduled_date: new Date(2026, 5, 15, 12),
  ...extra,
});
const get = (query = {}) =>
  request(app)
    .get('/calendar')
    .query({ month: '6', year: '2026', ...query });

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri('calendar_controller_tests'), {
    useNewUrlParser: true,
    useUnifiedTopology: true,
  });
});
beforeEach(async () => {
  await Promise.all([CalendarEvent.deleteMany({}), ProcessingProject.deleteMany({})]);
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());
afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

describe('Calendar reads through real router and MongoDB', () => {
  test.each([
    [2026, 6],
    [2024, 2],
    [2025, 2],
    [2026, 12],
    [2027, 1],
  ])(
    'includes exact month boundaries in both collections and excludes adjacent months (%i/%i)',
    async (year, month) => {
      const start = new Date(year, month - 1, 1);
      const end = new Date(year, month, 0, 23, 59, 59, 999);
      const dates = [new Date(start.getTime() - 1), start, end, new Date(end.getTime() + 1)];
      await CalendarEvent.create(
        dates.map((date, index) => event({ title: `event-${index}`, scheduled_date: date })),
      );
      await ProcessingProject.create(
        dates.map((date, index) =>
          project({ item_name: `project-${index}`, scheduled_date: date }),
        ),
      );
      const response = await get({ year, month });
      expect(response.status).toBe(200);
      expect(response.body.events.map((entry) => entry.title).sort()).toEqual([
        'event-1',
        'event-2',
        'project-1',
        'project-2',
      ]);
      expect(response.body.events.map((entry) => entry.scheduled_date)).toEqual([
        start.toISOString(),
        start.toISOString(),
        end.toISOString(),
        end.toISOString(),
      ]);
    },
  );

  test.each(['garden', 'orchard', 'animals'])(
    'returns only %s events within the requested month in ascending order',
    async (moduleName) => {
      await CalendarEvent.create([
        event({ module: moduleName, title: 'later', scheduled_date: new Date(2026, 5, 20) }),
        event({ module: moduleName, title: 'earlier', scheduled_date: new Date(2026, 5, 2) }),
        event({ module: moduleName, title: 'outside', scheduled_date: new Date(2026, 6, 1) }),
        event({ module: 'kitchen', title: 'other module' }),
      ]);
      await ProcessingProject.create(project());
      const response = await get({ module: moduleName });
      expect(response.status).toBe(200);
      expect(response.body.events.map((entry) => entry.title)).toEqual(['earlier', 'later']);
      expect(response.body.events.every((entry) => entry.module === moduleName)).toBe(true);
    },
  );

  test('normalizes kitchen projects to the calendar response and sorts them', async () => {
    await CalendarEvent.create(event());
    const later = await ProcessingProject.create(
      project({ scheduled_date: new Date(2026, 5, 20) }),
    );
    const earlier = await ProcessingProject.create(
      project({ item_name: 'Pears', scheduled_date: new Date(2026, 5, 2) }),
    );
    const response = await get({ module: 'kitchen' });
    expect(response.status).toBe(200);
    expect(response.body.events.map((entry) => entry._id)).toEqual([
      String(earlier._id),
      String(later._id),
    ]);
    expect(response.body.events[1]).toEqual({
      _id: String(later._id),
      title: 'Apples',
      module: 'kitchen',
      event_type: 'Preserve',
      scheduled_date: later.scheduled_date.toISOString(),
      description: '',
      assigned_to: '',
      related_item: 'Apples',
      status: 'scheduled',
    });
  });

  test('merges both collections in global chronological order, excluding undated projects', async () => {
    await CalendarEvent.create([
      event({ title: 'last', scheduled_date: new Date(2026, 5, 29) }),
      event({ title: 'first', scheduled_date: new Date(2026, 5, 1) }),
    ]);
    await ProcessingProject.create([
      project({ item_name: 'middle', scheduled_date: new Date(2026, 5, 15) }),
      project({ item_name: 'undated', scheduled_date: undefined }),
    ]);
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.body.events.map((entry) => entry.title)).toEqual(['first', 'middle', 'last']);
  });

  test.each([{}, { module: 'garden' }, { module: 'kitchen' }])(
    'returns an empty list for no matches (%j)',
    async (query) => {
      const response = await get(query);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ events: [] });
    },
  );

  test.each([
    { month: '' },
    { year: '' },
    { month: '0' },
    { month: '13' },
    { month: 'abc' },
    { year: 'abc' },
    { module: 'invalid' },
    { module: 'Garden' },
    { 'module[$ne]': 'garden' },
  ])('rejects invalid or missing query values (%j)', async (query) => {
    const response = await get(query);
    expect(response.status).toBe(400);
    expect(response.body.error).toEqual(expect.any(String));
  });

  test('ignores submitted query operators and keeps the month/module constraints', async () => {
    await CalendarEvent.create([
      event({ title: 'inside' }),
      event({ title: 'outside', scheduled_date: new Date(2026, 6, 1) }),
    ]);
    const response = await get({
      module: 'garden',
      $where: 'return false',
      'scheduled_date[$gte]': '2099-01-01',
    });
    expect(response.status).toBe(200);
    expect(response.body.events.map((entry) => entry.title)).toEqual(['inside']);
  });
});

describe('Calendar writes through real router and MongoDB', () => {
  test.each(['garden', 'orchard', 'animals', 'kitchen'])(
    'persists a valid %s event with schema defaults',
    async (moduleName) => {
      const response = await request(app)
        .post('/calendar')
        .send(event({ module: moduleName }));
      expect(response.status).toBe(201);
      const saved = await CalendarEvent.findById(response.body._id).lean();
      expect(saved).toMatchObject({
        title: 'Harvest',
        module: moduleName,
        event_type: 'harvest',
        status: 'scheduled',
      });
      expect(saved.scheduled_date.toISOString()).toBe(new Date(2026, 5, 15, 12).toISOString());
      expect(saved.created_at).toBeInstanceOf(Date);
      expect(saved.updated_at).toBeInstanceOf(Date);
      expect(await CalendarEvent.countDocuments()).toBe(1);
    },
  );

  test('persists supported optional fields and ignores client-supplied IDs/timestamps/unknown fields', async () => {
    const forcedId = new mongoose.Types.ObjectId().toString();
    const response = await request(app)
      .post('/calendar')
      .send(
        event({
          description: 'Seasonal harvest',
          assigned_to: 'Gardener',
          related_item: 'Carrots',
          status: 'completed',
          _id: forcedId,
          created_at: '2000-01-01',
          updated_at: '2000-01-01',
          unexpected: 'ignored',
        }),
      );
    expect(response.status).toBe(201);
    const saved = await CalendarEvent.findById(response.body._id).lean();
    expect(saved).toMatchObject({
      description: 'Seasonal harvest',
      assigned_to: 'Gardener',
      related_item: 'Carrots',
      status: 'completed',
    });
    expect(response.body._id).not.toBe(forcedId);
    expect(saved.created_at.getFullYear()).not.toBe(2000);
    expect(saved.updated_at.getFullYear()).not.toBe(2000);
    expect(saved).not.toHaveProperty('unexpected');
  });

  test.each(['title', 'module', 'event_type', 'scheduled_date'])(
    'rejects missing %s without writing a document',
    async (field) => {
      const body = event();
      delete body[field];
      const response = await request(app).post('/calendar').send(body);
      expect(response.status).toBe(400);
      expect(await CalendarEvent.countDocuments()).toBe(0);
    },
  );

  test('rejects an unsupported module without writing', async () => {
    const response = await request(app)
      .post('/calendar')
      .send(event({ module: 'unknown' }));
    expect(response.status).toBe(400);
    expect(await CalendarEvent.countDocuments()).toBe(0);
  });

  test('deletes only the selected calendar event and preserves other records', async () => {
    const [selected, retained] = await CalendarEvent.create([
      event(),
      event({ title: 'Retained' }),
    ]);
    const kitchen = await ProcessingProject.create(project());
    const response = await request(app).delete(`/calendar/${selected._id}`);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ message: 'Event successfully deleted.' });
    expect(await CalendarEvent.findById(selected._id)).toBeNull();
    expect(await CalendarEvent.findById(retained._id)).not.toBeNull();
    expect(await ProcessingProject.findById(kitchen._id)).not.toBeNull();
    expect((await request(app).delete(`/calendar/${selected._id}`)).status).toBe(404);
  });

  test('returns 404 for a valid nonexistent event ID', async () => {
    const response = await request(app).delete(`/calendar/${new mongoose.Types.ObjectId()}`);
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: 'Event not found.' });
  });
});
