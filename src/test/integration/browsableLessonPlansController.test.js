const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const Lesson = require('../../models/educationPortal/browsableLessonPlanModel');
const createRouter = require('../../routes/educationPortal/browsableLessonPlanRouter');

// Match the production saved-interest reference structure without account/cache hooks.
const User = mongoose.model(
  'userProfile',
  new mongoose.Schema({
    firstName: String,
    lastName: String,
    email: String,
    profilePic: String,
    educationProfiles: {
      student: {
        savedInterests: [{ type: mongoose.Schema.Types.ObjectId, ref: 'BrowsableLessonPlan' }],
      },
    },
  }),
  'lesson_test_users',
);
const app = express();
app.use(express.json());
app.use('/api', createRouter(Lesson, User));
const NATIVE_INDEX = 'title_text_description_text_content_text_tags_text_subjects_text';
const EXPECTED_INDEX = 'title_text_description_text_content_text_tags_text';
let server;
let author;
let student;
let lessons;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('browsable_lesson_controller_tests'), {
    useNewUrlParser: true,
    useUnifiedTopology: true,
  });
  await Promise.all([Lesson.init(), User.init()]);
});
afterAll(async () => {
  await mongoose.disconnect();
  if (server) await server.stop();
});
beforeEach(async () => {
  await Promise.all([Lesson.deleteMany({}), User.deleteMany({})]);
  author = await User.create({
    firstName: 'Test',
    lastName: 'Teacher',
    email: 'teacher@example.test',
    profilePic: 'teacher.png',
  });
  student = await User.create({ firstName: 'Test', lastName: 'Student' });
  lessons = await Lesson.create([
    {
      title: 'Fractions',
      description: 'Divide a pizza',
      subjects: ['math'],
      difficulty: 'beginner',
      tags: ['numbers', 'food'],
      content: 'Private full fractions content',
      featured: true,
      author: author._id,
    },
    {
      title: 'Solar energy',
      description: 'Explore sunlight',
      subjects: ['science'],
      difficulty: 'intermediate',
      tags: ['energy'],
      content: 'Full solar lesson',
      author: author._id,
    },
    {
      title: 'Advanced algebra',
      description: 'Solve equations',
      subjects: ['math'],
      difficulty: 'advanced',
      tags: ['numbers'],
      content: 'Full algebra lesson',
      featured: true,
      author: author._id,
    },
  ]);
  // Raw updates make timestamp boundaries deterministic (Mongoose owns timestamps).
  await Lesson.collection.updateOne(
    { _id: lessons[0]._id },
    { $set: { createdAt: new Date('2026-01-01T00:00:00Z') } },
  );
  await Lesson.collection.updateOne(
    { _id: lessons[1]._id },
    { $set: { createdAt: new Date('2026-02-01T00:00:00Z') } },
  );
  await Lesson.collection.updateOne(
    { _id: lessons[2]._id },
    { $set: { createdAt: new Date('2026-03-01T00:00:00Z') } },
  );
});
const titles = (res) => res.body.data.map((lesson) => lesson.title);
const list = (query = {}) => request(app).get('/api/lesson-plans').query(query);
const save = (lessonId = lessons[0].id, studentId = student.id) =>
  request(app).post('/api/student/saved-interests').send({ studentId, lessonPlanId: lessonId });

