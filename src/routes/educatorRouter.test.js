/* eslint-disable import/order, import/newline-after-import */
const express = require('express');
const request = require('supertest');
jest.mock('../controllers/educatorController', () => () => ({
  assignTasks: jest.fn(),
  assignAtoms: jest.fn(),
  publishEvaluationResults: jest.fn(),
}));
jest.mock('../models/lessonPlan', () => ({ findById: jest.fn() }));
jest.mock('../models/educationTask', () => ({ bulkWrite: jest.fn(), exists: jest.fn() }));
jest.mock('../models/userProfile', () => ({ find: jest.fn() }));
jest.mock('../models/lessonPlanLog', () => ({ create: jest.fn(), find: jest.fn() }));
jest.mock('../models/atomTaskTemplate', () => ({ find: jest.fn() }));
jest.mock('../models/atom', () => ({ find: jest.fn() }));
jest.mock('../models/progress', () => ({ find: jest.fn() }));
const AtomTaskTemplate = require('../models/atomTaskTemplate');
const Atom = require('../models/atom');
const Progress = require('../models/progress');
const LessonPlan = require('../models/lessonPlan');
const EducationTask = require('../models/educationTask');
const ActualEducationTask = jest.requireActual('../models/educationTask');
const UserProfile = require('../models/userProfile');
const LessonPlanLog = require('../models/lessonPlanLog');
const educatorRouter = require('./educatorRouter');
const educatorId = '507f1f77bcf86cd799439014';
let authenticatedRequestor;
const app = express();
app.use(express.json());
// Mimic global JWT middleware: payload identity cannot override authenticated identity.
app.use((req, res, next) => {
  req.body.requestor = authenticatedRequestor;
  next();
});
app.use('/api/educator', educatorRouter);
const taskId = '507f1f77bcf86cd799439011';
const secondId = '507f1f77bcf86cd799439012';
const thirdId = '507f1f77bcf86cd799439013';
const payload = {
  lessonPlanId: '507f1f77bcf86cd799439020',
  assignmentDate: '2026-11-17',
  isAutoAssigned: false,
  requestor: { requestorId: educatorId, role: 'Educator' },
};
const assign = () => request(app).post('/api/educator/assign-tasks').send(payload);
const bulkResult = (indexes = []) => ({
  getUpsertedIds: () => indexes.map((index) => ({ index, _id: `task-${index}` })),
});
const key = ({ lessonPlanId, studentId, subTaskId }) => `${lessonPlanId}/${studentId}/${subTaskId}`;
let stored;

beforeEach(() => {
  jest.resetAllMocks();
  authenticatedRequestor = { requestorId: educatorId, role: 'Educator' };
  stored = new Map();
  LessonPlan.findById.mockResolvedValue({
    createdBy: educatorId,
    subTasks: [
      { _id: taskId, name: 'Task 1', type: 'Write-only', dueDate: '2026-11-20' },
      { _id: secondId, name: 'Task 2', type: 'Read-only', dueDate: '2026-11-20' },
    ],
  });
  UserProfile.find.mockResolvedValue([
    { _id: '507f1f77bcf86cd799439021' },
    { _id: '507f1f77bcf86cd799439022' },
  ]);
  LessonPlanLog.create.mockResolvedValue({});
  // In-memory atomic insert simulation; no connection or database write is made.
  EducationTask.bulkWrite.mockImplementation(async (operations) => {
    const inserted = [];
    operations.forEach(({ updateOne }, index) => {
      const identity = key(updateOne.filter);
      if (!stored.has(identity)) {
        stored.set(identity, { ...updateOne.update.$setOnInsert });
        inserted.push(index);
      }
    });
    return bulkResult(inserted);
  });
});

