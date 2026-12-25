const EducationTask = require('../models/educationTask');
const { mockReq, mockRes } = require('../test');
const studentTaskController = require('./studentTaskController');

const TASK_ID = '507f1f77bcf86cd799439011';
const STUDENT_ID = '65cf6c3706d8ac105827bb2e';

const mockFindOne = (result) => {
  const query = {
    populate: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(result),
  };
  return jest.spyOn(EducationTask, 'findOne').mockReturnValue(query);
};

const mockFind = (result) => {
  const query = {
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(result),
  };
  return jest.spyOn(EducationTask, 'find').mockReturnValue(query);
};

describe('studentTaskController - getStudentTaskById', () => {
  let getStudentTaskById;

  beforeEach(() => {
    ({ getStudentTaskById } = studentTaskController());
    mockReq.params = { taskId: TASK_ID };
    mockReq.user = { requestorId: STUDENT_ID };
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  test('returns 401 without an authenticated user', async () => {
    mockReq.user = undefined;
    await getStudentTaskById(mockReq, mockRes);
    expect(mockRes.status).toHaveBeenCalledWith(401);
  });

  test('returns 400 for an invalid task id', async () => {
    mockReq.params = { taskId: '1' };
    await getStudentTaskById(mockReq, mockRes);
    expect(mockRes.status).toHaveBeenCalledWith(400);
  });

  test("returns 404 when the task is not the requestor's", async () => {
    const findOne = mockFindOne(null);
    await getStudentTaskById(mockReq, mockRes);
    expect(String(findOne.mock.calls[0][0].studentId)).toBe(STUDENT_ID);
    expect(mockRes.status).toHaveBeenCalledWith(404);
  });

  test('returns the task with its lesson plan tasks', async () => {
    mockFindOne({ _id: TASK_ID, name: 'Essay', lessonPlanId: { _id: 'lp1' }, atomIds: [] });
    mockFind([{ _id: TASK_ID }]);
    await getStudentTaskById(mockReq, mockRes);
    expect(mockRes.status).toHaveBeenCalledWith(200);
    expect(mockRes.json).toHaveBeenCalledWith({
      task: { _id: TASK_ID, name: 'Essay', lessonPlan: { _id: 'lp1' }, atoms: [] },
      lessonPlanTasks: [{ _id: TASK_ID }],
    });
  });

  test('returns 500 when the query fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(EducationTask, 'findOne').mockImplementation(() => {
      throw new Error('db');
    });
    await getStudentTaskById(mockReq, mockRes);
    expect(mockRes.status).toHaveBeenCalledWith(500);
  });
});
