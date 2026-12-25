jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('mongoose', () => ({
  connect: jest.fn().mockResolvedValue(undefined),
  disconnect: jest.fn().mockResolvedValue(undefined),
  connection: {},
}));
jest.mock('../scriptUtil', () => ({ prompt: jest.fn() }));

const mongoose = require('mongoose');
const { prompt } = require('../scriptUtil');
const {
  DUPLICATE_KEY,
  buildUri,
  copiesToDelete,
  groupFilter,
  keyOf,
  run,
} = require('../removeDuplicateEducationTasks');

const iterable = (items) => ({
  async *[Symbol.asyncIterator]() {
    yield* items;
  },
});

const key = {
  studentId: 's1',
  lessonPlanId: 'p1',
  name: 'Essay',
  type: 'write',
  atomIds: null,
  subTaskId: null,
};

// A stand-in database with one group of three untouched copies.
const fakeDb = ({ groups = [], deletedCount = 0 } = {}) => {
  const educationTasks = {
    find: jest.fn(() => iterable([])),
    aggregate: jest.fn(() => iterable(groups)),
    deleteMany: jest.fn().mockResolvedValue({ deletedCount }),
  };
  const intermediateTasks = { distinct: jest.fn().mockResolvedValue([]) };
  return {
    educationTasks,
    intermediateTasks,
    collection: jest.fn((name) => (name === 'educationtasks' ? educationTasks : intermediateTasks)),
  };
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('copiesToDelete', () => {
  test('keeps one copy when no other copy stays', () => {
    expect(copiesToDelete({ count: 3, keepsAnother: false, protectedCopies: 0 })).toBe(2);
  });

  test('removes every untouched copy when a copy with progress stays', () => {
    expect(copiesToDelete({ count: 3, keepsAnother: true, protectedCopies: 0 })).toBe(3);
  });

  test('never counts protected copies', () => {
    expect(copiesToDelete({ count: 3, keepsAnother: true, protectedCopies: 1 })).toBe(2);
  });
});

describe('the duplicate key', () => {
  test('covers name, type, atoms and subtask so different tasks never merge', () => {
    expect(Object.keys(DUPLICATE_KEY)).toEqual([
      'studentId',
      'lessonPlanId',
      'name',
      'type',
      'atomIds',
      'subTaskId',
    ]);
    expect(DUPLICATE_KEY.subTaskId).toEqual({ $ifNull: ['$subTaskId', null] });
  });

  test('keyOf treats a missing field and null the same, like the Mongo key', () => {
    const base = { studentId: 's', lessonPlanId: 'l', name: 'Essay 1', type: 'write' };
    expect(keyOf(base)).toBe(keyOf({ ...base, subTaskId: null, atomIds: null }));
    expect(keyOf(base)).not.toBe(keyOf({ ...base, name: 'Essay 2' }));
    expect(keyOf(base)).not.toBe(keyOf({ ...base, type: 'read' }));
    expect(keyOf({ ...base, atomIds: ['a'] })).not.toBe(keyOf({ ...base, atomIds: ['b'] }));
    // A list, an empty list, a missing value and the text 'null' are all different keys.
    expect(keyOf({ ...base, atomIds: [] })).not.toBe(keyOf(base));
    expect(keyOf({ ...base, name: 'null' })).not.toBe(keyOf({ ...base, name: null }));
    expect(keyOf({ ...base, atomIds: ['a,b'] })).not.toBe(keyOf({ ...base, atomIds: ['a', 'b'] }));
  });

  test('groupFilter matches every key field, using null for missing ones', () => {
    expect(
      groupFilter({ studentId: 's', lessonPlanId: 'l', name: 'Essay', type: 'write' }),
    ).toEqual({
      studentId: 's',
      lessonPlanId: 'l',
      name: 'Essay',
      type: 'write',
      atomIds: null,
      subTaskId: null,
    });
  });
});

describe('buildUri', () => {
  test('builds the same Atlas URI as the app and encodes credentials', () => {
    process.env.user = 'u';
    process.env.password = 'p@ss';
    process.env.cluster = 'cluster.example.net:27017';
    process.env.dbName = 'db';
    delete process.env.appName;
    expect(buildUri()).toBe(
      'mongodb+srv://u:p%40ss@cluster.example.net/db?retryWrites=true&w=majority&appName=HGNRest',
    );
  });
});

describe('run', () => {
  const groups = [{ _id: key, count: 3, oldest: { id: 'oldest-id' } }];

  test('dry run reports counts and deletes nothing', async () => {
    const db = fakeDb({ groups });
    mongoose.connection.db = db;

    expect(await run([])).toBe(0);

    expect(db.educationTasks.deleteMany).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
    expect(console.log).toHaveBeenCalledWith('Untouched copies that can be deleted: 2');
    expect(mongoose.disconnect).toHaveBeenCalled();
  });

  test('--apply deletes only after the user types yes, keeping the oldest copy', async () => {
    const db = fakeDb({ groups, deletedCount: 2 });
    mongoose.connection.db = db;
    prompt.mockResolvedValue(' YES ');

    expect(await run(['--apply'])).toBe(2);

    expect(prompt).toHaveBeenCalledWith(expect.stringContaining('permanently delete 2'));
    expect(db.educationTasks.deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({
        ...key,
        status: { $in: ['assigned', 'Assigned'] },
        _id: { $nin: ['oldest-id'] },
      }),
    );
  });

  test('--apply stops when the user does not confirm', async () => {
    const db = fakeDb({ groups });
    mongoose.connection.db = db;
    prompt.mockResolvedValue('no');

    expect(await run(['--apply'])).toBe(0);
    expect(db.educationTasks.deleteMany).not.toHaveBeenCalled();
  });

  test('--apply does not ask when there is nothing to delete', async () => {
    mongoose.connection.db = fakeDb({ groups: [{ _id: key, count: 1, oldest: { id: 'x' } }] });

    expect(await run(['--apply'])).toBe(0);
    expect(prompt).not.toHaveBeenCalled();
  });

  test('disconnects even when the scan fails', async () => {
    const db = fakeDb();
    db.intermediateTasks.distinct.mockRejectedValue(new Error('scan failed'));
    mongoose.connection.db = db;

    await expect(run([])).rejects.toThrow('scan failed');
    expect(mongoose.disconnect).toHaveBeenCalled();
  });
});
