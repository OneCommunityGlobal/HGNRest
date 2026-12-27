const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
// eslint-disable-next-line import/no-extraneous-dependencies
const { MongoMemoryServer } = require('mongodb-memory-server');
const router = require('../../routes/educationPortal/badgeSystemRouter');
const Badge = require('../../models/educationPortal/badgeModel');
const StudentBadge = require('../../models/educationPortal/studentBadgesModel');

// Only the population target is minimal. Router, validators, controller, service,
// badge models and MongoDB are real; global application authentication is not mounted.
const User =
  mongoose.models.userProfile ||
  mongoose.model(
    'userProfile',
    new mongoose.Schema({ firstname: String, lastname: String }),
    'users',
  );
const app = express();
app.use(express.json());
app.use('/api', router);
let server;
let student;
let teacher;
const badgeData = (overrides = {}) => ({
  name: 'First Lesson',
  description: 'Completed the first lesson',
  image_url: 'https://example.com/badge.png',
  points: 10,
  ...overrides,
});
const newId = () => new mongoose.Types.ObjectId().toString();
const createBadge = async (overrides = {}) => {
  const response = await request(app).post('/api/badges').send(badgeData(overrides)).expect(201);
  return response.body.data;
};
const awardBadge = (badgeId, overrides = {}) =>
  request(app)
    .post('/api/badges/award')
    .send({
      student_id: student.id,
      badge_id: badgeId,
      requestor: { requestorId: teacher.id },
      ...overrides,
    });

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('badge_controller_tests'), {
    useNewUrlParser: true,
    useUnifiedTopology: true,
    useFindAndModify: false,
  });
  await Promise.all([Badge.init(), StudentBadge.init(), User.init()]);
});
afterAll(async () => {
  await mongoose.disconnect();
  if (server) await server.stop();
});
beforeEach(async () => {
  await Promise.all([Badge.deleteMany({}), StudentBadge.deleteMany({}), User.deleteMany({})]);
  student = await User.create({ firstname: 'Test', lastname: 'Student' });
  teacher = await User.create({ firstname: 'Test', lastname: 'Teacher' });
});

