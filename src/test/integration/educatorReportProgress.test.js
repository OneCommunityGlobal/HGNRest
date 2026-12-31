// The MongoDB driver's runtime adapter uses a dynamic import unsupported by Jest's VM.
jest.mock('mongodb-memory-server-core/node_modules/mongodb/lib/runtime_adapters', () => ({
  ...jest.requireActual('mongodb-memory-server-core/node_modules/mongodb/lib/runtime_adapters'),
  resolveRuntimeAdapters: async (options) => ({ os: options.runtimeAdapters?.os ?? require('os') }),
}));

const express = require('express');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');
const classRouter = require('../../routes/classAgreegraterRouter');
const studentRouter = require('../../routes/studentReportRouter');
const UserProfile = require('../../models/userProfile');
const StudentGroup = require('../../models/studentGroup');
const StudentGroupMember = require('../../models/studentGroupMember');
const EducationTask = require('../../models/educationTask');
require('../../models/atom');

describe('educator report progress endpoints', () => {
  const id = () => new mongoose.Types.ObjectId();
  const teacher = id();
  const outsider = id();
  const admin = id();
  const first = id();
  const second = id();
  const third = id();
  const direct = id();
  const classOne = id();
  const classTwo = id();
  const classEmpty = id();
  const otherClass = id();
  const lesson = id();
  const dates = '?startDate=2026-12-06&endDate=2026-12-19';
  const app = express();
  let mongo;

  app.use((req, res, next) => {
    // Stand in for the existing JWT middleware, which supplies req.user.
    const role = req.get('x-test-role');
    if (role) req.user = { requestorId: String(role === 'Administrator' ? admin : teacher), role };
    next();
  });
  app.use('/api/educator/reports', classRouter);
  app.use('/api/educator/report', studentRouter());
  const overviewUrl = '/api/educator/reports/overview';
  const classUrl = (classId) => `/api/educator/reports/class/${classId}`;
  const studentUrl = (studentId) => `/api/educator/report/student/${studentId}`;
  const get = (url, role = 'Educator') =>
    request(app).get(`${url}${dates}`).set('x-test-role', role);

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri(), { useNewUrlParser: true, useUnifiedTopology: true });

    await UserProfile.collection.insertMany([
      {
        _id: teacher,
        role: 'Educator',
        firstName: 'Test',
        lastName: 'Educator',
        educationProfiles: { teacher: { assignedStudents: [direct] } },
      },
      ...[first, second, third, direct].map((studentId, index) => ({
        _id: studentId,
        role: String(studentId) === String(direct) ? 'Volunteer' : 'Student',
        firstName: `Student ${index + 1}`,
        lastName: 'Fixture',
      })),
    ]);
    await StudentGroup.collection.insertMany([
      { _id: classOne, educator_id: teacher, name: 'Class One' },
      { _id: classTwo, educator_id: teacher, name: 'Class Two' },
      { _id: classEmpty, educator_id: teacher, name: 'Empty Class' },
      { _id: otherClass, educator_id: outsider, name: 'Other Class' },
    ]);
    await StudentGroupMember.collection.insertMany([
      { group_id: classOne, student_id: first },
      { group_id: classOne, student_id: second },
      { groupId: classTwo, studentId: first },
      { group_id: otherClass, student_id: third },
    ]);
    await mongoose.connection.db.collection('education_student_profiles').insertMany([
      { _id: first, progressSummary: { totalCompleted: 1, totalAtoms: 2 } },
      { _id: second, progressSummary: { totalCompleted: 2, totalAtoms: 2 } },
    ]);
    await mongoose.connection.db.collection('studentMetrics').insertMany([
      { studentId: first, metrics: { averageScore: 80, engagementRate: 70 } },
      { studentId: second, metrics: { averageScore: 0, engagementRate: 50 } },
    ]);
    await EducationTask.collection.insertMany(
      [
        {
          studentId: first,
          status: 'graded',
          grade: 'A',
          marks: 80,
          maxMarks: 100,
          completedAt: new Date('2026-12-09T12:00:00Z'),
          gradeUpdatedAt: new Date('2026-12-15T12:00:00Z'),
        },
        {
          studentId: second,
          status: 'graded',
          grade: 'F',
          marks: 0,
          maxMarks: 100,
          completedAt: new Date('2026-12-15T12:00:00Z'),
          gradeUpdatedAt: new Date('2026-12-15T12:00:00Z'),
        },
        { studentId: third, status: 'completed', completedAt: new Date('2026-12-15T12:00:00Z') },
        { studentId: direct, status: 'completed', completedAt: new Date('2026-12-15T12:00:00Z') },
      ].map((task) => ({ ...task, name: 'Fixture task', type: 'read', lessonPlanId: lesson })),
    );
  });

  afterAll(async () => {
    await mongoose.disconnect();
    if (mongo) await mongo.stop();
  });

  it('returns an authorized overview across unique students, including direct assignments', async () => {
    const response = await get(overviewUrl).expect(200);
    expect(response.body.classes.map((group) => group._id)).toEqual(
      expect.arrayContaining([String(classOne), String(classTwo), String(classEmpty)]),
    );
    expect(response.body.classes).toHaveLength(3);
    expect(response.body.students.map((student) => student._id)).toEqual(
      expect.arrayContaining([String(first), String(second), String(direct)]),
    );
    expect(response.body.students).toHaveLength(3);
    expect(response.body.progressOverTime).toEqual([
      { weekStart: '2026-12-06', weekEnd: '2026-12-12', completedTasks: 1, averageScore: null },
      { weekStart: '2026-12-13', weekEnd: '2026-12-19', completedTasks: 2, averageScore: 40 },
    ]);
  });

  it('restricts the class series to its members and preserves existing report fields', async () => {
    const response = await get(classUrl(classOne)).expect(200);
    expect(response.body).toMatchObject({
      classId: String(classOne),
      className: 'Class One',
      totalStudents: 2,
      classPerformance: 66.5,
      performanceCategory: 'Satisfactory',
      students: expect.any(Array),
    });
    expect(
      response.body.progressOverTime.map(({ completedTasks, averageScore }) => [
        completedTasks,
        averageScore,
      ]),
    ).toEqual([
      [1, null],
      [1, 40],
    ]);
    const switched = await get(classUrl(classTwo)).expect(200);
    expect(
      switched.body.progressOverTime.map(({ completedTasks, averageScore }) => [
        completedTasks,
        averageScore,
      ]),
    ).toEqual([
      [1, null],
      [0, 80],
    ]);
    const empty = await get(classUrl(classEmpty)).expect(200);
    expect(
      empty.body.progressOverTime.map(({ completedTasks, averageScore }) => [
        completedTasks,
        averageScore,
      ]),
    ).toEqual([
      [0, null],
      [0, null],
    ]);
  });

  it('restricts individual progress to the selected student and preserves the current report', async () => {
    const response = await get(studentUrl(first)).expect(200);
    expect(response.body).toMatchObject({
      studentInfo: { id: String(first) },
      reportPeriod: expect.any(Object),
      taskPerformance: expect.any(Object),
      progressMetrics: expect.any(Object),
      lessonCompletionSummary: expect.any(Array),
      overallPerformanceSummary: expect.any(Object),
      timeline: expect.any(Array),
    });
    expect(
      response.body.progressOverTime.map(({ completedTasks, averageScore }) => [
        completedTasks,
        averageScore,
      ]),
    ).toEqual([
      [1, null],
      [0, 80],
    ]);
    const switched = await get(studentUrl(second)).expect(200);
    expect(
      switched.body.progressOverTime.map(({ completedTasks, averageScore }) => [
        completedTasks,
        averageScore,
      ]),
    ).toEqual([
      [0, null],
      [1, 0],
    ]);
  });

  it('denies unauthorized scopes and non-report roles and permits administrators', async () => {
    await request(app).get(overviewUrl).expect(401);
    await get(overviewUrl, 'Student').expect(403);
    await get(classUrl(classOne), 'Student').expect(403);
    await get(studentUrl(first), 'Student').expect(403);
    await get(classUrl(otherClass)).expect(404);
    await get(studentUrl(third)).expect(404);
    await get(`${studentUrl(third)}/export`).expect(404);
    const response = await get(overviewUrl, 'Administrator').expect(200);
    expect(response.body.progressOverTime[1].completedTasks).toBe(3);
    await get(classUrl(otherClass), 'Administrator').expect(200);
    await get(studentUrl(third), 'Administrator').expect(200);
  });
});