describe('lesson plan routes with real MongoDB queries', () => {
  test('lists newest first, excludes content and populates authors', async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(titles(res)).toEqual(['Advanced algebra', 'Solar energy', 'Fractions']);
    expect(
      res.body.data.every((lesson) => !Object.prototype.hasOwnProperty.call(lesson, 'content')),
    ).toBe(true);
    expect(res.body.data[0].author).toEqual({
      _id: author.id,
      firstName: 'Test',
      lastName: 'Teacher',
      profilePic: 'teacher.png',
    });
    expect(res.body.meta).toMatchObject({
      page: 1,
      pageSize: 20,
      total: 3,
      totalPages: 1,
      availableFilters: {
        subjects: ['math', 'science'],
        difficulties: ['advanced', 'beginner', 'intermediate'],
        tags: ['energy', 'food', 'numbers'],
      },
    });
  });
  test('combines subject, tag, difficulty and featured filters and returns matching facets', async () => {
    const res = await list({
      subjects: 'MATH',
      tags: 'NUMBERS',
      difficulty: 'beginner,intermediate',
      featured: 'true',
    });
    expect(res.status).toBe(200);
    expect(titles(res)).toEqual(['Fractions']);
    expect(res.body.meta.total).toBe(1);
    expect(res.body.meta.availableFilters).toEqual({
      subjects: ['math'],
      difficulties: ['beginner'],
      tags: ['food', 'numbers'],
    });
  });
  test('supports singular filters and array query parameters', async () => {
    expect(titles(await list({ subject: 'science', tag: 'energy' }))).toEqual(['Solar energy']);
    expect(
      titles(
        await list({ subjects: ['math', 'science'], difficulty: ['beginner', 'intermediate'] }),
      ),
    ).toEqual(['Solar energy', 'Fractions']);
  });
  test('sorts and paginates with total counts independent of page size', async () => {
    const res = await list({ sortBy: 'title', sortDir: 'asc', page: 2, size: 1 });
    expect(titles(res)).toEqual(['Fractions']);
    expect(res.body.meta).toMatchObject({ total: 3, totalPages: 3, page: 2, pageSize: 1 });
    expect((await list({ page: 9, size: 2 })).body.data).toEqual([]);
  });
  test('includes both timestamp boundaries and excludes lessons outside them', async () => {
    const res = await list({ dateFrom: '2026-01-01T00:00:00Z', dateTo: '2026-02-01T00:00:00Z' });
    expect(titles(res)).toEqual(['Solar energy', 'Fractions']);
    expect(res.body.meta.total).toBe(2);
  });
  test('filters list and total by an author with an ObjectId query string', async () => {
    const other = await User.create({ firstName: 'Other', lastName: 'Teacher' });
    await Lesson.create({ title: 'Other author', author: other._id });
    const res = await list({ author: other.id });
    expect(res.status).toBe(200);
    expect(titles(res)).toEqual(['Other author']);
    expect(res.body.meta.total).toBe(1);
  });
  test('returns empty metadata for no matching lessons', async () => {
    const res = await list({ subjects: 'history' });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
    expect(res.body.meta).toMatchObject({
      total: 0,
      totalPages: 0,
      availableFilters: { subjects: [], difficulties: [], tags: [] },
    });
  });
  test('uses escaped literal search with the native model index present', async () => {
    // The production schema includes subjects in its index name; the controller
    // checks a different name, so the current schema takes its regex fallback.
    expect(await Lesson.collection.indexExists(NATIVE_INDEX)).toBe(true);
    expect(await Lesson.collection.indexExists(EXPECTED_INDEX)).toBe(false);
    await Lesson.create({ title: 'Math (A+B)', subjects: ['math'], content: 'literal example' });
    const res = await list({ search: '(A+B)' });
    expect(res.status).toBe(200);
    expect(titles(res)).toEqual(['Math (A+B)']);
    expect(titles(await list({ search: 'sunlight' }))).toEqual(['Solar energy']);
    expect(titles(await list({ search: 'Private full fractions' }))).toEqual(['Fractions']);
    expect(titles(await list({ search: 'science' }))).toEqual(['Solar energy']);
  });
  test('runs actual MongoDB text search when the expected named index is installed', async () => {
    await Lesson.collection.dropIndex(NATIVE_INDEX);
    try {
      await Lesson.collection.createIndex(
        { title: 'text', description: 'text', content: 'text', tags: 'text' },
        { name: EXPECTED_INDEX },
      );
      const res = await list({ search: 'solar', sortBy: 'title', sortDir: 'asc' });
      expect(res.status).toBe(200);
      expect(titles(res)).toEqual(['Solar energy']);
      expect(res.body.meta.total).toBe(1);
      expect(res.body.meta.availableFilters.subjects).toEqual(['science']);
    } finally {
      if (await Lesson.collection.indexExists(EXPECTED_INDEX))
        await Lesson.collection.dropIndex(EXPECTED_INDEX);
      await Lesson.collection.createIndex(
        { title: 'text', description: 'text', content: 'text', tags: 'text', subjects: 'text' },
        { name: NATIVE_INDEX },
      );
    }
  });
  test('detail endpoint persists view counts and includes full content and author email', async () => {
    const first = await request(app).get(`/api/lesson-plans/${lessons[0].id}`);
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({
      title: 'Fractions',
      views: 1,
      content: 'Private full fractions content',
      author: { email: 'teacher@example.test' },
    });
    const second = await request(app).get(`/api/lesson-plans/${lessons[0].id}`);
    expect(second.body.data.views).toBe(2);
    expect((await Lesson.findById(lessons[0]._id).lean()).views).toBe(2);
  });
  test('rejects malformed and unknown detail IDs', async () => {
    expect((await request(app).get('/api/lesson-plans/invalid')).status).toBe(400);
    expect(
      (await request(app).get(`/api/lesson-plans/${new mongoose.Types.ObjectId()}`)).status,
    ).toBe(404);
  });
});

