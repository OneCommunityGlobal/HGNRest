const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const config = require('../../config');
const Event = require('../../models/event');
const User = require('../../models/userProfile');
const router = require('../../routes/eventRouter');

// No mocks: production router, access middleware, token verification, controller and models.
// Tokens are generated locally; all records live only in this disposable database.
const app = express();
app.use(express.json());
app.use('/api', router);
const self = new mongoose.Types.ObjectId('507f1f77bcf86cd799439011');
const other = new mongoose.Types.ObjectId('507f1f77bcf86cd799439012');
const third = new mongoose.Types.ObjectId('507f1f77bcf86cd799439013');
const fixture = (overrides = {}) => ({
  title: 'Fixture workshop',
  type: 'Workshop',
  location: 'Virtual',
  description: 'Disposable integration fixture',
  date: new Date('2026-12-20T12:00:00Z'),
  startTime: '2026-12-20T12:00:00Z',
  endTime: '2026-12-20T13:00:00Z',
  maxAttendees: 4,
  ...overrides,
});
const token = (overrides = {}) =>
  jwt.sign(
    {
      userid: String(self),
      role: 'Volunteer',
      access: { canAccessBMPortal: true },
      expiryTimestamp: new Date(Date.now() + 3600000).toISOString(),
      ...overrides,
    },
    config.JWT_SECRET,
  );
const call = (method, path, body, overrides) =>
  request(app)
    [method](`/api${path}`)
    .set('Authorization', `Bearer ${token(overrides)}`)
    .send(body);
let mongo;
let event;
const url = (suffix = '') => `/events/${event._id}${suffix}`;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri('event_controller_tests'), {
    useNewUrlParser: true,
    useUnifiedTopology: true,
    useFindAndModify: false,
  });
});

