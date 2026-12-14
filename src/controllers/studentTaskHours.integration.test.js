const os = require('os');
const mongoose = require('mongoose');
const EducationTask = require('../models/educationTask');

// NODE-7832: newer memory-server drivers need an explicit OS adapter under Jest.
// Keep the real driver and real database; only supply its documented runtime adapter.
// https://jira.mongodb.org/browse/NODE-7832
const memoryServerPath = require.resolve('mongodb-memory-server-core');
const driverPath = require.resolve('mongodb', { paths: [memoryServerPath] });
const driverPackagePath = require.resolve('mongodb/package.json', { paths: [memoryServerPath] });
if (Number.parseFloat(jest.requireActual(driverPackagePath).version) >= 7.6) {
  const driver = jest.requireActual(driverPath);
  class TestMongoClient extends driver.MongoClient {
    constructor(uri, options) {
      super(uri, { ...options, runtimeAdapters: { os } });
    }

    static async connect(uri, options) {
      return new TestMongoClient(uri, options).connect();
    }
  }
  jest.doMock(driverPath, () => ({ ...driver, MongoClient: TestMongoClient }));
}

let server;
let controller;
const studentId = new mongoose.Types.ObjectId();
const lessonPlanId = new mongoose.Types.ObjectId();

/** Invoke the real controller and serialize its JSON response as HTTP would. */
const invoke = async (taskId, hours, method = 'logHours') => {
  let status;
  let body;
  const res = {
    status(code) {
      status = code;
      return this;
    },
    json(value) {
      body = JSON.parse(JSON.stringify(value));
      return this;
    },
  };
  await controller[method](
    {
      user: { requestorId: String(studentId) },
      params: { taskId: String(taskId) },
      body: { hours, loggedAt: '2000-01-01', timeLogEntries: [{ hours: 999 }] },
    },
    res,
  );
  return { status, body };
};

/** Insert only isolated legacy fixtures, bypassing defaults to exercise missing arrays. */
const createLegacyTask = async (overrides = {}) => {
  const task = {
    _id: new mongoose.Types.ObjectId(),
    studentId,
    lessonPlanId,
    name: 'Read chapter one',
    type: 'read',
    status: 'assigned',
    loggedHours: 2,
    suggestedTotalHours: 5,
    atomIds: [],
    ...overrides,
  };
  await EducationTask.collection.insertOne(task);
  return task._id;
};

beforeAll(async () => {
  jest.doMock('../utilities/AzureBlobImages', () => ({ uploadFileToAzureBlobStorage: jest.fn() }));
  controller = require('./studentTaskController')();
  const { MongoMemoryServer } = require('mongodb-memory-server');
  server = await MongoMemoryServer.create({ binary: { version: '7.0.14' } });
  await mongoose.connect(server.getUri(), {
    useNewUrlParser: true,
    useUnifiedTopology: true,
    useFindAndModify: false,
  });
  await mongoose.connection
    .collection('lessonplans')
    .insertOne({ _id: lessonPlanId, title: 'Lesson' });
});

afterAll(async () => {
  await mongoose.disconnect();
  if (server) await server.stop();
});

test('new tasks default to an empty history without changing cumulative hours', () => {
  const task = new EducationTask({ loggedHours: 12 });
  expect(task.timeLogEntries).toHaveLength(0);
  expect(task.loggedHours).toBe(12);
});

test('legacy GET returns an empty history and preserves undated cumulative hours', async () => {
  const id = await createLegacyTask({ loggedHours: 12 });
  const response = await invoke(id, undefined, 'getStudentTasks');
  expect(response.status).toBe(200);
  const tasks = Object.values(response.body.tasks).flatMap((subject) =>
    Object.values(subject.colorLevels).flatMap((color) =>
      Object.values(color.activityGroups).flatMap((group) => group.tasks),
    ),
  );
  expect(tasks.find((task) => task._id === String(id))).toMatchObject({
    loggedHours: 12,
    timeLogEntries: [],
  });
  const stored = await EducationTask.collection.findOne({ _id: id });
  expect(stored.timeLogEntries).toBeUndefined();
  expect(stored.loggedHours).toBe(12);
});