describe('POST /api/educator/assign-tasks', () => {
  it('queries only active enrolled students while excluding administrative roles', async () => {
    expect((await assign()).status).toBe(200);
    expect(UserProfile.find).toHaveBeenCalledTimes(1);
    expect(UserProfile.find).toHaveBeenCalledWith({
      'educationProfiles.student.cohortId': { $exists: true, $type: 'objectId' },
      isActive: true,
      role: { $nin: ['Administrator', 'Owner', 'Manager'] },
    });
  });

  it('counts inserted tasks and logs distinct students on initial assignment', async () => {
    const response = await assign();
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ assignedCount: 4, skippedCount: 0 });
    expect(stored.size).toBe(4);
    expect(EducationTask.bulkWrite).toHaveBeenCalledWith(expect.any(Array), { ordered: false });
    expect(LessonPlanLog.create).toHaveBeenCalledWith(
      expect.objectContaining({ details: 'Assigned to 2 students. Skipped 0.' }),
    );
  });

  it('generates canonical task documents that pass the actual schema validation', async () => {
    expect((await assign()).status).toBe(200);
    stored.forEach((task) => {
      const document = new ActualEducationTask(task);
      expect(document.validateSync()).toBeUndefined();
      expect(document.status).toBe('assigned');
      expect(document.name).toBe(task.subTaskId === taskId ? 'Task 1' : 'Task 2');
      expect(document.type).toBe(task.subTaskId === taskId ? 'write' : 'read');
      expect(document.assignedAt.toISOString()).toBe('2026-11-17T00:00:00.000Z');
      expect(document.dueAt.toISOString()).toBe('2026-11-20T00:00:00.000Z');
    });
  });

  it('restores canonical status defaults and rejects missing or noncanonical types', () => {
    expect(new ActualEducationTask().status).toBe('assigned');
    expect(new ActualEducationTask().validateSync().errors.type.kind).toBe('required');
    const invalid = new ActualEducationTask({ type: 'Offline entry', status: 'Assigned' });
    expect(invalid.validateSync().errors.type.kind).toBe('enum');
    expect(invalid.validateSync().errors.status.kind).toBe('enum');
  });

  it('assigns mixed types with valid schema values and preserves offline labels and progress on repeats', async () => {
    const plan = await LessonPlan.findById();
    plan.subTasks.push({
      _id: thirdId,
      name: 'Offline task',
      type: 'Offline entry',
      dueDate: '2026-11-20',
    });
    const originalPlan = JSON.parse(JSON.stringify(plan));
    const response = await assign();
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ assignedCount: 6, skippedCount: 0 });
    expect(stored.size).toBe(6);
    stored.forEach((task) => {
      const document = new ActualEducationTask(task);
      expect(document.validateSync()).toBeUndefined();
      expect(document.type).toBe(task.subTaskId === taskId ? 'write' : 'read');
      expect(document.status).toBe('assigned');
      expect(document.assignedAt.toISOString()).toBe('2026-11-17T00:00:00.000Z');
      expect(document.dueAt.toISOString()).toBe('2026-11-20T00:00:00.000Z');
    });
    const offlineTask = [...stored.values()].find((task) => task.subTaskId === thirdId);
    offlineTask.status = 'completed';
    offlineTask.submission = 'existing submission';
    const beforeRepeat = [...stored.values()].map((task) => ({ ...task }));
    expect((await assign()).body).toEqual({ assignedCount: 0, skippedCount: 0 });
    expect([...stored.values()]).toEqual(beforeRepeat);
    expect(plan).toEqual(originalPlan);
  });

  it.each(['Unsupported', '', 'toString'])(
    'rejects unsupported type %s before any writes',
    async (type) => {
      const plan = await LessonPlan.findById();
      plan.subTasks.push({ _id: thirdId, name: 'Unsupported task', type });
      const response = await assign();
      expect(response.status).toBe(400);
      expect(response.body.message).toContain('without a supported assignment mapping');
      expect(EducationTask.bulkWrite).not.toHaveBeenCalled();
      expect(LessonPlanLog.create).not.toHaveBeenCalled();
      expect(UserProfile.find).not.toHaveBeenCalled();
    },
  );

  it('does not reassign existing tasks on a repeated request', async () => {
    await assign();
    const response = await assign();
    expect(response.body).toEqual({ assignedCount: 0, skippedCount: 0 });
    expect(stored.size).toBe(4);
    expect(LessonPlanLog.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ details: 'Assigned to 0 students. Skipped 0.' }),
    );
  });

  it('assigns only newly added subtasks', async () => {
    await assign();
    LessonPlan.findById.mockResolvedValue({
      createdBy: educatorId,
      subTasks: [
        { _id: taskId, name: 'Task 1', type: 'Write-only', dueDate: '2026-11-20' },
        { _id: secondId, name: 'Task 2', type: 'Read-only', dueDate: '2026-11-20' },
        { _id: thirdId, name: 'Task 3', type: 'Write-only', dueDate: '2026-11-20' },
      ],
    });
    expect((await assign()).body).toEqual({ assignedCount: 2, skippedCount: 0 });
    expect(stored.size).toBe(6);
  });

  it('uses only setOnInsert and preserves completed task progress and timestamps', async () => {
    await assign();
    const existing = stored.values().next().value;
    Object.assign(existing, {
      status: 'Completed',
      submission: 'file.pdf',
      grade: 'A',
      loggedHours: 12,
    });
    const before = { ...existing };
    await assign();
    expect(existing).toEqual(before);
    EducationTask.bulkWrite.mock.calls[1][0].forEach(({ updateOne }) => {
      expect(Object.keys(updateOne.update)).toEqual(['$setOnInsert']);
      expect(updateOne).toMatchObject({
        upsert: true,
        timestamps: false,
        setDefaultsOnInsert: true,
      });
    });
  });

  it('leaves legacy records without subTaskId untouched', async () => {
    const legacy = {
      lessonPlanId: payload.lessonPlanId,
      studentId: '507f1f77bcf86cd799439021',
      title: 'Task 1',
      status: 'Completed',
    };
    stored.set('legacy', legacy);
    expect((await assign()).body.assignedCount).toBe(4);
    expect(stored.get('legacy')).toEqual(legacy);
    expect(stored.get('legacy')).not.toHaveProperty('subTaskId');
    expect(stored.size).toBe(5);
  });

  it('handles concurrent duplicate-key races after checking the exact assignment exists', async () => {
    const insert = EducationTask.bulkWrite.getMockImplementation();
    EducationTask.bulkWrite
      .mockImplementationOnce(insert)
      .mockImplementationOnce(async (operations) => {
        throw Object.assign(new Error('duplicate key'), {
          writeErrors: operations.map((operation, index) => ({ code: 11000, index })),
          result: bulkResult(),
        });
      });
    EducationTask.exists.mockImplementation(async (filter) => stored.has(key(filter)));
    const responses = await Promise.all([assign(), assign()]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect(responses.reduce((sum, response) => sum + response.body.assignedCount, 0)).toBe(4);
    expect(stored.size).toBe(4);
    expect(EducationTask.exists).toHaveBeenCalledWith({
      lessonPlanId: payload.lessonPlanId,
      studentId: '507f1f77bcf86cd799439021',
      subTaskId: taskId,
    });
  });

  it('counts partial inserts when another operation loses a duplicate-key race', async () => {
    EducationTask.bulkWrite.mockRejectedValue({
      writeErrors: [{ code: 11000, index: 0 }],
      result: bulkResult([1, 2, 3]),
    });
    EducationTask.exists.mockResolvedValue(true);
    expect((await assign()).body).toEqual({ assignedCount: 3, skippedCount: 0 });
  });

  it('does not swallow duplicate-key errors when the intended assignment is absent', async () => {
    EducationTask.bulkWrite.mockRejectedValue({
      writeErrors: [{ code: 11000, index: 0 }],
      result: bulkResult(),
    });
    EducationTask.exists.mockResolvedValue(false);
    expect((await assign()).status).toBe(500);
    expect(LessonPlanLog.create).not.toHaveBeenCalled();
  });

  it.each([
    new Error('database write failed'),
    { writeErrors: [{ code: 121, index: 0 }], result: bulkResult() },
    {
      writeErrors: [{ code: 11000, index: 0 }],
      result: { ...bulkResult(), getWriteConcernError: () => ({ code: 64 }) },
    },
  ])('returns 500 without a success log for database failures %#', async (error) => {
    EducationTask.bulkWrite.mockRejectedValue(error);
    expect((await assign()).status).toBe(500);
    expect(LessonPlanLog.create).not.toHaveBeenCalled();
  });

  it('does not log request data or error details when assignment fails', async () => {
    const sensitiveDetails = 'untrusted assignment details';
    const logError = jest.spyOn(console, 'error').mockImplementation(() => {});
    EducationTask.bulkWrite.mockRejectedValue(new Error(sensitiveDetails));

    const response = await assign();

    expect(response.status).toBe(500);
    expect(logError).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalledWith('Task assignment failed');
    expect(JSON.stringify(logError.mock.calls)).not.toContain(sensitiveDetails);
    logError.mockRestore();
  });

  it('returns 500 for an unexpected bulk result', async () => {
    EducationTask.bulkWrite.mockResolvedValue({});
    expect((await assign()).status).toBe(500);
    expect(LessonPlanLog.create).not.toHaveBeenCalled();
  });

  it('rejects missing subtask identity without creating legacy-style records', async () => {
    LessonPlan.findById.mockResolvedValue({
      createdBy: educatorId,
      subTasks: [{ name: 'Missing ID', type: 'Write-only', dueDate: '2026-11-20' }],
    });
    expect((await assign()).status).toBe(500);
    expect(EducationTask.bulkWrite).not.toHaveBeenCalled();
  });

  it('returns 404 when the plan has no subtasks', async () => {
    LessonPlan.findById.mockResolvedValue({ createdBy: educatorId, subTasks: [] });
    const response = await assign();
    expect(response.status).toBe(404);
    expect(response.body.message).toBe('Lesson plan not found or it has no sub-tasks to assign.');
    expect(EducationTask.bulkWrite).not.toHaveBeenCalled();
    expect(LessonPlanLog.create).not.toHaveBeenCalled();
  });

  it('returns 404 when no eligible students exist', async () => {
    UserProfile.find.mockResolvedValue([]);
    const response = await assign();
    expect(response.status).toBe(404);
    expect(response.body.message).toBe('No eligible students found to assign tasks to.');
    expect(EducationTask.bulkWrite).not.toHaveBeenCalled();
    expect(LessonPlanLog.create).not.toHaveBeenCalled();
  });
});