beforeEach(async () => {
  await Promise.all([Event.deleteMany({}), User.deleteMany({})]);
  // Minimal stored profiles for populate/notification lookup; bypass unrelated account-creation rules.
  await User.collection.insertMany([
    { _id: self, firstName: 'Fixture', lastName: 'Self' },
    { _id: other, firstName: 'Fixture', lastName: 'Other' },
    { _id: third, firstName: 'Fixture', lastName: 'Third' },
  ]);
  event = await Event.create(fixture());
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

describe('event routes with real stored documents', () => {
  test('filters out inactive events and combines type/location filters', async () => {
    await Event.create([
      fixture({ title: 'Inactive', isActive: false }),
      fixture({ title: 'Meeting', type: 'Meeting' }),
      fixture({ title: 'Local', location: 'In person' }),
    ]);
    const result = await call('get', '/events?type=Workshop&location=Virtual');
    expect(result.status).toBe(200);
    expect(result.body.events.map((item) => item.title)).toEqual(['Fixture workshop']);
    expect(result.body.pagination).toEqual({ total: 1, totalPages: 1, currentPage: 1, limit: 1 });
  });

  test('sorts before paging and reports the filtered total', async () => {
    await Event.create([fixture({ title: 'Alpha' }), fixture({ title: 'Zulu' })]);
    const result = await call('get', '/events?sortBy=title&sortOrder=desc&page=2&limit=1');
    expect(result.status).toBe(200);
    expect(result.body.events.map((item) => item.title)).toEqual(['Fixture workshop']);
    expect(result.body.pagination).toEqual({ total: 3, totalPages: 3, currentPage: 2, limit: 1 });
  });

  test('populates participant profiles, computes status and retains stored data on read', async () => {
    await Event.updateOne(
      { _id: event._id },
      {
        currentAttendees: 4,
        status: 'New',
        resources: [{ name: 'Fixture', userID: self }],
        waitlist: [{ userId: other }],
      },
    );
    const result = await call('get', '/events');
    expect(result.status).toBe(200);
    expect(result.body.events[0]).toMatchObject({
      status: 'Full',
      waitlistEnabled: true,
      waitlistCount: 1,
      resources: [{ userID: { _id: String(self), firstName: 'Fixture' } }],
    });
    expect((await Event.findById(event._id)).status).toBe('New');
    const detail = await call('get', url());
    expect(detail.status).toBe(200);
    expect(detail.body.status).toBe('Full');
    expect(detail.body.resources[0].userID._id).toBe(String(self));
  });

  test.each([
    ['types', 'types', ['Meeting', 'Workshop']],
    ['locations', 'locations', ['In person', 'Virtual']],
  ])('returns sorted active %s using the literal route', async (suffix, field, expected) => {
    await Event.create([
      fixture({ type: 'Meeting', location: 'In person' }),
      fixture({ type: 'Webinar', location: 'TBD', isActive: false }),
    ]);
    const result = await call('get', `/events/${suffix}`);
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ [field]: expected });
  });

  test.each(['type=Unknown', 'location=Unknown', 'sortBy=password', 'type[$ne]=Workshop'])(
    'rejects an invalid filter %s',
    async (query) => {
      const result = await call('get', `/events?${query}`);
      expect(result.status).toBe(400);
      expect(await Event.countDocuments({})).toBe(1);
    },
  );

  test('creates an event with model defaults and the 75 percent threshold', async () => {
    const result = await call(
      'post',
      '/events',
      fixture({ title: 'Created fixture', maxAttendees: 8 }),
    );
    expect(result.status).toBe(201);
    const saved = await Event.findById(result.body._id);
    expect(saved.title).toBe('Created fixture');
    expect(saved.attendeesThreshold).toBe(6);
    expect(saved.currentAttendees).toBe(0);
    expect(saved.isActive).toBe(true);
    expect(saved.resources).toHaveLength(0);
  });

  test('does not persist an event that fails required-field validation', async () => {
    const result = await call('post', '/events', { title: 'Incomplete' });
    expect(result.status).toBe(500);
    expect(result.body.error).toBe('Failed to create event');
    expect(await Event.countDocuments({})).toBe(1);
  });

  test('registers the token owner, preserves prior members and prevents duplicate registration', async () => {
    await Event.updateOne(
      { _id: event._id },
      {
        currentAttendees: 1,
        resources: [{ name: 'Prior attendee', userID: other }],
      },
    );
    const body = { name: 'Fixture self', userId: String(self), location: 'Virtual' };
    const first = await call('post', url('/register'), body);
    expect(first.status).toBe(200);
    const saved = await Event.findById(event._id);
    expect(saved.currentAttendees).toBe(2);
    expect(saved.status).toBe('Need attendees');
    expect(Array.from(saved.resources, (r) => String(r.userID))).toEqual([
      String(other),
      String(self),
    ]);
    const duplicate = await call('post', url('/register'), body);
    expect(duplicate.status).toBe(409);
    expect((await Event.findById(event._id)).currentAttendees).toBe(2);
  });

  test.each([
    [{ isActive: false }, 'Event is no longer active'],
    [{ currentAttendees: 4 }, 'Event is full'],
  ])('does not register for an unavailable event %j', async (change, error) => {
    await Event.updateOne({ _id: event._id }, change);
    const result = await call('post', url('/register'), { name: 'Fixture', userId: String(self) });
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error });
    expect((await Event.findById(event._id)).resources).toHaveLength(0);
  });

  test('rejects a registration without the attendee name', async () => {
    const result = await call('post', url('/register'), { userId: String(self) });
    expect(result.status).toBe(400);
    expect((await Event.findById(event._id)).currentAttendees).toBe(0);
  });

  test('unregisters only the owner and updates the stored status back to New', async () => {
    await Event.updateOne(
      { _id: event._id },
      {
        currentAttendees: 1,
        resources: [{ name: 'Fixture', userID: self }],
      },
    );
    const result = await call('delete', url(`/register/${self}`));
    expect(result.status).toBe(200);
    const saved = await Event.findById(event._id);
    expect(saved.resources).toHaveLength(0);
    expect(saved.currentAttendees).toBe(0);
    expect(saved.status).toBe('New');
  });

  test('returns 404 when cancelling a registration that is not stored', async () => {
    const result = await call('delete', url(`/register/${self}`));
    expect(result.status).toBe(404);
    expect(result.body.error).toBe('User is not registered for this event');
  });

  test('persists waitlist insertion order and rejects duplicate members', async () => {
    await Event.updateOne(
      { _id: event._id },
      { currentAttendees: 4, waitlist: [{ userId: other }] },
    );
    const body = { userId: String(self) };
    const result = await call('post', url('/waitlist'), body);
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ message: 'Added to waitlist', position: 2 });
    const duplicate = await call('post', url('/waitlist'), body);
    expect(duplicate.status).toBe(400);
    expect(duplicate.body.message).toBe('Already in waitlist');
    expect(Array.from((await Event.findById(event._id)).waitlist, (r) => String(r.userId))).toEqual(
      [String(other), String(self)],
    );
  });

  test('removes the owner from a waitlist while retaining the other entries', async () => {
    await Event.updateOne(
      { _id: event._id },
      { waitlist: [{ userId: other }, { userId: self }, { userId: third }] },
    );
    const result = await call('delete', url('/waitlist'), { userId: String(self) });
    expect(result.status).toBe(200);
    expect(Array.from((await Event.findById(event._id)).waitlist, (r) => String(r.userId))).toEqual(
      [String(other), String(third)],
    );
  });

  test('rejects leaving a waitlist that does not contain the caller', async () => {
    const result = await call('delete', url('/waitlist'), { userId: String(self) });
    expect(result.status).toBe(400);
    expect(result.body.error).toBe('User not in waitlist');
  });

  test('promotes the oldest waitlisted user when one seat opens', async () => {
    await Event.updateOne(
      { _id: event._id },
      {
        currentAttendees: 4,
        waitlist: [{ userId: other }, { userId: third }],
      },
    );
    const result = await call('post', url('/leave'));
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ message: 'Left event successfully', promotedCount: 1 });
    const saved = await Event.findById(event._id);
    expect(saved.currentAttendees).toBe(4);
    expect(Array.from(saved.waitlist, (r) => String(r.userId))).toEqual([String(third)]);
  });

  test('decrements attendance without a waitlist and never goes below zero', async () => {
    await Event.updateOne({ _id: event._id }, { currentAttendees: 1 });
    expect((await call('post', url('/leave'))).body.promotedCount).toBe(0);
    const result = await call('post', url('/leave'));
    expect(result.status).toBe(400);
    expect(result.body.error).toBe('No attendees to remove');
    expect((await Event.findById(event._id)).currentAttendees).toBe(0);
  });

  test.each([
    ['get', ''],
    ['post', '/register'],
    ['delete', `/register/${self}`],
    ['post', '/waitlist'],
    ['delete', '/waitlist'],
    ['post', '/leave'],
  ])('returns 404 for a valid missing event on %s %s', async (method, suffix) => {
    const result = await call(method, `/events/${new mongoose.Types.ObjectId()}${suffix}`, {
      userId: String(self),
      name: 'Fixture',
    });
    expect(result.status).toBe(404);
    expect(result.body).toEqual({ error: 'Event not found' });
  });

  test('returns the existing casting-error contract for malformed event IDs', async () => {
    const result = await call('get', '/events/not-an-id');
    expect(result.status).toBe(500);
    expect(result.body.error).toBe('Failed to fetch event');
    expect(result.body.details).toContain('Cast to ObjectId failed');
  });
});

