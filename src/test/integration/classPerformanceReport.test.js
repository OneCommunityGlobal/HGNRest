const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');
const config = require('../../config');
const configureMiddleware = require('../../startup/middleware');
const classReportRouter = require('../../routes/classAgreegraterRouter');
const educationTaskRouter = require('../../routes/educationTaskRouter');
const EducationTask = require('../../models/educationTask');
const LessonPlan = require('../../models/lessonPlan');
const StudentGroup = require('../../models/studentGroup');
const StudentGroupMember = require('../../models/studentGroupMember');
const UserProfile = require('../../models/userProfile');

const newId = () => new mongoose.Types.ObjectId();
const owner = newId();
const classId = newId();
const otherClassId = newId();
const emptyClassId = newId();
const classWithoutThemesId = newId();
const alice = newId();
const bob = newId();
const carol = newId();
const outsider = newId();
const reportPath = '/api/educator/reports/class';

const app = express();
configureMiddleware(app);
app.use('/api/educator/reports', classReportRouter);
app.use('/api', educationTaskRouter());

const auth = (userid = owner, role = 'Educator') =>
  jwt.sign(
    { userid: String(userid), role, expiryTimestamp: new Date(Date.now() + 60000) },
    config.JWT_SECRET,
  );

const createLesson = (title, theme) =>
  LessonPlan.create({
    title,
    theme,
    startDate: new Date(),
    endDate: new Date(),
    createdBy: owner,
  });

const assignToClass = async (lessonPlanId, name) => {
  const response = await request(app)
    .post('/api/education-tasks')
    .set('Authorization', auth())
    .send({ groupId: classId, lessonPlanId, name, type: 'read', dueAt: new Date() });
  expect(response.status).toBe(201);
  return response.body.tasks;
};

let mongo;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri(), { useNewUrlParser: true, useUnifiedTopology: true });

  await Promise.all([
    StudentGroup.insertMany([
      { _id: classId, name: 'Room A', educator_id: owner },
      { _id: otherClassId, name: 'Room B', educator_id: newId() },
      { _id: emptyClassId, name: 'Empty room', educator_id: owner },
      { _id: classWithoutThemesId, name: 'Room without themes', educator_id: owner },
    ]),
    StudentGroupMember.collection.insertMany([
      { group_id: classId, student_id: alice },
      { groupId: classId, studentId: alice },
      { group_id: classId, student_id: bob },
      { group_id: classId, student_id: carol },
      { group_id: otherClassId, student_id: alice },
      { group_id: otherClassId, student_id: outsider },
      { group_id: classWithoutThemesId, student_id: bob },
    ]),
    UserProfile.collection.insertMany([
      { _id: alice, firstName: 'Alice', lastName: 'Chen' },
      { _id: bob, firstName: 'Bob', lastName: 'Lopez' },
      { _id: carol, firstName: 'Carol' },
    ]),
  ]);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