describe('GET /api/educator/logs/:lessonPlanId', () => {
  const planId = '507f1f77bcf86cd799439020';
  const logs = [{ lessonPlanId: planId, action: 'Manual Assignment' }];
  let query;
  const getLogs = (id = planId) => request(app).get(`/api/educator/logs/${id}`).send({});

  beforeEach(() => {
    query = { populate: jest.fn().mockReturnThis(), sort: jest.fn().mockResolvedValue(logs) };
    LessonPlanLog.find.mockReturnValue(query);
  });

  it('returns logs for the educator who owns the plan, without editor emails', async () => {
    const response = await getLogs();

    expect(LessonPlan.findById).toHaveBeenCalledWith(planId);
    expect(LessonPlanLog.find).toHaveBeenCalledWith({ lessonPlanId: planId });
    expect(query.populate).toHaveBeenCalledWith('editorId', 'firstName lastName');
    expect(query.sort).toHaveBeenCalledWith({ logDateTime: -1 });
    expect(response.status).toBe(200);
    expect(response.body).toEqual(logs);
  });

  it('returns logs for a manager who owns the plan', async () => {
    authenticatedRequestor = { requestorId: educatorId, role: 'Manager' };
    expect((await getLogs()).status).toBe(200);
  });

  it.each(['Educator', 'Manager'])(
    'rejects %s viewing logs for another creator’s plan',
    async (role) => {
      authenticatedRequestor = { requestorId: thirdId, role };
      const response = await getLogs();
      expect(response.status).toBe(403);
      expect(response.body.message).toBe('You may only view logs for your own lesson plans');
      expect(LessonPlanLog.find).not.toHaveBeenCalled();
    },
  );

  it.each(['Administrator', 'Owner'])('allows %s to view logs for any plan', async (role) => {
    authenticatedRequestor = { requestorId: thirdId, role };
    expect((await getLogs()).status).toBe(200);
    expect(LessonPlanLog.find).toHaveBeenCalledWith({ lessonPlanId: planId });
  });

  it.each(['Volunteer', 'Student', 'Mentor', 'Core Team'])('rejects role %s', async (role) => {
    authenticatedRequestor = { requestorId: educatorId, role };
    const response = await getLogs();
    expect(response.status).toBe(403);
    expect(LessonPlan.findById).not.toHaveBeenCalled();
    expect(LessonPlanLog.find).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    {},
    { requestorId: 'invalid', role: 'Educator' },
    { requestorId: educatorId },
  ])('rejects a missing or invalid identity %#', async (identity) => {
    authenticatedRequestor = identity;
    expect((await getLogs()).status).toBe(401);
    expect(LessonPlanLog.find).not.toHaveBeenCalled();
  });

  it('rejects an invalid lesson plan ID', async () => {
    const response = await getLogs('plan-1');
    expect(response.status).toBe(400);
    expect(LessonPlan.findById).not.toHaveBeenCalled();
    expect(LessonPlanLog.find).not.toHaveBeenCalled();
  });

  it.each(['Educator', 'Manager', 'Administrator', 'Owner'])(
    'returns 404 when %s asks for logs of a missing plan',
    async (role) => {
      authenticatedRequestor = { requestorId: educatorId, role };
      LessonPlan.findById.mockResolvedValue(null);
      const response = await getLogs();
      expect(response.status).toBe(404);
      expect(response.body.message).toBe('Lesson plan not found');
      expect(LessonPlanLog.find).not.toHaveBeenCalled();
    },
  );

  it('does not log request parameters or error details when lesson-plan logs fail', async () => {
    const sensitiveDetails = 'untrusted log query details';
    const logError = jest.spyOn(console, 'error').mockImplementation(() => {});
    LessonPlanLog.find.mockImplementation(() => {
      throw new Error(sensitiveDetails);
    });

    const response = await getLogs();

    expect(response.status).toBe(500);
    expect(logError).toHaveBeenCalledWith('Lesson plan log retrieval failed', 'Error');
    expect(JSON.stringify(logError.mock.calls)).not.toContain(sensitiveDetails);
    expect(JSON.stringify(logError.mock.calls)).not.toContain(planId);
    logError.mockRestore();
  });

  it('safely handles non-Error exceptions, including a failed ownership lookup', async () => {
    const logError = jest.spyOn(console, 'error').mockImplementation(() => {});
    LessonPlan.findById.mockRejectedValue('unexpected failure');

    const response = await getLogs();

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ message: 'Error fetching logs' });
    expect(logError).toHaveBeenCalledWith('Lesson plan log retrieval failed', 'Unknown');
    expect(JSON.stringify(logError.mock.calls)).not.toContain('unexpected failure');
    logError.mockRestore();
  });
});

