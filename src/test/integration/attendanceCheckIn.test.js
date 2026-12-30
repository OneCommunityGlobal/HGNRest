// Jest's CommonJS VM cannot import the driver's OS adapter dynamically; use the same real module.
jest.mock('mongodb-memory-server-core/node_modules/mongodb/lib/runtime_adapters', () => ({
  ...jest.requireActual('mongodb-memory-server-core/node_modules/mongodb/lib/runtime_adapters'),
  resolveRuntimeAdapters: async (options) => ({ os: options.runtimeAdapters?.os ?? require('os') }),
}));

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const AttendanceLog = require('../../models/attendanceLog');
const Event = require('../../models/event');
const { createCheckInCode } = require('../../utilities/attendanceCheckIn');
const attendanceCheckInController = require('../../controllers/attendanceCheckInController');

// Runs the real check-in controller against a disposable database, so the
// AttendanceLog unique indexes are enforced (the unit tests mock the model).
// Regression: only the first registrant used to be able to check in, because
// scanner-created logs collided on the sparse (eventId, participantExternalId)
// index as (eventId, null).
describe('on-site check-in persistence', () => {
  let server;
  let connected = false;
  const controller = attendanceCheckInController();
  const scannerId = new mongoose.Types.ObjectId().toString();
  const registrants = [1, 2, 3].map(() => new mongoose.Types.ObjectId().toString());

  const minutesFromNow = (minutes) => new Date(Date.now() + minutes * 60000).toISOString();

  const scan = (eventId, code) =>
    new Promise((resolve) => {
      const res = {
        statusCode: 0,
        status(code_) {
          this.statusCode = code_;
          return this;
        },
        json(body) {
          resolve({ status: this.statusCode, ...body });
          return this;
        },
      };
      controller.checkInByCode(
        { params: { eventId: String(eventId) }, body: { code }, user: { requestorId: scannerId } },
        res,
      );
    });

  const userCode = (event, userId) =>
    createCheckInCode({ eventId: String(event._id), subjectType: 'u', subjectId: userId });

  const createEvent = () =>
    Event.create({
      title: 'Check-in test event',
      type: 'Workshop',
      location: 'In person',
      description: 'Disposable test event',
      maxAttendees: 10,
      startTime: minutesFromNow(-10),
      endTime: minutesFromNow(60),
      resources: registrants.map((userID, index) => ({ name: `Registrant ${index + 1}`, userID })),
    });

  beforeAll(async () => {
    if (mongoose.connection.readyState !== 0)
      throw new Error('Refusing to reuse an existing database connection');
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri('attendance_check_in_test'), {
      useNewUrlParser: true,
      useUnifiedTopology: true,
      useFindAndModify: false,
      useCreateIndex: true,
    });
    connected = true;
    await Promise.all([AttendanceLog.init(), Event.init()]);
  }, 120000);

  beforeEach(async () => {
    if (!connected) throw new Error('Test database was not initialized');
    await Promise.all([AttendanceLog.deleteMany({}), Event.deleteMany({})]);
  });

  afterAll(async () => {
    try {
      if (connected) await mongoose.disconnect();
    } finally {
      if (server) await server.stop();
    }
  });

  test('checks in every registrant of an event, not just the first', async () => {
    const event = await createEvent();

    const results = [];
    for (const userId of registrants) {
      // eslint-disable-next-line no-await-in-loop
      results.push(await scan(event._id, userCode(event, userId)));
    }

    expect(results.map((r) => r.result)).toEqual(['checked_in', 'checked_in', 'checked_in']);
    const logs = await AttendanceLog.find({ eventId: event._id }).lean();
    expect(logs).toHaveLength(3);
    expect(logs.every((log) => log.status === 'checked_in')).toBe(true);
  });

  test('records a person once when the same code is scanned again', async () => {
    const event = await createEvent();
    const code = userCode(event, registrants[0]);

    const first = await scan(event._id, code);
    const second = await scan(event._id, code);

    expect(first.result).toBe('checked_in');
    expect(second.result).toBe('already_checked_in');
    expect(await AttendanceLog.countDocuments({ eventId: event._id })).toBe(1);
  });

  test('records concurrent scans of the same code once', async () => {
    const event = await createEvent();
    const code = userCode(event, registrants[0]);

    const results = await Promise.all([1, 2, 3, 4].map(() => scan(event._id, code)));

    expect(results.filter((r) => r.result === 'checked_in')).toHaveLength(1);
    expect(results.filter((r) => r.result === 'already_checked_in')).toHaveLength(3);
    expect(await AttendanceLog.countDocuments({ eventId: event._id })).toBe(1);
  });

  test('checks in registrants alongside an external attendee in the same event', async () => {
    const event = await createEvent();
    await AttendanceLog.create({
      eventId: event._id,
      participantExternalId: 'EXT-1',
      participantName: 'Guest 1',
    });

    const results = [];
    for (const userId of registrants.slice(0, 2)) {
      // eslint-disable-next-line no-await-in-loop
      results.push(await scan(event._id, userCode(event, userId)));
    }

    expect(results.map((r) => r.result)).toEqual(['checked_in', 'checked_in']);
    expect(await AttendanceLog.countDocuments({ eventId: event._id })).toBe(3);
  });
});
