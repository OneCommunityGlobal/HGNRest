jest.mock('../models/bmdashboard/studentTask', () => {
  const StudentTask = jest.fn().mockImplementation(function ctor(data) {
    Object.assign(this, data);
    this.save = jest.fn().mockResolvedValue(this);
  });
  StudentTask.find = jest.fn();
  StudentTask.findOne = jest.fn();
  StudentTask.findByIdAndUpdate = jest.fn();
  return StudentTask;
});

jest.mock('../models/studentAtom', () => ({
  findOneAndUpdate: jest.fn(),
}));

jest.mock('../models/educationTask', () => ({
  aggregate: jest.fn(),
  findOneAndUpdate: jest.fn(),
  findOne: jest.fn(),
}));

jest.mock('../models/userProfile', () => ({
  findById: jest.fn(),
}));

jest.mock('../models/task', () => ({
  findById: jest.fn(),
}));

jest.mock('../models/lessonPlan', () => ({
  findById: jest.fn(),
}));

jest.mock('../utilities/AzureBlobImages', () => ({
  uploadFileToAzureBlobStorage: jest.fn(),
}));

jest.mock('jsonwebtoken', () => ({
  verify: jest.fn(),
}));

const StudentTask = require('../models/bmdashboard/studentTask');
const StudentAtom = require('../models/studentAtom');
const UserProfile = require('../models/userProfile');
const Task = require('../models/task');
const LessonPlan = require('../models/lessonPlan');
const studentTaskControllerFactory = require('./studentTaskController');

const STUDENT_ID = '507f1f77bcf86cd799439011';
const TASK_ID = '507f1f77bcf86cd799439012';
const LESSON_PLAN_ID = '507f1f77bcf86cd799439013';
const ASSIGNMENT_ID = '507f1f77bcf86cd799439018';

const ALLOWED_REQUESTOR = { role: 'Administrator', requestorId: STUDENT_ID };

const makeRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnThis();
  res.json = jest.fn().mockReturnThis();
  res.send = jest.fn().mockReturnThis();
  return res;
};

const selectResolves = (value) => ({ select: jest.fn().mockResolvedValue(value) });

