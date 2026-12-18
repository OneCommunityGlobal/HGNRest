jest.mock('../../config', () => ({ JWT_SECRET: 'isolated-event-registration-test-secret' }));
jest.mock('mongodb-memory-server-core/node_modules/mongodb/lib/runtime_adapters', () => ({
  ...jest.requireActual('mongodb-memory-server-core/node_modules/mongodb/lib/runtime_adapters'),
  resolveRuntimeAdapters: async (options) => ({ os: options.runtimeAdapters?.os ?? require('os') }),
}));

const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const request = require('supertest');
const { JWT_SECRET } = require('../../config');
const eventRouter = require('../../routes/eventRouter');
const Event = require('../../models/event');
const User = require('../../models/userProfile');

const app = express();
app.use(express.json());
app.use('/api', eventRouter);

let mongo;
let participants;

const authorization = (userid, canAccessBMPortal = true) =>
  jwt.sign(
    {
      userid,
      role: 'Volunteer',
      expiryTimestamp: new Date(Date.now() + 60000).toISOString(),
      access: { canAccessBMPortal },
    },
    JWT_SECRET,
  );

const call = (method, eventId, path, caller) =>
  request(app)[method](`/api/events/${eventId}${path}`).set('Authorization', authorization(caller));

const register = (eventId, caller, userId = caller) =>
  call('post', eventId, '/register', caller).send({ userId, name: 'Fixture participant' });
const cancel = (eventId, caller, userId = caller) =>
  call('delete', eventId, `/register/${userId}`, caller);
const join = (eventId, caller, userId = caller) =>
  call('post', eventId, '/waitlist', caller).send({ userId });
const leaveQueue = (eventId, caller, userId = caller) =>
  call('delete', eventId, '/waitlist', caller).send({ userId });
const read = (eventId, caller) => call('get', eventId, '', caller);
const createEvent = (capacity = 1, fields = {}) =>
  Event.create({
    title: 'Community workshop',
    description: 'Disposable registration fixture',
    type: 'Workshop',
    location: 'Virtual',
    maxAttendees: capacity,
    ...fields,
  });