describe('real access middleware protects stored event data', () => {
  test.each([
    ['missing', undefined],
    ['invalid', 'not-a-token'],
    ['expired', token({ expiryTimestamp: new Date(0).toISOString() })],
  ])('rejects %s authentication without creating an event', async (_label, authorization) => {
    let pending = request(app).post('/api/events');
    if (authorization) pending = pending.set('Authorization', authorization);
    const result = await pending.send(fixture({ title: 'Must not save' }));
    expect(result.status).toBe(401);
    expect(await Event.countDocuments({})).toBe(1);
  });

  test('rejects a valid primary-login token without secondary portal access', async () => {
    const result = await call('post', '/events', fixture(), { access: {} });
    expect(result.status).toBe(403);
    expect(await Event.countDocuments({})).toBe(1);
  });

  test.each([
    ['post', '/register'],
    ['delete', `/register/${other}`],
    ['post', '/waitlist'],
    ['delete', '/waitlist'],
  ])(
    'rejects a forged identity on %s %s before changing stored attendance',
    async (method, suffix) => {
      const result = await call(method, url(suffix), {
        userId: String(other),
        name: 'Foreign attendee',
        requestor: { role: 'Owner', requestorId: String(other) },
      });
      expect(result.status).toBe(403);
      const saved = await Event.findById(event._id);
      expect(saved.currentAttendees).toBe(0);
      expect(saved.resources).toHaveLength(0);
      expect(saved.waitlist).toHaveLength(0);
    },
  );
});