describe('studentTaskController', () => {
  let controller;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = studentTaskControllerFactory();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('createStudentTask', () => {
    const buildReq = (overrides = {}) => ({
      body: {
        requestor: ALLOWED_REQUESTOR,
        studentId: STUDENT_ID,
        taskId: TASK_ID,
        lessonPlanId: LESSON_PLAN_ID,
        ...overrides,
      },
    });

    it('returns 403 when the requestor lacks an allowed role', async () => {
      const req = buildReq({ requestor: { role: 'Student' } });
      const res = makeRes();

      await controller.createStudentTask(req, res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(UserProfile.findById).not.toHaveBeenCalled();
    });

    it('returns 400 when studentId, taskId, or lessonPlanId is missing', async () => {
      const req = buildReq({ studentId: undefined });
      const res = makeRes();

      await controller.createStudentTask(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'studentId, taskId, and lessonPlanId are required',
      });
    });

    it('returns 400 when an id field is not a valid ObjectId', async () => {
      const req = buildReq({ studentId: 'not-a-valid-id' });
      const res = makeRes();

      await controller.createStudentTask(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'studentId is not a valid id' });
    });

    it('returns 400 when deadlineOffsetDays is not a number', async () => {
      const req = buildReq({ deadlineOffsetDays: 'soon' });
      const res = makeRes();

      await controller.createStudentTask(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'deadlineOffsetDays must be a number' });
    });

    it('returns 404 when the student does not exist', async () => {
      UserProfile.findById.mockReturnValue(selectResolves(null));
      Task.findById.mockReturnValue(selectResolves({ _id: TASK_ID }));
      LessonPlan.findById.mockReturnValue(selectResolves({ _id: LESSON_PLAN_ID }));
      const req = buildReq();
      const res = makeRes();

      await controller.createStudentTask(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'studentId does not exist' });
    });

    it('returns 404 when the task does not exist', async () => {
      UserProfile.findById.mockReturnValue(selectResolves({ _id: STUDENT_ID }));
      Task.findById.mockReturnValue(selectResolves(null));
      LessonPlan.findById.mockReturnValue(selectResolves({ _id: LESSON_PLAN_ID }));
      const req = buildReq();
      const res = makeRes();

      await controller.createStudentTask(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'taskId does not exist' });
    });

    it('returns 404 when the lesson plan does not exist', async () => {
      UserProfile.findById.mockReturnValue(selectResolves({ _id: STUDENT_ID }));
      Task.findById.mockReturnValue(selectResolves({ _id: TASK_ID }));
      LessonPlan.findById.mockReturnValue(selectResolves(null));
      const req = buildReq();
      const res = makeRes();

      await controller.createStudentTask(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'lessonPlanId does not exist' });
    });

    it('returns 409 when the student is already assigned this task', async () => {
      UserProfile.findById.mockReturnValue(selectResolves({ _id: STUDENT_ID }));
      Task.findById.mockReturnValue(selectResolves({ _id: TASK_ID }));
      LessonPlan.findById.mockReturnValue(selectResolves({ _id: LESSON_PLAN_ID }));
      StudentTask.findOne.mockResolvedValue({ _id: ASSIGNMENT_ID });
      const req = buildReq();
      const res = makeRes();

      await controller.createStudentTask(req, res);

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith({
        error: 'This task is already assigned to this student',
      });
    });

    it('creates and saves the assignment, computing the deadline from the offset', async () => {
      UserProfile.findById.mockReturnValue(selectResolves({ _id: STUDENT_ID }));
      Task.findById.mockReturnValue(selectResolves({ _id: TASK_ID }));
      LessonPlan.findById.mockReturnValue(selectResolves({ _id: LESSON_PLAN_ID }));
      StudentTask.findOne.mockResolvedValue(null);
      const req = buildReq({ deadlineOffsetDays: 3 });
      const res = makeRes();

      await controller.createStudentTask(req, res);

      expect(StudentTask).toHaveBeenCalledWith(
        expect.objectContaining({
          studentId: STUDENT_ID,
          taskId: TASK_ID,
          lessonPlanId: LESSON_PLAN_ID,
          status: 'incomplete',
        }),
      );
      expect(res.status).toHaveBeenCalledWith(201);
      const jsonArg = res.json.mock.calls[0][0];
      expect(jsonArg.message).toBe('Task assigned successfully');
      const deadlineMs = new Date(jsonArg.assignment.deadline).getTime();
      const timestampMs = new Date(jsonArg.assignment.assignment_timestamp).getTime();
      const threeDaysMs = 3 * 24 * 60 * 60 * 1000;
      expect(Math.abs(deadlineMs - timestampMs - threeDaysMs)).toBeLessThan(5000);
    });

    it('returns 500 when an unexpected error occurs', async () => {
      UserProfile.findById.mockImplementation(() => {
        throw new Error('DB unavailable');
      });
      const req = buildReq();
      const res = makeRes();

      await controller.createStudentTask(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'DB unavailable' });
    });
  });

  describe('getAllStudentTasks', () => {
    it('returns 403 when the requestor lacks access', async () => {
      const req = { body: { requestor: { role: 'Student' } } };
      const res = makeRes();

      await controller.getAllStudentTasks(req, res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(StudentTask.find).not.toHaveBeenCalled();
    });

    it('returns all tasks on success', async () => {
      const tasks = [{ _id: ASSIGNMENT_ID }];
      StudentTask.find.mockResolvedValue(tasks);
      const req = { body: { requestor: ALLOWED_REQUESTOR } };
      const res = makeRes();

      await controller.getAllStudentTasks(req, res);

      expect(StudentTask.find).toHaveBeenCalledWith();
      expect(res.json).toHaveBeenCalledWith(tasks);
    });

    it('returns 500 when the query fails', async () => {
      StudentTask.find.mockRejectedValue(new Error('boom'));
      const req = { body: { requestor: ALLOWED_REQUESTOR } };
      const res = makeRes();

      await controller.getAllStudentTasks(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'boom' });
    });
  });

  describe('getTasksByStudent', () => {
    it('returns 403 when the requestor lacks access', async () => {
      const req = { body: { requestor: { role: 'Student' } }, params: { studentId: STUDENT_ID } };
      const res = makeRes();

      await controller.getTasksByStudent(req, res);

      expect(res.status).toHaveBeenCalledWith(403);
    });

    it('returns 400 for an invalid studentId param', async () => {
      const req = {
        body: { requestor: ALLOWED_REQUESTOR },
        params: { studentId: 'invalid' },
      };
      const res = makeRes();

      await controller.getTasksByStudent(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'studentId is not a valid id' });
    });

    it('returns tasks scoped to the student', async () => {
      const tasks = [{ _id: ASSIGNMENT_ID, studentId: STUDENT_ID }];
      StudentTask.find.mockResolvedValue(tasks);
      const req = {
        body: { requestor: ALLOWED_REQUESTOR },
        params: { studentId: STUDENT_ID },
      };
      const res = makeRes();

      await controller.getTasksByStudent(req, res);

      expect(StudentTask.find).toHaveBeenCalledWith({ studentId: STUDENT_ID });
      expect(res.json).toHaveBeenCalledWith(tasks);
    });

    it('returns 500 when the query fails', async () => {
      StudentTask.find.mockRejectedValue(new Error('boom'));
      const req = {
        body: { requestor: ALLOWED_REQUESTOR },
        params: { studentId: STUDENT_ID },
      };
      const res = makeRes();

      await controller.getTasksByStudent(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
    });
  });

  describe('updateStudentTask', () => {
    const buildReq = (overrides = {}) => ({
      body: { requestor: ALLOWED_REQUESTOR, status: 'in_progress', ...overrides.body },
      params: { id: ASSIGNMENT_ID, ...overrides.params },
    });

    it('returns 403 when the requestor lacks access', async () => {
      const req = buildReq({ body: { requestor: { role: 'Student' } } });
      const res = makeRes();

      await controller.updateStudentTask(req, res);

      expect(res.status).toHaveBeenCalledWith(403);
    });

    it('returns 400 for an invalid id param', async () => {
      const req = buildReq({ params: { id: 'invalid' } });
      const res = makeRes();

      await controller.updateStudentTask(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'id is not a valid id' });
    });

    it('returns 400 for an unrecognized status value', async () => {
      const req = buildReq({ body: { status: 'not_a_status' } });
      const res = makeRes();

      await controller.updateStudentTask(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json.mock.calls[0][0].error).toMatch(/status must be one of/);
    });

    it('returns 404 when the task is not found', async () => {
      StudentTask.findByIdAndUpdate.mockResolvedValue(null);
      const req = buildReq();
      const res = makeRes();

      await controller.updateStudentTask(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ message: 'Task not found' });
    });

    it('clears completedAt and skips StudentAtom when status is not completed', async () => {
      const updatedTask = {
        _id: ASSIGNMENT_ID,
        studentId: STUDENT_ID,
        taskId: TASK_ID,
        status: 'in_progress',
      };
      StudentTask.findByIdAndUpdate.mockResolvedValue(updatedTask);
      const req = buildReq({ body: { status: 'in_progress' } });
      const res = makeRes();

      await controller.updateStudentTask(req, res);

      expect(StudentTask.findByIdAndUpdate).toHaveBeenCalledWith(
        ASSIGNMENT_ID,
        expect.objectContaining({ status: 'in_progress', completedAt: null }),
        { new: true, runValidators: true },
      );
      expect(Task.findById).not.toHaveBeenCalled();
      expect(StudentAtom.findOneAndUpdate).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith({
        message: 'Task updated successfully',
        task: updatedTask,
      });
    });

    it('sets completedAt and upserts the linked atom (not the task id) on completion', async () => {
      const ATOM_ID = '507f1f77bcf86cd799439099';
      const updatedTask = {
        _id: ASSIGNMENT_ID,
        studentId: STUDENT_ID,
        taskId: TASK_ID,
        status: 'completed',
      };
      StudentTask.findByIdAndUpdate.mockResolvedValue(updatedTask);
      Task.findById.mockReturnValue({
        select: jest
          .fn()
          .mockReturnValue({ lean: jest.fn().mockResolvedValue({ atomId: ATOM_ID }) }),
      });
      StudentAtom.findOneAndUpdate.mockResolvedValue({});
      const req = buildReq({ body: { status: 'completed' } });
      const res = makeRes();

      await controller.updateStudentTask(req, res);

      const [, taskUpdate] = StudentTask.findByIdAndUpdate.mock.calls[0];
      expect(taskUpdate.completedAt).toBeInstanceOf(Date);
      expect(Task.findById).toHaveBeenCalledWith(TASK_ID);
      expect(StudentAtom.findOneAndUpdate).toHaveBeenCalledWith(
        { studentId: STUDENT_ID, atomId: ATOM_ID },
        {
          $set: { status: 'completed', completedAt: taskUpdate.completedAt },
          $setOnInsert: { assignedBy: ALLOWED_REQUESTOR.requestorId },
        },
        { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
      );
      expect(res.status).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Task updated successfully' }),
      );
    });

    it('skips the StudentAtom upsert when the task has no linked atom', async () => {
      StudentTask.findByIdAndUpdate.mockResolvedValue({
        _id: ASSIGNMENT_ID,
        studentId: STUDENT_ID,
        taskId: TASK_ID,
        status: 'completed',
      });
      Task.findById.mockReturnValue({
        select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue({ _id: TASK_ID }) }),
      });
      const req = buildReq({ body: { status: 'completed' } });
      const res = makeRes();

      await controller.updateStudentTask(req, res);

      expect(StudentAtom.findOneAndUpdate).not.toHaveBeenCalled();
      expect(res.status).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Task updated successfully' }),
      );
    });

    it('returns 500 when the update fails', async () => {
      StudentTask.findByIdAndUpdate.mockRejectedValue(new Error('update failed'));
      const req = buildReq();
      const res = makeRes();

      await controller.updateStudentTask(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'update failed' });
    });
  });
});