describe('badge HTTP endpoints with an isolated MongoDB database', () => {
  test('creates, reads and partially updates a persisted badge while ignoring unknown fields', async () => {
    const badge = await createBadge();
    expect((await Badge.findById(badge._id).lean()).name).toBe('First Lesson');
    const read = await request(app)
      .post('/api/badges/get')
      .send({ badge_id: badge._id })
      .expect(200);
    expect(read.body).toMatchObject({ success: true, data: { _id: badge._id, points: 10 } });
    await request(app)
      .put('/api/badges')
      .send({ badge_id: badge._id, points: 0, ranking: 3, unknown: true })
      .expect(200);
    const stored = await Badge.findById(badge._id).lean();
    expect(stored).toMatchObject({ points: 0, ranking: 3, name: 'First Lesson' });
    expect(stored.unknown).toBeUndefined();
  });

  test('filters, orders and paginates real badge records', async () => {
    await createBadge({ name: 'Second Rank', ranking: 2 });
    await createBadge({ name: 'First Rank', ranking: 1 });
    await createBadge({ name: 'Capstone', category: 'capstone' });
    const response = await request(app)
      .get('/api/badges')
      .query({ category: 'achievement', page: 2, limit: 1 })
      .expect(200);
    expect(response.body.badges.map((badge) => badge.name)).toEqual(['Second Rank']);
    expect(response.body.pagination).toEqual({ page: 2, limit: 1, total: 2, pages: 2 });
  });

  test('soft-deletes a badge, retains its data, and exposes it through the inactive filter', async () => {
    const badge = await createBadge();
    await request(app).post('/api/badges/delete').send({ badge_id: badge._id }).expect(200);
    expect((await Badge.findById(badge._id).lean()).is_active).toBe(false);
    const active = await request(app).get('/api/badges').expect(200);
    expect(active.body.badges).toEqual([]);
    const inactive = await request(app).get('/api/badges').query({ is_active: false }).expect(200);
    expect(inactive.body.badges.map((item) => item._id)).toEqual([badge._id]);
  });

  test.each([
    [{ name: '!' }, 'name'],
    [{ description: 'short' }, 'description'],
    [{ image_url: 'invalid' }, 'image_url'],
    [{ points: -1 }, 'points'],
    [{ category: 'invalid' }, 'category'],
  ])('rejects invalid badge creation (%j) without saving', async (overrides, field) => {
    const response = await request(app).post('/api/badges').send(badgeData(overrides)).expect(400);
    expect(response.body).toMatchObject({ success: false, message: 'Validation failed' });
    expect(response.body.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ field })]),
    );
    expect(await Badge.countDocuments()).toBe(0);
  });

  test('rejects invalid query pagination at the real middleware boundary', async () => {
    await request(app).get('/api/badges').query({ page: 0, limit: 101 }).expect(400);
    expect(await Badge.countDocuments()).toBe(0);
  });

  test('returns missing-ID validation and not-found responses through the router', async () => {
    await request(app).post('/api/badges/get').send({}).expect(400);
    const missing = await request(app)
      .post('/api/badges/get')
      .send({ badge_id: newId() })
      .expect(404);
    expect(missing.body.message).toBe('Badge not found');
    await request(app).put('/api/badges').send({ badge_id: newId(), points: 5 }).expect(404);
    await request(app).post('/api/badges/delete').send({ badge_id: newId() }).expect(404);
  });

  test('supports query-based badge lookup when no body ID is provided', async () => {
    const badge = await createBadge();
    const response = await request(app)
      .post('/api/badges/get')
      .query({ badge_id: badge._id })
      .send({})
      .expect(200);
    expect(response.body.data._id).toBe(badge._id);
  });

  test('awards, lists populated records and filters by reason through real endpoints', async () => {
    const badge = await createBadge();
    const awarded = await awardBadge(badge._id, {
      reason: 'milestone',
      metadata: { lesson: 'one' },
    }).expect(201);
    const stored = await StudentBadge.findById(awarded.body.data._id).lean();
    expect(stored.student_id.toString()).toBe(student.id);
    expect(stored.awarded_by.toString()).toBe(teacher.id);
    expect(stored).toMatchObject({ reason: 'milestone', metadata: { lesson: 'one' } });
    const listed = await request(app)
      .get('/api/student/badges')
      .set('userid', student.id)
      .expect(200);
    expect(listed.body.badges[0].badge_id.name).toBe('First Lesson');
    expect(listed.body.badges[0].awarded_by.firstname).toBe('Test');
    const filtered = await request(app)
      .post('/api/student/badges/reason')
      .set('userid', student.id)
      .send({ reason: 'milestone' })
      .expect(200);
    expect(filtered.body.pagination.total).toBe(1);
    const other = await request(app)
      .post('/api/student/badges/reason')
      .set('userid', student.id)
      .send({ reason: 'lesson_completion' })
      .expect(200);
    expect(other.body.badges).toEqual([]);
  });

  test('rejects awards of missing or inactive badges without creating assignments', async () => {
    await awardBadge(newId()).expect(404);
    const badge = await createBadge();
    await request(app).post('/api/badges/delete').send({ badge_id: badge._id }).expect(200);
    await awardBadge(badge._id).expect(404);
    expect(await StudentBadge.countDocuments()).toBe(0);
  });

  test('revokes an award, preserves history and permits re-awarding', async () => {
    const badge = await createBadge();
    const award = await awardBadge(badge._id).expect(201);
    await request(app)
      .post('/api/badges/revoke')
      .send({ student_badge_id: award.body.data._id, revoke_reason: 'Assigned in error' })
      .expect(200);
    const stored = await StudentBadge.findById(award.body.data._id).lean();
    expect(stored).toMatchObject({ is_revoked: true, revoke_reason: 'Assigned in error' });
    expect(stored.revoked_at).toBeInstanceOf(Date);
    const listed = await request(app)
      .get('/api/student/badges')
      .set('userid', student.id)
      .expect(200);
    expect(listed.body.badges).toEqual([]);
    await awardBadge(badge._id).expect(201);
    expect(await StudentBadge.countDocuments()).toBe(2);
  });

  test('returns real leaderboard totals and excludes revoked awards', async () => {
    const first = await createBadge();
    const second = await createBadge({ name: 'Capstone', points: 30, category: 'capstone' });
    const revoked = await awardBadge(first._id).expect(201);
    await awardBadge(second._id).expect(201);
    await request(app)
      .post('/api/badges/revoke')
      .send({ student_badge_id: revoked.body.data._id })
      .expect(200);
    const response = await request(app)
      .get('/api/badges/leaderboard')
      .query({ category: 'capstone', limit: 1 })
      .expect(200);
    expect(response.body.data).toHaveLength(1);
    expect(response.body.data[0]).toMatchObject({
      student_id: student.id,
      totalPoints: 30,
      badgeCount: 1,
    });
  });

  test('keeps successful awards when a bulk request contains a missing badge', async () => {
    const badge = await createBadge();
    const response = await request(app)
      .post('/api/badges/award/bulk')
      .send({
        awards: [
          { studentId: student.id, badgeId: badge._id },
          { studentId: teacher.id, badgeId: newId() },
        ],
        requestor: { requestorId: teacher.id },
      })
      .expect(200);
    expect(response.body.data.successful).toHaveLength(1);
    expect(response.body.data.failed).toHaveLength(1);
    expect(response.body.data.failed[0].error).toBe('Badge not found or inactive');
    expect(await StudentBadge.countDocuments()).toBe(1);
    expect((await StudentBadge.findOne().lean()).awarded_by.toString()).toBe(teacher.id);
  });

  test('returns empty statistics for a student without awards', async () => {
    const response = await request(app)
      .get('/api/student/badges/stats')
      .set('userid', student.id)
      .expect(200);
    expect(response.body).toEqual({
      success: true,
      data: { totalBadges: 0, totalPoints: 0, byCategory: [] },
    });
  });

  test.each(['/api/student/badges', '/api/student/badges/stats'])(
    'requires the user header at %s',
    async (path) => {
      const response = await request(app).get(path).expect(400);
      expect(response.body.success).toBe(false);
      expect(response.body.message).toContain('Student ID is required');
    },
  );
});