test('the unique index covers only ObjectId subtask assignments, preserving atom and legacy records', () => {
  const Model = jest.requireActual('../models/educationTask');
  expect(Model.schema.path('subTaskId').instance).toBe('ObjectID');
  expect(Model.schema.indexes()).toContainEqual([
    { lessonPlanId: 1, studentId: 1, subTaskId: 1 },
    expect.objectContaining({
      unique: true,
      partialFilterExpression: { subTaskId: { $type: 'objectId' } },
    }),
  ]);
  const legacy = new Model({
    name: 'Legacy Task',
    type: 'read',
    lessonPlanId: taskId,
    studentId: secondId,
    atomIds: [thirdId],
  });
  expect(legacy.validateSync()).toBeUndefined();
  expect(legacy.subTaskId).toBeUndefined();
});

describe('assignment authorization', () => {
  const expectNoWrites = () => {
    expect(EducationTask.bulkWrite).not.toHaveBeenCalled();
    expect(LessonPlanLog.create).not.toHaveBeenCalled();
    expect(UserProfile.find).not.toHaveBeenCalled();
  };

  it('allows an educator to assign their own plan', async () => {
    expect((await assign()).status).toBe(200);
    expect(EducationTask.bulkWrite).toHaveBeenCalledTimes(1);
  });

  it('rejects an educator assigning another creator’s plan', async () => {
    authenticatedRequestor = { requestorId: thirdId, role: 'Educator' };
    expect((await assign()).status).toBe(403);
    expectNoWrites();
  });

  it.each(['Administrator', 'Owner'])(
    'allows %s to assign another creator’s plan',
    async (role) => {
      authenticatedRequestor = { requestorId: thirdId, role };
      expect((await assign()).status).toBe(200);
      expect(LessonPlanLog.create).toHaveBeenCalledWith(
        expect.objectContaining({ editorId: thirdId }),
      );
    },
  );

  it.each(['Student', 'Volunteer', 'Manager', 'Mentor', 'Core Team'])(
    'rejects authenticated role %s before lookup',
    async (role) => {
      authenticatedRequestor = { requestorId: educatorId, role };
      expect((await assign()).status).toBe(403);
      expect(LessonPlan.findById).not.toHaveBeenCalled();
      expectNoWrites();
    },
  );

  it.each([undefined, {}, { requestorId: 'invalid', role: 'Educator' }])(
    'rejects missing authenticated identity %#',
    async (identity) => {
      authenticatedRequestor = identity;
      // The body still supplies an educator identity; the middleware must overwrite it.
      expect((await assign()).status).toBe(401);
      expect(LessonPlan.findById).not.toHaveBeenCalled();
      expectNoWrites();
    },
  );

  it('preserves 400 for an omitted lessonPlanId', async () => {
    const response = await request(app).post('/api/educator/assign-tasks').send({});
    expect(response.status).toBe(400);
    expect(LessonPlan.findById).not.toHaveBeenCalled();
    expectNoWrites();
  });

  it('returns 404 for a nonexistent lesson plan', async () => {
    LessonPlan.findById.mockResolvedValue(null);
    expect((await assign()).status).toBe(404);
    expectNoWrites();
  });
});

