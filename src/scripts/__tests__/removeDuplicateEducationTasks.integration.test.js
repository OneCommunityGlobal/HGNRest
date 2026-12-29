const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { deleteDuplicates, findDuplicates } = require('../removeDuplicateEducationTasks');

// Runs the real queries against a throwaway in-memory database, never a shared one.
describe('duplicate education task cleanup on a real database', () => {
  let mongo;
  let db;
  const student = new mongoose.Types.ObjectId();
  const otherStudent = new mongoose.Types.ObjectId();
  const plan = new mongoose.Types.ObjectId();
  const atom = new mongoose.Types.ObjectId();
  const subTask = new mongoose.Types.ObjectId();
  let nextDay = 1;

  const task = (fields = {}) => {
    nextDay += 1;
    return {
      _id: new mongoose.Types.ObjectId(),
      studentId: student,
      lessonPlanId: plan,
      name: 'Essay 1',
      type: 'write',
      status: 'Assigned',
      createdAt: new Date(Date.UTC(2025, 9, nextDay)),
      ...fields,
    };
  };
  const ids = (tasks) => tasks.map((t) => String(t._id)).sort();

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create({
      instance: { ip: '127.0.0.1', dbName: 'duplicate_tasks_disposable' },
    });
    const uri = mongo.getUri('duplicate_tasks_disposable');
    expect(uri).toMatch(/^mongodb:\/\/127\.0\.0\.1:/);
    await mongoose.connect(uri, { useNewUrlParser: true, useUnifiedTopology: true });
    ({ db } = mongoose.connection);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongo?.stop();
  });

  beforeEach(async () => {
    nextDay = 1;
    await db.collection('educationtasks').deleteMany({});
    await db.collection('intermediatetasks').deleteMany({});
  });

  const insert = (tasks) => db.collection('educationtasks').insertMany(tasks);
  const remaining = async () =>
    ids(
      await db
        .collection('educationtasks')
        .find({}, { projection: { _id: 1 } })
        .toArray(),
    );
  const cleanUp = async () => {
    const summary = await findDuplicates(db);
    const deleted = await deleteDuplicates(db, summary);
    return { summary, deleted };
  };

  test('removes untouched repeats, keeps the oldest, and leaves different tasks alone', async () => {
    const repeat = task({ status: 'assigned', grade: 'pending', loggedHours: 0, uploadUrls: [] });
    const oldest = task();
    const newer = task();
    const different = [
      task({ name: 'Essay 2' }),
      task({ type: 'read' }),
      task({ studentId: otherStudent }),
      task({ atomIds: [atom] }),
      task({ subTaskId: subTask }),
    ];
    // The first task was created last, so the "oldest" copy is not just the first one.
    repeat.createdAt = new Date(Date.UTC(2025, 11, 1));
    await insert([repeat, oldest, newer, ...different]);

    const { summary, deleted } = await cleanUp();

    expect(summary.groups).toHaveLength(1);
    expect(summary.toDelete).toBe(2);
    expect(deleted).toBe(2);
    expect(await remaining()).toEqual(ids([oldest, ...different]));
  });

  test('treats a missing subtask and a null subtask as the same task', async () => {
    const first = task();
    await insert([first, task({ subTaskId: null }), task({ atomIds: null })]);

    const { deleted } = await cleanUp();

    expect(deleted).toBe(2);
    expect(await remaining()).toEqual(ids([first]));
  });

  test('uses the id time to find the oldest copy when createdAt is missing', async () => {
    const older = task({ _id: new mongoose.Types.ObjectId('650000000000000000000000') });
    const newer = task({ _id: new mongoose.Types.ObjectId('660000000000000000000000') });
    delete older.createdAt;
    delete newer.createdAt;
    await insert([newer, older]);

    await cleanUp();

    expect(await remaining()).toEqual(ids([older]));
  });

  test('keeps every copy with progress and removes all untouched copies of it', async () => {
    const worked = [
      task({ status: 'graded' }),
      task({ submission: 'My essay' }),
      task({ submissionStatus: 'Submitted' }),
      task({ uploadUrls: ['https://files/1'] }),
      task({ marks: 0 }),
      task({ loggedHours: 1 }),
      task({ feedback: 'Nice' }),
      task({ grade: 'B' }),
      task({ completedAt: new Date() }),
    ];
    await insert([...worked, task(), task({ submission: '' })]);

    const { summary, deleted } = await cleanUp();

    expect(summary.toDelete).toBe(2);
    expect(deleted).toBe(2);
    expect(await remaining()).toEqual(ids(worked));
  });

  test('never deletes a task an intermediate task points to', async () => {
    const copies = [task(), task(), task()];
    await insert(copies);
    await db.collection('intermediatetasks').insertOne({ parent_task_id: copies[2]._id });

    const { summary } = await cleanUp();

    // The protected copy stays, so the other two can both go.
    expect(summary.toDelete).toBe(2);
    expect(await remaining()).toEqual(ids([copies[2]]));
  });

  test('skips a task that got progress after the scan', async () => {
    const copies = [task(), task(), task()];
    await insert(copies);
    const summary = await findDuplicates(db);
    await db
      .collection('educationtasks')
      .updateOne({ _id: copies[1]._id }, { $set: { status: 'in_progress' } });

    expect(await deleteDuplicates(db, summary)).toBe(1);
    expect(await remaining()).toEqual(ids([copies[0], copies[1]]));
  });

  test('finds nothing when there are no repeats', async () => {
    await insert([task(), task({ name: 'Essay 2' })]);
    const summary = await findDuplicates(db);
    expect(summary.groups).toEqual([]);
    expect(summary.toDelete).toBe(0);
  });
});