beforeAll(async () => {
  if (mongoose.connection.readyState !== 0) throw new Error('Expected a fresh database connection');
  mongo = await MongoMemoryServer.create({ instance: { ip: '127.0.0.1' } });
  await mongoose.connect(mongo.getUri('community_event_registration_test'), {
    useNewUrlParser: true,
    useUnifiedTopology: true,
    useFindAndModify: false,
    autoIndex: false,
  });
  participants = await Promise.all(
    ['Ada', 'Grace', 'Katherine', 'Dorothy'].map(async (firstName) => {
      const { insertedId } = await User.collection.insertOne({
        firstName,
        lastName: 'Fixture',
        email: `${firstName.toLowerCase()}@example.test`,
        isActive: true,
      });
      return insertedId.toString();
    }),
  );
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

const auditTrials = [0, 1].flatMap((starting) => [
  { starting, trial: 'sequential' },
  ...Array.from({ length: 10 }, (_, index) => ({ starting, trial: index + 1 })),
]);

test.each(auditTrials)(
  'last seat audit, starting count $starting, trial $trial',
  async ({ starting, trial }) => {
    const capacity = starting + 1;
    const { id } = await createEvent(capacity);
    const [first, second, existing] = participants;
    if (starting) expect((await register(id, existing)).status).toBe(200);

    const results =
      trial === 'sequential'
        ? [await register(id, first), await register(id, second)]
        : await Promise.all([register(id, first), register(id, second)]);
    const saved = await Event.collection.findOne({ _id: new mongoose.Types.ObjectId(id) });
    const fresh = await read(id, first);
    const http = results.map(({ status }) => status);
    const passed =
      [...http].sort().join(',') === '200,400' &&
      saved.resources.length === capacity &&
      saved.currentAttendees === capacity &&
      fresh.status === 200 &&
      fresh.body.currentAttendees === capacity &&
      fresh.body.resources.length === capacity;

    if (process.env.HGN_EVENT_AUDIT) {
      console.log(
        JSON.stringify({
          trial,
          starting,
          capacity,
          http,
          savedRegistrations: saved.resources.length,
          savedCount: saved.currentAttendees,
          fresh: {
            http: fresh.status,
            registrations: fresh.body.resources.length,
            count: fresh.body.currentAttendees,
            availableSeats: fresh.body.availableSeats,
          },
          passed,
        }),
      );
    }
    expect(passed).toBe(true);
    expect(results.find(({ status }) => status === 400).body.error).toBe('Event is full');
  },
);

test('registration validates event, participant and ownership and persists retries exactly once', async () => {
  const [first, other] = participants;
  const invalid = await register('bad-id', first);
  expect(invalid.status).toBe(400);
  expect((await register(new mongoose.Types.ObjectId().toString(), first)).status).toBe(404);
  const { id } = await createEvent(3);
  expect((await request(app).post(`/api/events/${id}/register`)).status).toBe(401);
  expect((await register(id, first, other)).status).toBe(403);
  expect((await register(id, new mongoose.Types.ObjectId().toString())).status).toBe(403);
  const responses = await Promise.all([register(id, first), register(id, first)]);
  expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
  expect((await register(id, first)).status).toBe(409);
  const state = await read(id, first);
  expect(state.body).toMatchObject({
    currentAttendees: 1,
    availableSeats: 2,
    isRegistered: true,
    resources: [{ name: 'Ada Fixture' }],
  });
  const closed = await createEvent(1, { isActive: false });
  expect((await register(closed.id, first)).status).toBe(400);
});

test.each(['delete registration', 'post leave'])(
  '%s removes the caller registration, releases one seat and protects other accounts',
  async (route) => {
    const [first, other] = participants;
    const { id } = await createEvent(2);
    await register(id, first);
    await register(id, other);
    const send = (caller, userId = caller) =>
      route === 'post leave'
        ? call('post', id, '/leave', caller).send({ userId })
        : cancel(id, caller, userId);
    expect((await send(first, other)).status).toBe(403);
    const results = await Promise.all([send(first), send(first)]);
    expect(results.map(({ status }) => status).sort()).toEqual([200, 404]);
    const saved = await Event.findById(id).lean();
    expect(saved.resources.map(({ userID }) => String(userID))).toEqual([other]);
    expect(saved.currentAttendees).toBe(1);
    expect((await read(id, first)).body).toMatchObject({
      isRegistered: false,
      availableSeats: 1,
      currentAttendees: 1,
    });
  },
);

test('legacy leave without an identity in the body cancels the signed-in participant', async () => {
  const [first, other] = participants;
  const { id } = await createEvent(2);
  await register(id, first);
  await register(id, other);
  expect((await call('post', id, '/leave', first)).status).toBe(200);
  const saved = await Event.findById(id).lean();
  expect(saved.currentAttendees).toBe(1);
  expect(saved.resources.map(({ userID }) => String(userID))).toEqual([other]);
});

test('legacy events with missing versions or mismatched counts reconcile on cancellation', async () => {
  const [first, second, third, fourth] = participants;
  const event = await createEvent(2, {
    currentAttendees: 1,
    resources: [
      { name: 'Ada Fixture', userID: first },
      { name: 'Grace Fixture', userID: second },
    ],
    // Older events could record the same participant as confirmed and queued.
    waitlist: [{ userId: first }, { userId: third }, { userId: third }, { userId: fourth }],
  });
  await Event.collection.updateOne({ _id: event._id }, { $unset: { __v: '' } });
  expect((await read(event.id, first)).body.availableSeats).toBe(0);
  expect((await cancel(event.id, first)).status).toBe(200);
  const saved = await Event.findById(event.id).lean();
  expect(saved.currentAttendees).toBe(2);
  expect(saved.resources.map(({ userID }) => String(userID))).toEqual([second, third]);
  expect(saved.waitlist.map(({ userId }) => String(userId))).toEqual([fourth]);
});

test('waitlist position persists, protects ownership and changes when a participant leaves', async () => {
  const [first, second, third] = participants;
  const { id } = await createEvent();
  expect((await join(id, second)).status).toBe(400);
  await register(id, first);
  expect((await join(id, first)).status).toBe(400);
  expect((await join(id, second, third)).status).toBe(403);
  const duplicate = await Promise.all([join(id, second), join(id, second)]);
  expect(duplicate.map(({ status }) => status).sort()).toEqual([200, 400]);
  expect((await join(id, third)).body.position).toBe(2);
  expect((await read(id, third)).body.userWaitlistPosition).toBe(2);
  const list = await request(app).get('/api/events').set('Authorization', authorization(third));
  expect(list.body.events.find((event) => event._id === id).userWaitlistPosition).toBe(2);
  expect((await leaveQueue(id, second, third)).status).toBe(403);
  expect((await leaveQueue(id, second)).status).toBe(200);
  expect((await leaveQueue(id, second)).status).toBe(400);
  expect((await read(id, third)).body.userWaitlistPosition).toBe(1);
});

test.each(['delete registration', 'post leave'])(
  '%s promotes the first eligible queued participant while competing operations cannot take the seat',
  async (route) => {
    const [first, second, third, fourth] = participants;
    const { id } = await createEvent();
    await register(id, first);
    await join(id, second);
    await join(id, third);
    await join(id, fourth);
    await User.updateOne({ _id: second }, { isActive: false });
    try {
      const [cancellation, attempt] = await Promise.all([
        route === 'post leave' ? call('post', id, '/leave', first) : cancel(id, first),
        register(id, fourth),
      ]);
      expect(cancellation.status).toBe(200);
      expect(attempt.status).toBe(400);
      const saved = await Event.findById(id).lean();
      expect(saved.currentAttendees).toBe(1);
      expect(saved.resources.map(({ userID }) => String(userID))).toEqual([third]);
      expect(saved.waitlist.map(({ userId }) => String(userId))).toEqual([fourth]);
      expect((await read(id, third)).body).toMatchObject({
        isRegistered: true,
        availableSeats: 0,
        userWaitlistPosition: null,
      });
      expect((await read(id, fourth)).body.userWaitlistPosition).toBe(1);
    } finally {
      await User.updateOne({ _id: second }, { isActive: true });
    }
  },
);