describe('plan-level assignment prerequisites', () => {
  const templateId = '507f1f77bcf86cd799439031';
  const atomId = '507f1f77bcf86cd799439032';
  const prerequisiteId = '507f1f77bcf86cd799439033';
  const otherPrerequisiteId = '507f1f77bcf86cd799439034';

  const configurePrerequisites = async (prerequisites = [prerequisiteId]) => {
    const plan = await LessonPlan.findById();
    plan.atomTasks = [templateId];
    AtomTaskTemplate.find.mockResolvedValue([{ _id: templateId, atomId }]);
    Atom.find.mockImplementation(async ({ _id: { $in: ids } }) =>
      ids.map((id) => ({ _id: id, prerequisites: id === atomId ? prerequisites : [] })),
    );
    Progress.find.mockResolvedValue([]);
    return plan;
  };

  it('assigns normally without configured atom tasks', async () => {
    expect((await assign()).body).toEqual({ assignedCount: 4, skippedCount: 0 });
    expect(AtomTaskTemplate.find).not.toHaveBeenCalled();
    expect(Progress.find).not.toHaveBeenCalled();
  });

  it('assigns normally when referenced atoms have no prerequisites', async () => {
    await configurePrerequisites([]);
    expect((await assign()).body).toEqual({ assignedCount: 4, skippedCount: 0 });
    expect(AtomTaskTemplate.find).toHaveBeenCalledWith({ _id: { $in: [templateId] } });
    expect(Atom.find).toHaveBeenCalledWith({ _id: { $in: [atomId] } });
    expect(Progress.find).not.toHaveBeenCalled();
  });

  it('assigns when all distinct prerequisites are completed', async () => {
    await configurePrerequisites([prerequisiteId, otherPrerequisiteId, prerequisiteId]);
    Progress.find.mockResolvedValue([{ atomId: prerequisiteId }, { atomId: otherPrerequisiteId }]);
    expect((await assign()).body).toEqual({ assignedCount: 4, skippedCount: 0 });
    expect(Progress.find).toHaveBeenCalledWith({
      studentId: '507f1f77bcf86cd799439021',
      atomId: { $in: [prerequisiteId, otherPrerequisiteId] },
      status: 'completed',
    });
  });

  it('skips incomplete students once each and preserves repeat assignment counts', async () => {
    await configurePrerequisites([prerequisiteId, otherPrerequisiteId]);
    Progress.find.mockImplementation(async ({ studentId }) =>
      studentId === '507f1f77bcf86cd799439021'
        ? [{ atomId: prerequisiteId }, { atomId: otherPrerequisiteId }]
        : [{ atomId: prerequisiteId }, { atomId: prerequisiteId }],
    );
    expect((await assign()).body).toEqual({ assignedCount: 2, skippedCount: 1 });
    expect((await assign()).body).toEqual({ assignedCount: 0, skippedCount: 1 });
    expect(stored.size).toBe(2);
    expect(LessonPlanLog.create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ details: 'Assigned to 1 students. Skipped 1.' }),
    );
  });

  it('skips all students with incomplete prerequisites without writing tasks', async () => {
    await configurePrerequisites();
    expect((await assign()).body).toEqual({ assignedCount: 0, skippedCount: 2 });
    expect(EducationTask.bulkWrite).not.toHaveBeenCalled();
  });

  it.each([
    'template',
    'atom',
    'prerequisite',
    'progress',
    'invalid reference',
    'template lookup',
    'atom lookup',
    'invalid atom',
    'invalid prerequisite',
  ])('fails closed for %s lookup or reference failures before any writes', async (failure) => {
    const plan = await configurePrerequisites();
    if (failure === 'template') AtomTaskTemplate.find.mockResolvedValue([]);
    if (failure === 'atom') Atom.find.mockResolvedValue([]);
    if (failure === 'prerequisite') {
      Atom.find
        .mockResolvedValueOnce([{ _id: atomId, prerequisites: [prerequisiteId] }])
        .mockResolvedValueOnce([]);
    }
    if (failure === 'progress') {
      Progress.find
        .mockResolvedValueOnce([{ atomId: prerequisiteId }])
        .mockRejectedValueOnce(new Error('Lookup failed'));
    }
    if (failure === 'template lookup')
      AtomTaskTemplate.find.mockRejectedValue(new Error('Lookup failed'));
    if (failure === 'atom lookup') Atom.find.mockRejectedValue(new Error('Lookup failed'));
    if (failure === 'invalid atom')
      AtomTaskTemplate.find.mockResolvedValue([{ _id: templateId, atomId: null }]);
    if (failure === 'invalid prerequisite')
      Atom.find.mockResolvedValue([{ _id: atomId, prerequisites: [null] }]);
    if (failure === 'invalid reference') plan.atomTasks = ['invalid'];
    expect((await assign()).status).toBe(500);
    expect(EducationTask.bulkWrite).not.toHaveBeenCalled();
    expect(LessonPlanLog.create).not.toHaveBeenCalled();
  });
});
