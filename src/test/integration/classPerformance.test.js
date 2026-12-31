const mongoose = require('mongoose');
const request = require('supertest');
const express = require('express');
// eslint-disable-next-line import/no-extraneous-dependencies
const { MongoMemoryServer } = require('mongodb-memory-server');
const router = require('../../routes/educatorGroupRoutes');
const Group = require('../../models/studentGroup');
const Member = require('../../models/studentGroupMember');
const Task = require('../../models/educationTask');
const User = require('../../models/userProfile');

let server;
const educator = new mongoose.Types.ObjectId();
const group = new mongoose.Types.ObjectId();
const student = new mongoose.Types.ObjectId();
const other = new mongoose.Types.ObjectId();
const url = `/groups/${group}/performance`;
const app = express();
app.use((req, res, next) => {
  req.body = { requestor: { role: req.get('role'), requestorId: req.get('educator') } };
  next();
});
app.use(router);
const getPerformance = (role = 'Educator', owner = educator) =>
  request(app).get(url).set('role', role).set('educator', String(owner));

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri(), { useNewUrlParser: true, useUnifiedTopology: true });
  await Group.create({ _id: group, educator_id: educator, name: 'Science' });
  await User.collection.insertOne({ _id: student, firstName: 'Sam', lastName: 'Lee' });
  await Member.insertMany([
    { group_id: group, student_id: student },
    { group_id: group, student_id: new mongoose.Types.ObjectId() },
  ]);
});

afterAll(async () => {
  await mongoose.disconnect();
  if (server) await server.stop();
});

beforeEach(async () => {
  await Task.deleteMany({});
});

test('limits the report to the owning educator and authorized roles', async () => {
  await getPerformance('student').expect(403);
  await getPerformance('Educator', other).expect(403);
  await request(app)
    .get('/groups/invalid/performance')
    .set('role', 'Educator')
    .set('educator', String(educator))
    .expect(400);
});

test('returns no flags or invented percentages without tasks', async () => {
  const { body } = await getPerformance('Administrator').expect(200);
  expect(body).toEqual({ students: [], metrics: { classAverage: null, completionRate: null } });
});

test('counts overdue work and preserves the lowest score even when the average is high', async () => {
  const past = new Date('2020-01-01');
  await Task.collection.insertMany([
    { studentId: student, status: 'Graded', dueAt: past, marks: 9, maxMarks: 10 },
    { studentId: String(student), status: 'completed', dueAt: past, grade: 'A' },
    { studentId: student, status: 'assigned', dueDate: past, grade: 'pending' },
    { studentId: student, status: 'in_progress', dueAt: past, marks: 1, maxMarks: 2 },
    { studentId: student, status: 'assigned', dueAt: past, submissionStatus: 'Submitted' },
    { studentId: student, status: 'assigned', dueAt: new Date('2099-01-01') },
    { studentId: other, status: 'assigned', dueAt: past, marks: 0, maxMarks: 10 },
  ]);
  const { body } = await getPerformance().expect(200);
  expect(body.students).toEqual([
    {
      id: String(student),
      name: 'Sam Lee',
      completionRate: (2 / 6) * 100,
      overdue: 2,
      lowestScore: 50,
    },
  ]);
  expect(body.metrics).toEqual({ classAverage: 78, completionRate: 33 });
});

test('distinguishes missing grades and due dates from a real zero score', async () => {
  await Task.collection.insertOne({ studentId: student, status: 'completed', maxMarks: 0 });
  const { body } = await getPerformance().expect(200);
  expect(body.students[0]).toMatchObject({ overdue: 0, lowestScore: null, completionRate: 100 });
  await Task.collection.insertOne({ studentId: student, status: 'graded', marks: 0, maxMarks: 10 });
  const updated = await getPerformance().expect(200);
  expect(updated.body.students[0].lowestScore).toBe(0);
});