describe('student saved-interest routes with persistent references', () => {
  test('saves, lists, checks and removes an interest across the real routes', async () => {
    const saved = await save();
    expect(saved.status).toBe(200);
    expect(saved.body.data[0]).toMatchObject({
      _id: lessons[0].id,
      title: 'Fractions',
      author: { firstName: 'Test', lastName: 'Teacher' },
    });
    expect(saved.body.data[0].content).toBeUndefined();
    expect((await Lesson.findById(lessons[0]._id).lean()).savedCount).toBe(1);
    expect(
      (await User.findById(student._id).lean()).educationProfiles.student.savedInterests.map(
        String,
      ),
    ).toEqual([lessons[0].id]);
    const listed = await request(app)
      .get('/api/student/saved-interests')
      .set('studentid', student.id);
    expect(listed.status).toBe(200);
    expect(listed.body.meta).toEqual({ studentName: 'Test Student', count: 1 });
    expect(listed.body.data[0].author.profilePic).toBe('teacher.png');
    const check = await request(app)
      .get('/api/student/saved-interests/check')
      .query({ studentId: student.id, lessonPlanId: lessons[0].id });
    expect(check.status).toBe(200);
    expect(check.body).toEqual({ success: true, isSaved: true });
    const removed = await request(app)
      .delete(`/api/student/saved-interests/${lessons[0].id}`)
      .query({ studentId: student.id });
    expect(removed.status).toBe(200);
    expect(removed.body.data).toEqual([]);
    expect((await Lesson.findById(lessons[0]._id).lean()).savedCount).toBe(0);
    expect(
      (await User.findById(student._id).lean()).educationProfiles.student.savedInterests,
    ).toEqual([]);
    expect(
      (
        await request(app)
          .get('/api/student/saved-interests/check')
          .query({ studentId: student.id, lessonPlanId: lessons[0].id })
      ).body.isSaved,
    ).toBe(false);
  });
  test('deduplicates persistent saved references when a save is retried', async () => {
    await save();
    const res = await save();
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(
      (await User.findById(student._id).lean()).educationProfiles.student.savedInterests,
    ).toHaveLength(1);
    // Counter idempotency is a separately documented existing issue.
  });
  test('supports body student ID for deletion and preserves other saved lessons', async () => {
    await save();
    await save(lessons[1].id);
    const res = await request(app)
      .delete(`/api/student/saved-interests/${lessons[0].id}`)
      .send({ studentId: student.id });
    expect(res.status).toBe(200);
    expect(res.body.data.map((lesson) => lesson._id)).toEqual([lessons[1].id]);
    expect((await Lesson.findById(lessons[1]._id).lean()).savedCount).toBe(1);
  });
  test('lists empty saved interests for a new student via a query parameter', async () => {
    const res = await request(app)
      .get('/api/student/saved-interests')
      .query({ studentId: student.id });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      data: [],
      meta: { studentName: 'Test Student', count: 0 },
    });
  });
  test('rejects a missing lesson without changing the student', async () => {
    const res = await save(new mongoose.Types.ObjectId().toString());
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('Lesson plan not found');
    expect(
      (await User.findById(student._id).lean()).educationProfiles.student.savedInterests,
    ).toEqual([]);
  });
  test('validates missing and malformed input before saving', async () => {
    expect((await request(app).post('/api/student/saved-interests').send({})).status).toBe(400);
    expect((await save(lessons[0].id, 'invalid')).status).toBe(400);
    expect((await Lesson.findById(lessons[0]._id).lean()).savedCount).toBe(0);
  });
  test('returns 404 for an unknown student when listing or checking', async () => {
    const studentId = new mongoose.Types.ObjectId().toString();
    expect(
      (await request(app).get('/api/student/saved-interests').query({ studentId })).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .get('/api/student/saved-interests/check')
          .query({ studentId, lessonPlanId: lessons[0].id })
      ).status,
    ).toBe(404);
  });
});