test('records multiple accepted increments with server dates and returns them in GET and POST', async () => {
  const id = await createLegacyTask();
  const before = Date.now();
  const first = await invoke(id, 0.5);
  const second = await invoke(id, 1);
  expect(first.status).toBe(200);
  expect(first.body).toMatchObject({
    message: 'Hours logged successfully',
    loggedHours: 2.5,
    suggestedTotalHours: 5,
    status: 'in_progress',
    canMarkDone: false,
  });
  expect(first.body.timeLogEntries).toHaveLength(1);
  expect(second.status).toBe(200);
  expect(second.body.loggedHours).toBe(3.5);
  expect(second.body.timeLogEntries.map((entry) => entry.hours)).toEqual([0.5, 1]);
  second.body.timeLogEntries.forEach((entry) => {
    expect(Object.keys(entry).sort()).toEqual(['hours', 'loggedAt']);
    expect(Date.parse(entry.loggedAt)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(entry.loggedAt)).toBeLessThanOrEqual(Date.now());
  });
  const stored = await EducationTask.findById(id).lean();
  expect(stored.timeLogEntries[0].loggedAt).toBeInstanceOf(Date);
  expect(stored.loggedHours).toBe(3.5);
  const response = await invoke(id, undefined, 'getStudentTasks');
  const tasks = Object.values(response.body.tasks).flatMap((subject) =>
    Object.values(subject.colorLevels).flatMap((color) =>
      Object.values(color.activityGroups).flatMap((group) => group.tasks),
    ),
  );
  expect(tasks.find((task) => task._id === String(id)).timeLogEntries).toEqual(
    second.body.timeLogEntries,
  );
});

test.each(['read', 'write'])(
  'records only the partial accepted increment for %s, then no entry at the cap',
  async (type) => {
    const id = await createLegacyTask({ type, loggedHours: 4 });
    const partial = await invoke(id, 3);
    expect(partial.status).toBe(200);
    expect(partial.body.loggedHours).toBe(5);
    expect(partial.body.timeLogEntries).toEqual([{ hours: 1, loggedAt: expect.any(String) }]);
    expect(partial.body.canMarkDone).toBe(type === 'read');
    const capped = await invoke(id, 1);
    expect(capped.status).toBe(200);
    expect(capped.body.loggedHours).toBe(5);
    expect(capped.body.timeLogEntries).toEqual(partial.body.timeLogEntries);
    expect(capped.body.status).toBe('in_progress');
  },
);

test('does not reduce historical hours already above the cap or invent dated entries', async () => {
  const id = await createLegacyTask({ loggedHours: 12 });
  const response = await invoke(id, 1);
  expect(response.status).toBe(200);
  expect(response.body.loggedHours).toBe(12);
  expect(response.body.timeLogEntries).toEqual([]);
});

test.each([0, 5])(
  'concurrent requests preserve every accepted increment with target %s',
  async (suggestedTotalHours) => {
    const id = await createLegacyTask({ suggestedTotalHours });
    const responses = await Promise.all(Array.from({ length: 8 }, () => invoke(id, 0.5)));
    expect(responses.map((response) => response.status)).toEqual(Array(8).fill(200));
    const task = await EducationTask.findById(id).lean();
    const accepted = suggestedTotalHours ? 3 : 4;
    expect(task.loggedHours).toBe(2 + accepted);
    expect(task.timeLogEntries).toHaveLength(accepted / 0.5);
    expect(task.timeLogEntries.reduce((sum, entry) => sum + entry.hours, 0)).toBe(accepted);
    expect(
      task.timeLogEntries.every((entry) => entry.hours === 0.5 && entry.loggedAt instanceof Date),
    ).toBe(true);
  },
);