test('reports distinct assigned lessons by student and theme, scoped to the selected group', async () => {
  const [addition, fractions, ecology, geography, unthemed] = await Promise.all([
    createLesson('Addition', 'Mathematics'),
    createLesson('Fractions', 'Mathematics'),
    createLesson('Ecology', 'Science'),
    createLesson('Maps', 'Geography'),
    createLesson('Unthemed practice'),
  ]);

  const assignments = await assignToClass(addition._id, 'Addition practice');
  expect(assignments).toHaveLength(3);
  expect(assignments.every((task) => task.groupId === String(classId))).toBe(true);
  await EducationTask.updateOne(
    { groupId: classId, studentId: alice },
    { status: 'graded', marks: 0 },
  );

  const progressSummary = { totalCompleted: 1, totalAtoms: 2 };
  const metrics = { averageScore: 0, engagementRate: 50 };
  const task = { name: 'Complete lesson', type: 'read', dueAt: new Date(), groupId: classId };
  await Promise.all([
    mongoose.connection.db.collection('education_student_profiles').insertOne({
      _id: alice,
      educator: 'Existing educator',
      progressSummary,
      subjects: ['Mathematics'],
    }),
    mongoose.connection.db.collection('studentMetrics').insertOne({ studentId: alice, metrics }),
    EducationTask.insertMany([
      { ...task, studentId: alice, lessonPlanId: addition._id, status: 'completed' },
      { ...task, studentId: alice, lessonPlanId: fractions._id, status: 'assigned' },
      { ...task, studentId: alice, lessonPlanId: fractions._id, status: 'completed' },
      { ...task, studentId: alice, lessonPlanId: ecology._id, status: 'completed' },
      { ...task, studentId: outsider, lessonPlanId: geography._id, status: 'completed' },
      { ...task, studentId: alice, lessonPlanId: geography._id, groupId: otherClassId },
      {
        ...task,
        studentId: bob,
        lessonPlanId: addition._id,
        groupId: otherClassId,
        status: 'completed',
      },
      {
        ...task,
        studentId: bob,
        lessonPlanId: ecology._id,
        groupId: undefined,
        status: 'completed',
      },
      { ...task, studentId: alice, lessonPlanId: unthemed._id, status: 'completed' },
    ]),
  ]);

  const response = await request(app).get(`${reportPath}/${classId}`).set('Authorization', auth());
  expect(response.status).toBe(200);
  expect(response.body).toMatchObject({
    classId: String(classId),
    className: 'Room A',
    totalStudents: 3,
    classPerformance: 40,
    performanceCategory: 'Needs Improvement',
    lessonThemes: ['Mathematics', 'Science'],
  });
  expect(response.body.students).toEqual(
    expect.arrayContaining([
      {
        studentId: String(alice),
        studentName: 'Alice Chen',
        educator: 'Existing educator',
        progressSummary,
        subjects: ['Mathematics'],
        metrics,
        score: 40,
        performance: 'Needs Improvement',
        themeCompletion: expect.arrayContaining([
          { theme: 'Mathematics', completionPercentage: 50 },
          { theme: 'Science', completionPercentage: 100 },
        ]),
      },
      {
        studentId: String(bob),
        studentName: 'Bob Lopez',
        metrics: null,
        score: null,
        performance: 'Needs Improvement',
        themeCompletion: [{ theme: 'Mathematics', completionPercentage: 0 }],
      },
      expect.objectContaining({
        studentId: String(carol),
        themeCompletion: [{ theme: 'Mathematics', completionPercentage: 0 }],
      }),
    ]),
  );
});

test('accepts the owning administrator and handles classes without students or themed assignments', async () => {
  const token = auth(owner, 'Administrator');
  const [empty, noThemes] = await Promise.all(
    [emptyClassId, classWithoutThemesId].map((id) =>
      request(app).get(`${reportPath}/${id}`).set('Authorization', token),
    ),
  );
  expect(empty.status).toBe(200);
  expect(empty.body).toMatchObject({
    totalStudents: 0,
    classPerformance: 0,
    students: [],
    lessonThemes: [],
  });
  expect(noThemes.status).toBe(200);
  expect(noThemes.body).toMatchObject({
    totalStudents: 1,
    students: [{ studentId: String(bob), themeCompletion: [] }],
    lessonThemes: [],
  });
});

test('enforces JWT, educator roles, and class ownership before returning student data', async () => {
  await request(app).get(`${reportPath}/${classId}`).expect(401);
  await request(app)
    .get(`${reportPath}/${classId}`)
    .set('Authorization', auth(owner, 'student'))
    .expect(403);
  await request(app).get(`${reportPath}/${otherClassId}`).set('Authorization', auth()).expect(403);
  await request(app).get(`${reportPath}/${newId()}`).set('Authorization', auth()).expect(404);
  await request(app).get(`${reportPath}/bad-id`).set('Authorization', auth()).expect(400);
});
