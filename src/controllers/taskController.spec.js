// Utility to aid in testing
jest.mock('../utilities/permissions', () => ({
  hasPermission: jest.fn(),
}));

jest.mock('../utilities/emailSender', () => jest.fn());

const taskHelperMethods = {
  getTasksForTeams: jest.fn(),
  getTasksForSingleUser: jest.fn(),
};
jest.mock('../helpers/taskHelper', () => () => ({ ...taskHelperMethods }));

const flushPromises = () => new Promise(setImmediate);
const { mockReq, mockRes, assertResMock } = require('../test');
const { hasPermission } = require('../utilities/permissions');
const emailSender = require('../utilities/emailSender');

// controller to test

// MongoDB Model imports
const Task = require('../models/task');
const TaskChangeLog = require('../models/taskChangeLog');
const Project = require('../models/project');
const UserProfile = require('../models/userProfile');
const TaskChangeTracker = require('../middleware/taskChangeTracker');
const WBS = require('../models/wbs');
const FollowUp = require('../models/followUp');
const taskController = require('./taskController');

// ----------- minimal chainable helpers for new controller code -----------
function makeFindChain({ data, reject } = {}) {
  // Mocks: Task.find(...).populate().lean()
  const chain = {
    populate: jest.fn().mockReturnThis(),
    lean: reject ? jest.fn().mockRejectedValue(reject) : jest.fn().mockResolvedValue(data),
  };
  return chain;
}

function makeFindByIdChain({ data, reject } = {}) {
  // Mocks: Task.findById(...).populate().lean()
  const chain = {
    populate: jest.fn().mockReturnThis(),
    lean: reject ? jest.fn().mockRejectedValue(reject) : jest.fn().mockResolvedValue(data),
  };
  return chain;
}

function makeAggregateChain({ result } = {}) {
  // Mocks: Task.aggregate().match().lookup()...project().allowDiskUse(true)
  const chain = {
    match: jest.fn().mockReturnThis(),
    lookup: jest.fn().mockReturnThis(),
    unwind: jest.fn().mockReturnThis(),
    addFields: jest.fn().mockReturnThis(),
    project: jest.fn().mockReturnThis(),
    allowDiskUse: jest.fn().mockResolvedValue(result || []),
  };
  return chain;
}
// ------------------------------------------------------------------------

const makeSut = () => {
  const {
    getTasks,
    getWBSId,
    importTask,
    postTask,
    updateNum,
    moveTask,
    deleteTask,
    deleteTaskByWBS,
    updateTask,
    swap,
    getTaskById,
    fixTasks,
    updateAllParents,
    getTasksByUserId,
    sendReviewReq,
    getTasksForTeamsByUser,
    updateTaskStatus,
    getResolvedTasks,
    getTaskChangeLogs,
    getUserTaskChangeLogs,
  } = taskController(Task);

  return {
    getTasks,
    getWBSId,
    importTask,
    postTask,
    updateNum,
    moveTask,
    deleteTask,
    deleteTaskByWBS,
    updateTask,
    swap,
    getTaskById,
    fixTasks,
    updateAllParents,
    getTasksByUserId,
    sendReviewReq,
    getTasksForTeamsByUser,
    updateTaskStatus,
    getResolvedTasks,
    getTaskChangeLogs,
    getUserTaskChangeLogs,
  };
};

describe('Unit Tests for taskController.js', () => {
  afterAll(() => {
    jest.resetAllMocks();
  });

  describe('getTasks function', () => {
    afterEach(() => {
      jest.clearAllMocks();
    });

    test('Returns 200 on successfully querying the document', async () => {
      const { getTasks } = makeSut();
      const mockData = [{ _id: '1', taskName: 'A', createdBy: null }];

      const chain = makeFindChain({ data: mockData });
      const taskFindSpy = jest.spyOn(Task, 'find').mockReturnValueOnce(chain);

      const response = await getTasks(mockReq, mockRes);
      await flushPromises();

      // controller adds creatorName (undefined)
      const expected = mockData.map((t) => ({ ...t, creatorName: undefined }));
      assertResMock(200, expected, response, mockRes);
      expect(taskFindSpy).toHaveBeenCalled();
      expect(taskFindSpy).toHaveBeenCalledTimes(1);
      expect(chain.populate).toHaveBeenCalled();
      expect(chain.lean).toHaveBeenCalled();
    });

    test('Returns 404 on error', async () => {
      const { getTasks } = makeSut();
      const error = new Error('some random error');

      const chain = makeFindChain({ reject: error });
      const taskFindSpy = jest.spyOn(Task, 'find').mockReturnValueOnce(chain);

      const response = await getTasks(mockReq, mockRes);
      await flushPromises();

      assertResMock(404, error, response, mockRes);
      expect(taskFindSpy).toHaveBeenCalled();
      expect(taskFindSpy).toHaveBeenCalledTimes(1);
    });

    test('Hides deadlineCount when the user lacks task extension count permission', async () => {
      const { getTasks } = makeSut();
      const mockData = [{ _id: '1', taskName: 'A', deadlineCount: 5, createdBy: null }];
      const chain = makeFindChain({ data: mockData });
      jest.spyOn(Task, 'find').mockReturnValueOnce(chain);
      hasPermission.mockResolvedValue(false);

      const response = await getTasks(mockReq, mockRes);
      await flushPromises();

      const expected = mockData.map((t) => ({ ...t, creatorName: undefined }));
      delete expected[0].deadlineCount;
      assertResMock(200, expected, response, mockRes);
      expect(chain.populate).toHaveBeenCalled();
    });
  });

  describe('getWBSId function', () => {
    afterEach(() => {
      jest.clearAllMocks();
    });

    test('Returns 200 on successfully querying the document', async () => {
      const { getWBSId } = makeSut();
      const mockData = 'some random data';

      const wbsFindByIdSpy = jest.spyOn(WBS, 'findById').mockResolvedValueOnce(mockData);

      const response = await getWBSId(mockReq, mockRes);
      await flushPromises();

      assertResMock(200, mockData, response, mockRes);
      expect(wbsFindByIdSpy).toHaveBeenCalled();
      expect(wbsFindByIdSpy).toHaveBeenCalledTimes(1);
    });

    test('Returns 404 on error', async () => {
      const { getWBSId } = makeSut();
      const error = new Error('some random error');

      const wbsFindByIdSpy = jest.spyOn(WBS, 'findById').mockRejectedValueOnce(error);

      const response = await getWBSId(mockReq, mockRes);
      await flushPromises();

      assertResMock(404, error, response, mockRes);
      expect(wbsFindByIdSpy).toHaveBeenCalled();
      expect(wbsFindByIdSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('importTasks function()', () => {
    afterEach(() => {
      jest.clearAllMocks();
    });

    test('Return 403 if `importTask` permission is missing', async () => {
      const { importTask } = makeSut();
      hasPermission.mockResolvedValueOnce(false);

      const error = { error: 'You are not authorized to create new Task.' };

      const response = await importTask(mockReq, mockRes);
      await flushPromises();

      assertResMock(403, error, response, mockRes);
    });

    test('Return 201 on successful import operation', async () => {
      const { importTask } = makeSut();
      hasPermission.mockResolvedValueOnce(true);

      mockReq.params.wbs = 'wbs123';
      mockReq.body.list = [
        {
          _id: 'mongoDB-Id',
          num: '1',
          level: 1,
          parentId1: null,
          parentId2: null,
          parentId3: null,
          mother: null,
          resources: ['parth|userId123|parthProfilePic', 'test|test123|testProfilePic'],
        },
      ];

      const saveMock = jest
        .fn()
        .mockImplementation(() => Promise.resolve({ _id: '1', wbsId: 'wbs123' }));
      const TaskConstructorSpy = jest.spyOn(Task.prototype, 'save').mockImplementation(saveMock);

      const data = 'done';

      const response = await importTask(mockReq, mockRes);
      await flushPromises();

      assertResMock(201, data, response, mockRes);
      expect(TaskConstructorSpy).toBeCalled();
    });

    test('Return 400 on encountering any error while saving task', async () => {
      const { importTask } = makeSut();
      hasPermission.mockResolvedValueOnce(true);

      mockReq.params.wbs = 'wbs123';
      mockReq.body.list = [
        {
          _id: 'mongoDB-Id',
          num: '1',
          level: 1,
          parentId1: null,
          parentId2: null,
          parentId3: null,
          mother: null,
          resources: ['parth|userId123|parthProfilePic', 'test|test123|testProfilePic'],
        },
      ];

      const error = new Error('error while saving');

      const saveMock = jest.fn().mockImplementation(() => Promise.reject(error));
      const TaskConstructorSpy = jest.spyOn(Task.prototype, 'save').mockImplementation(saveMock);

      const response = await importTask(mockReq, mockRes);
      await flushPromises();

      assertResMock(400, error, response, mockRes);
      expect(TaskConstructorSpy).toBeCalled();
    });
  });

  describe('postTask function()', () => {
    afterEach(() => {
      jest.clearAllMocks();
    });

    test('Return 403 if `postTask` permission is missing', async () => {
      const { postTask } = makeSut();
      hasPermission.mockResolvedValueOnce(false);

      const error = { error: 'You are not authorized to create new Task.' };

      const response = await postTask(mockReq, mockRes);
      await flushPromises();

      assertResMock(403, error, response, mockRes);
    });

    test.each([
      [{ taskName: undefined, isActive: true }, 'Task Name, Active status are mandatory fields'],
      [
        { taskName: 'some task name', isActive: undefined },
        'Task Name, Active status are mandatory fields',
      ],
      [
        { taskName: undefined, isActive: undefined },
        'Task Name, Active status are mandatory fields',
      ],
    ])('Return 400 if any required field is missing', async (body, expectedError) => {
      const { postTask } = makeSut();
      hasPermission.mockResolvedValueOnce(true);

      // Set the request body based on the current test case
      mockReq.body.taskName = body.taskName;
      mockReq.body.isActive = body.isActive;

      const error = { error: expectedError };

      const response = await postTask(mockReq, mockRes);
      await flushPromises();

      assertResMock(400, error, response, mockRes);
    });
    test('Return 201 on successful task creation', async () => {
      const { postTask } = makeSut();
      const originalBody = { ...mockReq.body };

      hasPermission.mockResolvedValueOnce(true);

      mockReq.params.id = 'wbs123';
      mockReq.body = {
        ...mockReq.body,
        taskName: 'Test Task',
        isActive: true,
        category: 'General',
        requestor: {
          requestorId: 'user123',
        },
      };

      const savedTask = {
        _id: 'task123',
      };

      const populatedTask = {
        _id: 'task123',
        taskName: 'Test Task',
        createdBy: {
          firstName: 'Test',
          lastName: 'User',
          email: 'test@example.com',
        },
      };

      jest.spyOn(Task, 'find').mockResolvedValueOnce([]);

      jest.spyOn(Task.prototype, 'save').mockResolvedValueOnce(savedTask);

      const mockWbs = {
        projectId: 'project123',
        modifiedDatetime: null,
        save: jest.fn().mockResolvedValue(true),
      };

      const mockProject = {
        category: 'General',
        modifiedDatetime: null,
        save: jest.fn().mockResolvedValue(true),
      };

      const wbsFindByIdSpy = jest.spyOn(WBS, 'findById').mockResolvedValue(mockWbs);
      const projectFindByIdSpy = jest.spyOn(Project, 'findById').mockResolvedValue(mockProject);

      const taskFindByIdChain = {
        populate: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(populatedTask),
      };

      jest.spyOn(Task, 'findById').mockReturnValue(taskFindByIdChain);

      await postTask(mockReq, mockRes);
      await flushPromises();

      expect(WBS.findById).toHaveBeenCalledWith('wbs123');
      expect(Project.findById).toHaveBeenCalledWith('project123');
      expect(mockWbs.save).toHaveBeenCalled();
      expect(mockProject.save).toHaveBeenCalled();
      expect(mockRes.status).toHaveBeenCalledWith(201);
      expect(mockRes.send).toHaveBeenCalledWith(populatedTask);
      wbsFindByIdSpy.mockRestore();
      projectFindByIdSpy.mockRestore();
      mockReq.body = originalBody;
    });
    test('Return 400 when parent task does not exist', async () => {
      const { postTask } = makeSut();
      const originalBody = { ...mockReq.body };

      hasPermission.mockResolvedValueOnce(true);

      mockReq.params.id = 'wbs123';
      mockReq.body = {
        ...mockReq.body,
        taskName: 'Child Task',
        isActive: true,
        mother: 'parent123',
        requestor: {
          requestorId: 'user123',
        },
      };

      const taskFindByIdSpy = jest.spyOn(Task, 'findById').mockResolvedValueOnce(null);

      await postTask(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(400);
      expect(mockRes.send).toHaveBeenCalledWith({
        error: 'Invalid parent task ID provided.',
      });

      mockReq.body = originalBody;
      taskFindByIdSpy.mockRestore();
    });
    test('Return 201 when creating child task with existing siblings', async () => {
      const { postTask } = makeSut();
      const originalBody = { ...mockReq.body };

      hasPermission.mockResolvedValueOnce(true);

      mockReq.params.id = 'wbs123';
      mockReq.body = {
        ...mockReq.body,
        taskName: 'Child Task',
        isActive: true,
        mother: 'parent123',
        category: 'General',
        requestor: {
          requestorId: 'user123',
        },
      };

      const parentTask = {
        _id: 'parent123',
        level: 1,
        num: '1',
      };

      const siblings = [{ num: '1.1' }, { num: '1.2' }];

      const savedTask = {
        _id: 'task123',
      };

      const populatedTask = {
        _id: 'task123',
        taskName: 'Child Task',
      };

      const taskFindByIdChain = {
        populate: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(populatedTask),
      };

      const taskFindByIdSpy = jest
        .spyOn(Task, 'findById')
        .mockResolvedValueOnce(parentTask)
        .mockReturnValueOnce(taskFindByIdChain);

      const taskFindSpy = jest.spyOn(Task, 'find').mockResolvedValueOnce(siblings);
      const taskSaveSpy = jest.spyOn(Task.prototype, 'save').mockResolvedValueOnce(savedTask);

      const mockWbs = {
        projectId: 'project123',
        modifiedDatetime: null,
        save: jest.fn().mockResolvedValue(true),
      };

      const mockProject = {
        category: 'General',
        modifiedDatetime: null,
        save: jest.fn().mockResolvedValue(true),
      };

      const wbsFindByIdSpy = jest.spyOn(WBS, 'findById').mockResolvedValue(mockWbs);
      const projectFindByIdSpy = jest.spyOn(Project, 'findById').mockResolvedValue(mockProject);

      await postTask(mockReq, mockRes);
      await flushPromises();

      expect(Task.find).toHaveBeenCalledWith({ mother: 'parent123' });
      expect(mockRes.status).toHaveBeenCalledWith(201);
      expect(mockRes.send).toHaveBeenCalledWith(populatedTask);

      taskFindByIdSpy.mockRestore();
      taskFindSpy.mockRestore();
      taskSaveSpy.mockRestore();
      wbsFindByIdSpy.mockRestore();
      projectFindByIdSpy.mockRestore();
      mockReq.body = originalBody;
    });
    test('Return 201 when creating first child task under a parent', async () => {
      const { postTask } = makeSut();
      const originalBody = { ...mockReq.body };

      hasPermission.mockResolvedValueOnce(true);

      mockReq.params.id = 'wbs123';
      mockReq.body = {
        ...mockReq.body,
        taskName: 'First Child Task',
        isActive: true,
        mother: 'parent123',
        category: 'General',
        requestor: {
          requestorId: 'user123',
        },
      };

      const parentTask = {
        _id: 'parent123',
        level: 1,
        num: '1',
      };

      const savedTask = {
        _id: 'task123',
      };

      const populatedTask = {
        _id: 'task123',
        taskName: 'First Child Task',
      };

      const taskFindByIdChain = {
        populate: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(populatedTask),
      };

      const taskFindByIdSpy = jest
        .spyOn(Task, 'findById')
        .mockResolvedValueOnce(parentTask)
        .mockReturnValueOnce(taskFindByIdChain);

      const taskFindSpy = jest.spyOn(Task, 'find').mockResolvedValueOnce([]);
      const taskSaveSpy = jest.spyOn(Task.prototype, 'save').mockResolvedValueOnce(savedTask);

      const mockWbs = {
        projectId: 'project123',
        modifiedDatetime: null,
        save: jest.fn().mockResolvedValue(true),
      };

      const mockProject = {
        category: 'General',
        modifiedDatetime: null,
        save: jest.fn().mockResolvedValue(true),
      };

      const wbsFindByIdSpy = jest.spyOn(WBS, 'findById').mockResolvedValue(mockWbs);
      const projectFindByIdSpy = jest.spyOn(Project, 'findById').mockResolvedValue(mockProject);

      await postTask(mockReq, mockRes);
      await flushPromises();

      expect(Task.find).toHaveBeenCalledWith({ mother: 'parent123' });
      expect(mockRes.status).toHaveBeenCalledWith(201);
      expect(mockRes.send).toHaveBeenCalledWith(populatedTask);

      taskFindByIdSpy.mockRestore();
      taskFindSpy.mockRestore();
      taskSaveSpy.mockRestore();
      wbsFindByIdSpy.mockRestore();
      projectFindByIdSpy.mockRestore();
      mockReq.body = originalBody;
    });
    // TODO: Fix
    // ... (unchanged commented tests)
  });

  describe('updateNum function()', () => {
    afterEach(() => {
      jest.clearAllMocks();
    });

    test('Return 403 if `updateNum` permission is missing', async () => {
      const { updateNum } = makeSut();
      hasPermission.mockResolvedValueOnce(false);

      const error = { error: 'You are not authorized to create new projects.' };

      const response = await updateNum(mockReq, mockRes);
      await flushPromises();

      assertResMock(403, error, response, mockRes);
    });

    test('Return 400 if `nums` is missing from the request body', async () => {
      const { updateNum } = makeSut();
      hasPermission.mockResolvedValueOnce(true);

      const error = { error: 'Num is a mandatory fields' };
      mockReq.body.nums = null;

      const response = await updateNum(mockReq, mockRes);
      await flushPromises();

      assertResMock(400, error, response, mockRes);
    });

    test('Return 200 on successful update - nums is empty array', async () => {
      const { updateNum } = makeSut();
      hasPermission.mockResolvedValueOnce(true);

      mockReq.body.nums = [];

      const response = await updateNum(mockReq, mockRes);
      await flushPromises();

      assertResMock(200, true, response, mockRes);
    });

    test('Return 200 on successful update - nums is not an empty array', async () => {
      const { updateNum } = makeSut();
      hasPermission.mockResolvedValueOnce(true);

      mockReq.body.nums = [
        {
          id: 'sample-id',
          num: 'sample-num',
        },
      ];

      const mockDataForTaskFindByIdSpy = {
        num: 0,
        save: jest.fn().mockResolvedValue({}),
      };

      const taskFindByIdSpy = jest.spyOn(Task, 'findById').mockImplementation((id, callback) => {
        callback(null, mockDataForTaskFindByIdSpy);
      });

      const mockDataForTaskFindSpy = [];
      const taskFindSpy = jest.spyOn(Task, 'find').mockResolvedValueOnce(mockDataForTaskFindSpy);

      const response = await updateNum(mockReq, mockRes);
      await flushPromises();

      assertResMock(200, true, response, mockRes);
      expect(taskFindSpy).toBeCalled();
      expect(taskFindByIdSpy).toBeCalled();
    });

    test('Return 404 if error occurs on Task.find()', async () => {
      const { updateNum } = makeSut();
      hasPermission.mockResolvedValueOnce(true);

      mockReq.body.nums = [
        {
          id: 'sample-id',
          num: 'sample-num',
        },
      ];

      const mockDataForTaskFindByIdSpy = {
        num: 0,
        save: jest.fn().mockResolvedValue({}),
      };

      const taskFindByIdSpy = jest.spyOn(Task, 'findById').mockImplementation((id, callback) => {
        callback(null, mockDataForTaskFindByIdSpy);
      });

      const mockError = new Error({ error: 'some error occurred' });
      const taskFindSpy = jest.spyOn(Task, 'find').mockRejectedValueOnce(mockError);

      const response = await updateNum(mockReq, mockRes);
      await flushPromises();

      assertResMock(404, mockError, response, mockRes);
      expect(taskFindSpy).toBeCalled();
      expect(taskFindByIdSpy).toBeCalled();
    });

    test('Return 400 if error occurs while saving a Task within Task.findById()', async () => {
      const { updateNum } = makeSut();
      hasPermission.mockResolvedValueOnce(true);

      mockReq.body.nums = [
        {
          id: 'sample-id',
          num: 'sample-num',
        },
      ];

      const mockError = new Error({ error: 'some error occurred' });

      const mockDataForTaskFindByIdSpy = {
        num: 0,
        save: jest.fn().mockRejectedValueOnce(mockError),
      };

      const taskFindByIdSpy = jest.spyOn(Task, 'findById').mockImplementation((id, callback) => {
        callback(null, mockDataForTaskFindByIdSpy);
      });

      const mockDataForTaskFindSpy = [];
      const taskFindSpy = jest.spyOn(Task, 'find').mockResolvedValueOnce(mockDataForTaskFindSpy);

      const response = await updateNum(mockReq, mockRes);
      await flushPromises();

      assertResMock(400, mockError, response, mockRes);
      expect(taskFindSpy).toBeCalled();
      expect(taskFindByIdSpy).toBeCalled();
    });
  });

  describe('moveTask function()', () => {
    afterEach(() => {
      jest.clearAllMocks();
    });

    test('Return 400 if either `fromNum` or `toNum` is missing in request body', async () => {
      const { moveTask } = makeSut();

      const error = { error: 'taskId, fromNum and toNum are mandatory fields' };
      mockReq.body.fromNum = null;

      const response = await moveTask(mockReq, mockRes);
      await flushPromises();

      assertResMock(400, error, response, mockRes);
    });

    test('Return 200 on successful exeecution', async () => {
      const { moveTask } = makeSut();

      const requestData = {
        body: {
          taskId: 'task1',
          fromNum: '1.0',
          toNum: '2.0',
        },
      };

      mockReq.body = {
        ...mockReq.body,
        ...requestData.body,
      };

      const taskFindSpy = jest.spyOn(Task, 'find').mockResolvedValue([
        { _id: 'task1', num: '1', save: jest.fn().mockResolvedValue({}) },
        { _id: 'task2', num: '2', save: jest.fn().mockResolvedValue({}) },
      ]);

      mockReq.params.wbsId = 'someWbsId';

      const response = await moveTask(mockReq, mockRes);
      await flushPromises();

      assertResMock(200, 'Success!', response, mockRes);
      expect(taskFindSpy).toBeCalled();
      const [movedTask, unchangedTask] = await taskFindSpy.mock.results[0].value;

      expect(movedTask.num).toBe('2');
      expect(movedTask.save).toHaveBeenCalledTimes(1);

      expect(unchangedTask.num).toBe('2');
      expect(unchangedTask.save).not.toHaveBeenCalled();
    });
    test('Moves a parent and its children without renumbering unrelated tasks', async () => {
      const { moveTask } = makeSut();

      mockReq.body = {
        taskId: 'parent1',
        fromNum: '3',
        toNum: '1',
      };
      mockReq.params.wbsId = 'someWbsId';

      const parent = {
        _id: 'parent1',
        num: '3',
        save: jest.fn().mockResolvedValue({}),
      };

      const child = {
        _id: 'child1',
        num: '3.1',
        mother: 'parent1',
        parentId1: 'parent1',
        save: jest.fn().mockResolvedValue({}),
      };

      const unrelatedTask = {
        _id: 'parent2',
        num: '3',
        save: jest.fn().mockResolvedValue({}),
      };

      jest.spyOn(Task, 'find').mockResolvedValue([parent, child, unrelatedTask]);

      const response = await moveTask(mockReq, mockRes);

      assertResMock(200, 'Success!', response, mockRes);

      expect(parent.num).toBe('1');
      expect(child.num).toBe('1.1');
      expect(unrelatedTask.num).toBe('3');

      expect(parent.save).toHaveBeenCalledTimes(1);
      expect(child.save).toHaveBeenCalledTimes(1);
      expect(unrelatedTask.save).not.toHaveBeenCalled();
    });
    test('Return 400 on some error', async () => {
      const { moveTask } = makeSut();

      const requestData = {
        body: {
          taskId: 'task1',
          fromNum: '1',
          toNum: '2',
        },
      };

      mockReq.body = {
        ...mockReq.body,
        ...requestData.body,
      };

      const error = new Error({ error: 'some error' });
      const taskFindSpy = jest.spyOn(Task, 'find').mockResolvedValue([
        {
          _id: 'task1',
          num: '1',
          save: jest.fn().mockRejectedValueOnce(error),
        },
        {
          _id: 'task2',
          num: '2',
          save: jest.fn().mockResolvedValue({}),
        },
      ]);

      mockReq.params.wbsId = 'someWbsId';

      const response = await moveTask(mockReq, mockRes);
      await flushPromises();

      assertResMock(400, error, response, mockRes);
      expect(taskFindSpy).toBeCalled();
    });
  });

  describe('deleteTask function()', () => {
    afterEach(() => {
      jest.clearAllMocks();
    });

    test('Return 403 if `deleteTask` permission is missing', async () => {
      const { deleteTask } = makeSut();
      hasPermission.mockResolvedValueOnce(false);

      const error = { error: 'You are not authorized to deleteTasks.' };

      const response = await deleteTask(mockReq, mockRes);
      await flushPromises();

      assertResMock(403, error, response, mockRes);
    });

    test('Return 400 if no Task found', async () => {
      const { deleteTask } = makeSut();

      const error = { error: 'No valid records found' };
      hasPermission.mockResolvedValueOnce(true);

      mockReq.params = {
        ...mockReq.params,
        taskId: 456,
        mother: 'null',
      };

      const taskFindSpy = jest.spyOn(Task, 'find').mockResolvedValue([]);
      const followUpFindOneAndDeleteSpy = jest
        .spyOn(FollowUp, 'findOneAndDelete')
        .mockResolvedValue(true);

      const response = await deleteTask(mockReq, mockRes);
      await flushPromises();

      assertResMock(400, error, response, mockRes);
      expect(taskFindSpy).toHaveBeenCalled();
      expect(followUpFindOneAndDeleteSpy).toHaveBeenCalled();
    });

    test('Return 200 on successfully deleting task', async () => {
      const { deleteTask } = makeSut();

      const message = { message: 'Task successfully deleted' };
      hasPermission.mockResolvedValueOnce(true);

      mockReq.params = {
        ...mockReq.params,
        taskId: 456,
        mother: 'null',
      };

      const taskFindSpy = jest.spyOn(Task, 'find').mockResolvedValue([
        {
          remove: jest.fn().mockImplementation(() => Promise.resolve(1)),
        },
      ]);
      const followUpFindOneAndDeleteSpy = jest
        .spyOn(FollowUp, 'findOneAndDelete')
        .mockResolvedValue(true);

      const response = await deleteTask(mockReq, mockRes);
      await flushPromises();

      assertResMock(200, message, response, mockRes);
      expect(taskFindSpy).toHaveBeenCalled();
      expect(followUpFindOneAndDeleteSpy).toHaveBeenCalled();
    });
  });

  describe('deleteTaskByWBS function()', () => {
    afterEach(() => {
      jest.clearAllMocks();
    });

    test('Return 403 if `deleteTask` permission is missing', async () => {
      const { deleteTaskByWBS } = makeSut();
      hasPermission.mockResolvedValueOnce(false);

      const error = { error: 'You are not authorized to deleteTasks.' };

      const response = await deleteTaskByWBS(mockReq, mockRes);
      await flushPromises();

      assertResMock(403, error, response, mockRes);
    });

    test('Return 400 if no Task found', async () => {
      const { deleteTaskByWBS } = makeSut();

      const error = { error: 'No valid records found' };
      hasPermission.mockResolvedValueOnce(true);

      mockReq.params = {
        ...mockReq.params,
        wbsId: 456,
      };

      const taskFindSpy = jest.spyOn(Task, 'find').mockImplementation((query, callback) => {
        callback(null, []);
        return {
          catch: jest.fn(),
        };
      });

      const response = await deleteTaskByWBS(mockReq, mockRes);
      await flushPromises();

      assertResMock(400, error, response, mockRes);
      expect(taskFindSpy).toHaveBeenCalled();
    });

    test('Return 400 if Task.find fails', async () => {
      const { deleteTaskByWBS } = makeSut();

      const expectedError = new Error('Database error');
      hasPermission.mockResolvedValueOnce(true);

      mockReq.params = {
        ...mockReq.params,
        wbsId: 456,
      };

      const taskFindSpy = jest.spyOn(Task, 'find').mockImplementation((query, callback) => {
        callback(expectedError, null);
        return {
          catch: jest.fn((catchCallback) => {
            catchCallback(expectedError);
            return Promise.resolve();
          }),
        };
      });

      const response = await deleteTaskByWBS(mockReq, mockRes);
      await flushPromises();

      assertResMock(400, expectedError, response, mockRes);
      expect(taskFindSpy).toHaveBeenCalled();
    });

    test('Return 200 on successfully deleting task', async () => {
      const { deleteTaskByWBS } = makeSut();

      const message = { message: ' Tasks were successfully deleted' };
      hasPermission.mockResolvedValueOnce(true);

      mockReq.params = {
        ...mockReq.params,
        wbsId: 456,
      };

      const taskFindSpy = jest.spyOn(Task, 'find').mockImplementation((query, callback) => {
        callback(null, [
          {
            remove: jest.fn().mockImplementation(() => Promise.resolve(1)),
          },
        ]);
        return {
          catch: jest.fn(),
        };
      });

      const followUpFindOneAndDeleteSpy = jest
        .spyOn(FollowUp, 'findOneAndDelete')
        .mockResolvedValue(true);

      const response = await deleteTaskByWBS(mockReq, mockRes);
      await flushPromises();

      assertResMock(200, message, response, mockRes);
      expect(taskFindSpy).toHaveBeenCalled();
      expect(followUpFindOneAndDeleteSpy).toHaveBeenCalled();
    });
  });

  describe('updateTask function()', () => {
    const mockedTask = {
      wbs: 111,
    };
    const mockedWBS = {
      projectId: 111,
      modifiedDatetime: new Date(),
      save: jest.fn(),
    };
    const mockedProject = {
      projectId: 111,
      modifiedDatetime: new Date(),
      save: jest.fn(),
    };

    afterEach(() => {
      jest.clearAllMocks();
    });

    test('Return 403 if `updateTask` permission is missing', async () => {
      const { updateTask } = makeSut();
      hasPermission.mockResolvedValueOnce(false);

      const error = { error: 'You are not authorized to update Task.' };

      const response = await updateTask(mockReq, mockRes);
      await flushPromises();

      assertResMock(403, error, response, mockRes);
    });

    test('Return 200 on successful update', async () => {
      const { updateTask } = makeSut();

      hasPermission.mockResolvedValueOnce(true);

      mockReq.params = {
        ...mockReq.params,
        taskId: 456,
      };

      const taskFindByIdSpy = jest
        .spyOn(Task, 'findById')
        .mockResolvedValue({ toObject: () => ({ ...mockedTask }) });
      const taskFindOneAndUpdateSpy = jest
        .spyOn(Task, 'findOneAndUpdate')
        .mockResolvedValueOnce({ toObject: () => ({ ...mockedTask }) });
      const wbsFindByIdSpy = jest.spyOn(WBS, 'findById').mockResolvedValue(mockedWBS);
      const projectFindByIdSpy = jest.spyOn(Project, 'findById').mockResolvedValue(mockedProject);

      // Ensure a valid user is returned so TaskChangeTracker.logChanges runs
      jest.spyOn(UserProfile, 'findById').mockImplementation(() => ({
        maxTimeMS: jest.fn().mockResolvedValue({
          _id: 'u1',
          firstName: 'Test',
          lastName: 'User',
          email: 'test@example.com',
        }),
      }));
      const logSpy = jest.spyOn(TaskChangeTracker, 'logChanges').mockResolvedValue([]);

      const response = await updateTask(mockReq, mockRes);
      await flushPromises();

      // Ensure change logging was attempted
      expect(logSpy).toHaveBeenCalled();

      // assertResMock(201, null, response, mockRes);
      expect(mockRes.status).toBeCalledWith(201);
      expect(response).toBeUndefined();
      expect(taskFindByIdSpy).toHaveBeenCalled();
      expect(taskFindOneAndUpdateSpy).toHaveBeenCalled();
      expect(wbsFindByIdSpy).toHaveBeenCalled();
      expect(projectFindByIdSpy).toHaveBeenCalled();
    });

    describe('estimated hours change count (deadlineCount)', () => {
      const runUpdate = async (oldEstimatedHours, body, oldDeadlineCount = 0) => {
        const { updateTask } = makeSut();
        hasPermission.mockResolvedValueOnce(true);
        mockReq.params = { ...mockReq.params, taskId: 456 };
        mockReq.body = { ...mockReq.body, ...body };
        jest.spyOn(Task, 'findById').mockResolvedValue({
          estimatedHours: oldEstimatedHours,
          deadlineCount: oldDeadlineCount,
          toObject: () => ({
            ...mockedTask,
            estimatedHours: oldEstimatedHours,
            deadlineCount: oldDeadlineCount,
          }),
        });
        const updateSpy = jest
          .spyOn(Task, 'findOneAndUpdate')
          .mockImplementationOnce((_, update) =>
            Promise.resolve({ toObject: () => ({ ...mockedTask, ...update }) }),
          );
        jest.spyOn(WBS, 'findById').mockResolvedValue(mockedWBS);
        jest.spyOn(Project, 'findById').mockResolvedValue(mockedProject);
        jest.spyOn(UserProfile, 'findById').mockImplementation(() => ({
          maxTimeMS: jest.fn().mockResolvedValue(null),
        }));
        jest.spyOn(TaskChangeTracker, 'logChanges').mockResolvedValue([]);
        await updateTask(mockReq, mockRes);
        await flushPromises();
        return updateSpy.mock.calls[0][1];
      };

      let followUpUpdateSpy;
      beforeEach(() => {
        followUpUpdateSpy = jest.spyOn(FollowUp, 'updateMany').mockResolvedValue({});
      });

      afterEach(() => {
        delete mockReq.body.estimatedHours;
        delete mockReq.body.deadlineCount;
        delete mockReq.body.hoursLogged;
      });

      test('increments deadlineCount when estimated hours increase', async () => {
        const update = await runUpdate(10, { estimatedHours: 15 }, 2);
        expect(update.$inc).toBeUndefined();
        expect(update.deadlineCount).toBe(3);
        expect(update.estimatedHours).toBe(15);
      });

      // Some stored tasks have deadlineCount: null; $inc on null makes Mongo return 500.
      test('sets deadlineCount to 1 when the stored count is null', async () => {
        const update = await runUpdate(10, { estimatedHours: 15 }, null);
        expect(update.$inc).toBeUndefined();
        expect(update.deadlineCount).toBe(1);
      });

      test('does not increment when estimated hours decrease', async () => {
        const update = await runUpdate(10, { estimatedHours: 5 }, 2);
        expect(update.$inc).toBeUndefined();
        expect(update.deadlineCount).toBeUndefined();
        expect(update.estimatedHours).toBe(5);
      });

      test('does not increment when estimated hours are sent unchanged', async () => {
        const update = await runUpdate(10, { estimatedHours: '10' });
        expect(update.$inc).toBeUndefined();
      });

      test('does not increment when estimated hours are not in the update', async () => {
        const update = await runUpdate(10, {});
        expect(update.$inc).toBeUndefined();
      });

      test('ignores a deadlineCount sent by the client', async () => {
        const update = await runUpdate(10, { deadlineCount: 99 });
        expect(update.deadlineCount).toBeUndefined();
        expect(update.$inc).toBeUndefined();
      });

      // Jae 12/07: extra hours mean more work is coming, so a check mark (done) goes back to green.
      test('clears the check mark on the task follow-ups when estimated hours increase', async () => {
        await runUpdate(10, { estimatedHours: 20, hoursLogged: 15 });
        expect(followUpUpdateSpy).toHaveBeenCalledWith(
          { taskId: 456, markedComplete: true },
          {
            $set: {
              markedComplete: false,
              acknowledgedPercentage: null,
              followUpPercentageDeadline: 75,
            },
          },
        );
        expect(mockRes.status).toHaveBeenCalledWith(201);
      });

      test('keeps the check mark when estimated hours do not increase', async () => {
        await runUpdate(10, { estimatedHours: 5 });
        await runUpdate(10, {});
        expect(followUpUpdateSpy).not.toHaveBeenCalled();
      });

      test('still saves the task when clearing the check mark fails', async () => {
        followUpUpdateSpy.mockRejectedValueOnce(new Error('db down'));
        await runUpdate(10, { estimatedHours: 20 });
        expect(mockRes.status).toHaveBeenCalledWith(201);
      });
    });

    test('Return 404 on encountering error', async () => {
      const { updateTask } = makeSut();

      const error = { error: 'No valid records found' };
      hasPermission.mockResolvedValueOnce(true);

      mockReq.params = {
        ...mockReq.params,
        taskId: 456,
      };

      const taskFindByIdSpy = jest
        .spyOn(Task, 'findById')
        .mockResolvedValue({ toObject: () => ({ ...mockedTask }) });
      const taskFindOneAndUpdateSpy = jest
        .spyOn(Task, 'findOneAndUpdate')
        .mockRejectedValueOnce(error);
      const wbsFindByIdSpy = jest.spyOn(WBS, 'findById').mockResolvedValue(mockedWBS);
      const projectFindByIdSpy = jest.spyOn(Project, 'findById').mockResolvedValue(mockedProject);

      // Ensure a valid user is returned so the user fetch doesn't block the code path
      jest.spyOn(UserProfile, 'findById').mockImplementation(() => ({
        maxTimeMS: jest.fn().mockResolvedValue({
          _id: 'u1',
          firstName: 'Test',
          lastName: 'User',
          email: 'test@example.com',
        }),
      }));

      const response = await updateTask(mockReq, mockRes);
      await flushPromises();

      assertResMock(404, error, response, mockRes);
      expect(taskFindByIdSpy).toHaveBeenCalled();
      expect(taskFindOneAndUpdateSpy).toHaveBeenCalled();
      // When the update fails we should not have updated the WBS or Project modifiedDatetime
      expect(wbsFindByIdSpy).not.toHaveBeenCalled();
      expect(projectFindByIdSpy).not.toHaveBeenCalled();
    });
  });

  describe('swap function()', () => {
    beforeEach(() => {
      jest.clearAllMocks();
    });

    afterEach(() => {
      jest.clearAllMocks();
    });

    test('Return 403 if `swapTask` permission is missing', async () => {
      const { swap } = makeSut();
      hasPermission.mockResolvedValueOnce(false);

      const error = { error: 'You are not authorized to create new projects.' };

      const response = await swap(mockReq, mockRes);
      await flushPromises();

      assertResMock(403, error, response, mockRes);
    });

    test('Return 400 if `taskId1` is missing', async () => {
      const { swap } = makeSut();
      hasPermission.mockResolvedValueOnce(true);

      mockReq.body.taskId1 = null;
      mockReq.body.taskId2 = 'some-value';

      const error = { error: 'taskId1 and taskId2 are mandatory fields' };

      const response = await swap(mockReq, mockRes);
      await flushPromises();

      assertResMock(400, error, response, mockRes);
    });

    test('Return 400 if `taskId2` is missing', async () => {
      const { swap } = makeSut();
      hasPermission.mockResolvedValueOnce(true);

      mockReq.body.taskId1 = 'some-value';
      mockReq.body.taskId2 = null;

      const error = { error: 'taskId1 and taskId2 are mandatory fields' };

      const response = await swap(mockReq, mockRes);
      await flushPromises();

      assertResMock(400, error, response, mockRes);
    });

    test('Return 400 if `taskId1` and `taskId2` are missing', async () => {
      const { swap } = makeSut();
      hasPermission.mockResolvedValueOnce(true);

      mockReq.body.taskId1 = null;
      mockReq.body.taskId2 = null;

      const error = { error: 'taskId1 and taskId2 are mandatory fields' };

      const response = await swap(mockReq, mockRes);
      await flushPromises();

      assertResMock(400, error, response, mockRes);
    });

    test('Return 400 if no task exists with the id same as `taskId1`', async () => {
      const { swap } = makeSut();
      hasPermission.mockResolvedValueOnce(true);

      mockReq.body.taskId1 = 'invalid-taskId1';
      mockReq.body.taskId2 = 'some value';

      const error = 'No valid records found';

      const taskFindByIdSpy = jest.spyOn(Task, 'findById').mockImplementation((id, callback) => {
        if (id === 'invalid-taskId1') {
          callback(null, null); // the first null shows no error | second null show no task1
        } else if (id === 'invalid-taskId2') {
          callback(null, 'some task2 exists');
        }
      });

      const response = await swap(mockReq, mockRes);
      await flushPromises();

      assertResMock(400, error, response, mockRes);
      expect(taskFindByIdSpy).toHaveBeenCalled();
    });

    test('Return 400 if no task exists with the id same as `taskId2`', async () => {
      const { swap } = makeSut();
      hasPermission.mockResolvedValueOnce(true);

      mockReq.body.taskId1 = 'valid-taskId1';
      mockReq.body.taskId2 = 'invalid-taskId2';

      const error = 'No valid records found';

      const taskFindByIdSpy = jest.spyOn(Task, 'findById').mockImplementation((id, callback) => {
        if (id === 'valid-taskId1') {
          callback(null, { _id: 'valid-taskId1', name: 'Task 1' });
        }

        if (id === 'invalid-taskId2') {
          callback(null, null); // the first null shows no error | second null show no task2 found
        }
      });

      const response = await swap(mockReq, mockRes);
      await flushPromises();

      assertResMock(400, error, response, mockRes);
      expect(taskFindByIdSpy).toHaveBeenCalledTimes(2);
      expect(taskFindByIdSpy).toHaveBeenNthCalledWith(1, 'valid-taskId1', expect.any(Function));
      expect(taskFindByIdSpy).toHaveBeenNthCalledWith(2, 'invalid-taskId2', expect.any(Function));
    });

    test('Return 400 if some error occurs while saving task1', async () => {
      const { swap } = makeSut();
      hasPermission.mockResolvedValueOnce(true);

      mockReq.body.taskId1 = 'valid-taskId1';
      mockReq.body.taskId2 = 'valid-taskId2';

      const error = 'some error';

      const validTask1 = {
        _id: 'valid-taskId1',
        name: 'Task 1',
        num: 1,
        parentId: 'pId',
        save: jest.fn().mockRejectedValue(error),
      };

      const validTask2 = {
        _id: 'valid-taskId2',
        name: 'Task 2',
        num: 2,
        parentId: 'pId',
        save: jest.fn().mockResolvedValue('sadasd'),
      };

      const taskFindByIdSpy = jest.spyOn(Task, 'findById').mockImplementation((id, callback) => {
        if (id === 'valid-taskId1') {
          callback(null, validTask1);
        }
        if (id === 'valid-taskId2') {
          callback(null, validTask2);
        }
      });

      const taskFindSpy = jest.spyOn(Task, 'find').mockResolvedValueOnce('works fine');

      const response = await swap(mockReq, mockRes);
      await flushPromises();

      assertResMock(400, error, response, mockRes);
      expect(taskFindByIdSpy).toHaveBeenCalled();
      expect(taskFindSpy).toHaveBeenCalled();
    });

    test('Return 400 if some error occurs while saving task2', async () => {
      const { swap } = makeSut();
      hasPermission.mockResolvedValueOnce(true);

      mockReq.body.taskId1 = 'valid-taskId1';
      mockReq.body.taskId2 = 'valid-taskId2';

      const error = 'some error';

      const validTask1 = {
        _id: 'valid-taskId1',
        name: 'Task 1',
        num: 1,
        parentId: 'pId',
        save: jest.fn().mockResolvedValue(),
      };

      const validTask2 = {
        _id: 'valid-taskId2',
        name: 'Task 2',
        num: 2,
        parentId: 'pId',
        save: jest.fn().mockRejectedValue(error),
      };

      const taskFindByIdSpy = jest.spyOn(Task, 'findById').mockImplementation((id, callback) => {
        if (id === 'valid-taskId1') {
          callback(null, validTask1);
        }
        if (id === 'valid-taskId2') {
          callback(null, validTask2);
        }
      });

      const taskFindSpy = jest.spyOn(Task, 'find').mockResolvedValueOnce('works fine');

      const response = await swap(mockReq, mockRes);
      await flushPromises();

      assertResMock(400, error, response, mockRes);
      expect(taskFindByIdSpy).toHaveBeenCalled();
      expect(taskFindSpy).toHaveBeenCalled();
    });

    test('Return 404 if some error occurs while saving task.find', async () => {
      const { swap } = makeSut();
      hasPermission.mockResolvedValueOnce(true);

      mockReq.body.taskId1 = 'valid-taskId1';
      mockReq.body.taskId2 = 'valid-taskId2';

      const error = 'some error';

      const validTask1 = {
        _id: 'valid-taskId1',
        name: 'Task 1',
        num: 1,
        parentId: 'pId',
        save: jest.fn().mockResolvedValue(),
      };

      const validTask2 = {
        _id: 'valid-taskId2',
        name: 'Task 2',
        num: 2,
        parentId: 'pId',
        save: jest.fn().mockResolvedValue(),
      };

      const taskFindByIdSpy = jest.spyOn(Task, 'findById').mockImplementation((id, callback) => {
        if (id === 'valid-taskId1') {
          callback(null, validTask1);
        }
        if (id === 'valid-taskId2') {
          callback(null, validTask2);
        }
      });

      const taskFindSpy = jest.spyOn(Task, 'find').mockRejectedValueOnce(error);

      const response = await swap(mockReq, mockRes);
      await flushPromises();

      assertResMock(404, error, response, mockRes);
      expect(taskFindByIdSpy).toHaveBeenCalled();
      expect(taskFindSpy).toHaveBeenCalled();
    });

    test('Return 200 if swapped correctly', async () => {
      const { swap } = makeSut();
      hasPermission.mockResolvedValueOnce(true);

      mockReq.body.taskId1 = 'valid-taskId1';
      mockReq.body.taskId2 = 'valid-taskId2';

      const message = 'no error';

      const validTask1 = {
        _id: 'valid-taskId1',
        name: 'Task 1',
        num: 1,
        parentId: 'pId',
        save: jest.fn().mockResolvedValue(),
      };

      const validTask2 = {
        _id: 'valid-taskId2',
        name: 'Task 2',
        num: 2,
        parentId: 'pId',
        save: jest.fn().mockResolvedValue(),
      };

      const taskFindByIdSpy = jest.spyOn(Task, 'findById').mockImplementation((id, callback) => {
        if (id === 'valid-taskId1') {
          callback(null, validTask1);
        }
        if (id === 'valid-taskId2') {
          callback(null, validTask2);
        }
      });

      const taskFindSpy = jest.spyOn(Task, 'find').mockResolvedValueOnce(message);

      const response = await swap(mockReq, mockRes);
      await flushPromises();

      assertResMock(200, message, response, mockRes);
      expect(taskFindByIdSpy).toHaveBeenCalled();
      expect(taskFindSpy).toHaveBeenCalled();
    });
  });

  describe('getTaskById function()', () => {
    afterEach(() => {
      jest.clearAllMocks();
    });

    test('Returns 400 if the taskId is missing from the params', async () => {
      const { getTaskById } = makeSut();

      mockReq.params.id = null; // ensure falsy so controller returns early

      const error = { error: 'Task ID is missing' };

      const response = await getTaskById(mockReq, mockRes);
      await flushPromises();

      assertResMock(400, error, response, mockRes);
    });

    test('Returns 500 if some error occurs at Task.findById', async () => {
      const { getTaskById } = makeSut();

      mockReq.params.id = 'someTaskId';

      const error = new Error('some error occurred');

      const chain = makeFindByIdChain({ reject: error });
      const taskFindByIdSpy = jest.spyOn(Task, 'findById').mockReturnValueOnce(chain);

      const response = await getTaskById(mockReq, mockRes);
      await flushPromises();

      assertResMock(
        500,
        { error: 'Internal Server Error', details: error.message },
        response,
        mockRes,
      );
      expect(taskFindByIdSpy).toHaveBeenCalled();
    });

    test('Returns 200 when task is found', async () => {
      const { getTaskById } = makeSut();

      mockReq.params.id = 'someTaskId';

      const mockTask = {
        _id: 't1',
        taskName: 'Task',
        resources: [],
        createdBy: null,
      };

      const chain = makeFindByIdChain({ data: mockTask });
      const taskFindByIdSpy = jest.spyOn(Task, 'findById').mockReturnValueOnce(chain);

      const response = await getTaskById(mockReq, mockRes);
      await flushPromises();

      const expected = { ...mockTask, creatorName: undefined };
      assertResMock(200, expected, response, mockRes);
      expect(taskFindByIdSpy).toHaveBeenCalled();
    });
  });

  describe('fixTasks function()', () => {
    test('Returns 200 without performing any action', async () => {
      const { fixTasks } = makeSut();

      const response = fixTasks(mockReq, mockRes);

      await flushPromises();

      assertResMock(200, 'done', response, mockRes);
    });
  });

  describe('updateAllParents function()', () => {
    test('Returns 200 Task.Find() on successful operation', async () => {
      const { updateAllParents } = makeSut();

      const mockTasks = [];

      const taskFind = jest.spyOn(Task, 'find').mockResolvedValueOnce(mockTasks);
      const response = updateAllParents(mockReq, mockRes);

      await flushPromises();

      // Controller calls res.status twice; original test expected 'done' and 200.
      assertResMock(200, 'done', response, mockRes);
      expect(taskFind).toHaveBeenCalled();
    });

    test('Returns 400 on some error', async () => {
      const { updateAllParents } = makeSut();

      const error = new Error('some error');

      const taskFind = jest.spyOn(Task, 'find').mockImplementationOnce(() => {
        throw error;
      });
      const response = await updateAllParents(mockReq, mockRes);
      await flushPromises();

      assertResMock(400, error, response, mockRes);
      expect(taskFind).toHaveBeenCalled();
    });
  });

  describe('getTasksByUserId function()', () => {
    test('Returns 200 and tasks when aggregation is successful', async () => {
      const { getTasksByUserId } = makeSut();

      mockReq.params.userId = '507f1f77bcf86cd799439011';

      const mockTasks = [
        { _id: 'task1', taskName: 'Task 1', wbsName: 'WBS 1', projectName: 'Project 1' },
        { _id: 'task2', taskName: 'Task 2', wbsName: 'WBS 2', projectName: 'Project 2' },
      ];

      const agg = makeAggregateChain({ result: mockTasks });
      const taskAggregate = jest.spyOn(Task, 'aggregate').mockReturnValue(agg);

      const response = await getTasksByUserId(mockReq, mockRes);

      assertResMock(200, mockTasks, response, mockRes);
      expect(taskAggregate).toHaveBeenCalled();
    });

    test('Returns 400 when error occurs', async () => {
      const { getTasksByUserId } = makeSut();

      mockReq.params.userId = '507f1f77bcf86cd799439011';

      const mockError = new Error('some error');

      const agg = makeAggregateChain({ result: [] });
      agg.allowDiskUse.mockRejectedValueOnce(mockError);
      const taskAggregate = jest.spyOn(Task, 'aggregate').mockReturnValue(agg);

      const response = await getTasksByUserId(mockReq, mockRes);

      assertResMock(400, mockError, response, mockRes);
      expect(taskAggregate).toHaveBeenCalled();
    });
  });

  describe('sendReviewReq function()', () => {
    test('Returns 200 on success', async () => {
      const { sendReviewReq } = makeSut();

      mockReq.body = {
        ...mockReq.body,
        myUserId: 'id',
        name: 'name',
        taskName: 'task',
      };

      const userProfileFindByIdSpy = jest.spyOn(UserProfile, 'findById').mockResolvedValueOnce([]);
      const userProfileFindSpy = jest.spyOn(UserProfile, 'find').mockResolvedValueOnce([]);

      const response = await sendReviewReq(mockReq, mockRes);

      assertResMock(200, 'Success', response, mockRes);
      expect(emailSender).toHaveBeenCalledWith(
        [],
        expect.any(String),
        expect.any(String),
        null,
        null,
      );
      expect(userProfileFindByIdSpy).toHaveBeenCalled();
      expect(userProfileFindSpy).toHaveBeenCalled();
    });

    test('Returns 400 on error', async () => {
      const { sendReviewReq } = makeSut();

      mockReq.body = {
        ...mockReq.body,
        myUserId: 'id',
        name: 'name',
        taskName: 'task',
      };

      const mockError = new Error('some error');

      emailSender.mockImplementation(() => mockError);

      const userProfileFindByIdSpy = jest.spyOn(UserProfile, 'findById').mockResolvedValueOnce([]);
      const userProfileFindSpy = jest.spyOn(UserProfile, 'find').mockResolvedValueOnce([]);

      const response = await sendReviewReq(mockReq, mockRes);

      assertResMock(400, mockError, response, mockRes);

      expect(emailSender).toHaveBeenCalledWith(
        [],
        expect.any(String),
        expect.any(String),
        null,
        null,
      );
      expect(userProfileFindByIdSpy).toHaveBeenCalled();
      expect(userProfileFindSpy).toHaveBeenCalled();
    });
  });

  describe('getTasksForTeamsByUser function()', () => {
    beforeEach(() => {
      jest.clearAllMocks();
    });

    test('Returns 200 on success - getTasksForTeams', async () => {
      mockReq.params.userId = 1234;
      const mockData = ['mockData'];

      taskHelperMethods.getTasksForTeams.mockResolvedValueOnce(mockData);

      const { getTasksForTeamsByUser } = makeSut();

      const response = await getTasksForTeamsByUser(mockReq, mockRes);
      await flushPromises();

      assertResMock(200, mockData, response, mockRes);
    });

    // Mongoose documents keep references back to their parents; toJSON drops them
    const makeCyclicMember = () => {
      const team = { toJSON: () => ({ _id: 't1', teamName: 'Team' }) };
      team.$parent = team;
      return {
        personId: 'u1',
        teams: [team],
        tasks: [{ _id: 'k1', taskName: 'A', deadlineCount: 3 }],
      };
    };

    test('Returns 200 without deadlineCount for cyclic documents when the user lacks the count permission', async () => {
      mockReq.params.userId = '5a7e21f00317bc1538def4b7';
      taskHelperMethods.getTasksForTeams.mockResolvedValueOnce([makeCyclicMember()]);
      hasPermission.mockResolvedValue(false);

      const { getTasksForTeamsByUser } = makeSut();
      await getTasksForTeamsByUser(mockReq, mockRes);
      await flushPromises();

      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.send).toHaveBeenCalledWith([
        {
          personId: 'u1',
          teams: [{ _id: 't1', teamName: 'Team' }],
          tasks: [{ _id: 'k1', taskName: 'A' }],
        },
      ]);
    });

    test('Keeps deadlineCount for users with the count permission', async () => {
      mockReq.params.userId = '5a7e21f00317bc1538def4b7';
      const data = [makeCyclicMember()];
      taskHelperMethods.getTasksForTeams.mockResolvedValueOnce(data);
      hasPermission.mockResolvedValue(true);

      const { getTasksForTeamsByUser } = makeSut();
      await getTasksForTeamsByUser(mockReq, mockRes);
      await flushPromises();

      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.send.mock.calls.at(-1)[0][0].tasks[0].deadlineCount).toBe(3);
    });

    test('Returns 200 on success - getTasksForTeamsByUser', async () => {
      mockReq.params.userId = 1234;
      const mockData = ['mockData'];

      const execMock = {
        exec: jest.fn().mockResolvedValueOnce(mockData),
      };

      taskHelperMethods.getTasksForTeams.mockResolvedValueOnce([]);
      taskHelperMethods.getTasksForSingleUser.mockImplementation(() => execMock);

      const { getTasksForTeamsByUser } = makeSut();

      const response = await getTasksForTeamsByUser(mockReq, mockRes);
      await flushPromises();

      assertResMock(200, mockData, response, mockRes);
    });

    test('Returns 400 on error', async () => {
      mockReq.params.userId = 1234;
      const mockError = new Error('error');

      taskHelperMethods.getTasksForTeams.mockRejectedValueOnce(mockError);

      const { getTasksForTeamsByUser } = makeSut();

      const response = await getTasksForTeamsByUser(mockReq, mockRes);
      await flushPromises();

      assertResMock(400, { error: mockError }, response, mockRes);
    });
  });

  describe('updateTaskStatus function()', () => {
    beforeEach(() => {
      jest.clearAllMocks();
    });

    const mockedTask = {
      wbs: 111,
    };
    const mockedWBS = {
      projectId: 111,
      modifiedDatetime: new Date(),
      save: jest.fn(),
    };
    const mockedProject = {
      projectId: 111,
      modifiedDatetime: new Date(),
      save: jest.fn(),
    };

    test('Returns 200 on success - updateTaskStatus', async () => {
      const { updateTaskStatus } = makeSut();

      mockReq.params = {
        ...mockReq.params,
        taskId: 456,
      };

      const taskFindByIdSpy = jest.spyOn(Task, 'findById').mockResolvedValue(mockedTask);
      const taskFindOneAndUpdateSpy = jest
        .spyOn(Task, 'findOneAndUpdate')
        .mockResolvedValueOnce(true);
      const wbsFindByIdSpy = jest.spyOn(WBS, 'findById').mockResolvedValue(mockedWBS);
      const projectFindByIdSpy = jest.spyOn(Project, 'findById').mockResolvedValue(mockedProject);

      const response = await updateTaskStatus(mockReq, mockRes);
      await flushPromises();

      // assertResMock(201, null, response, mockRes);
      expect(mockRes.status).toBeCalledWith(201);
      expect(response).toBeUndefined();
      expect(taskFindByIdSpy).toHaveBeenCalled();
      expect(taskFindOneAndUpdateSpy).toHaveBeenCalled();
      expect(wbsFindByIdSpy).toHaveBeenCalled();
      expect(projectFindByIdSpy).toHaveBeenCalled();
    });

    test('Does not require the task deadline permission (submit for review)', async () => {
      const { updateTaskStatus } = makeSut();
      hasPermission.mockResolvedValue(false);

      mockReq.params = {
        ...mockReq.params,
        taskId: 456,
      };

      jest.spyOn(Task, 'findById').mockResolvedValue(mockedTask);
      const taskFindOneAndUpdateSpy = jest
        .spyOn(Task, 'findOneAndUpdate')
        .mockResolvedValueOnce(true);
      jest.spyOn(WBS, 'findById').mockResolvedValue(mockedWBS);
      jest.spyOn(Project, 'findById').mockResolvedValue(mockedProject);

      await updateTaskStatus(mockReq, mockRes);
      await flushPromises();

      expect(mockRes.status).not.toBeCalledWith(403);
      expect(mockRes.status).toBeCalledWith(201);
      expect(taskFindOneAndUpdateSpy).toHaveBeenCalled();
    });

    test('Returns 400 on error', async () => {
      const { updateTaskStatus } = makeSut();
      const error = new Error('some error');

      mockReq.params = {
        ...mockReq.params,
        taskId: 456,
      };

      const taskFindByIdSpy = jest.spyOn(Task, 'findById').mockResolvedValue(mockedTask);
      const taskFindOneAndUpdateSpy = jest
        .spyOn(Task, 'findOneAndUpdate')
        .mockRejectedValueOnce(error);
      const wbsFindByIdSpy = jest.spyOn(WBS, 'findById').mockResolvedValue(mockedWBS);
      const projectFindByIdSpy = jest.spyOn(Project, 'findById').mockResolvedValue(mockedProject);

      const response = await updateTaskStatus(mockReq, mockRes);
      await flushPromises();

      assertResMock(404, error, response, mockRes);

      expect(taskFindByIdSpy).toHaveBeenCalled();
      expect(taskFindOneAndUpdateSpy).toHaveBeenCalled();
      expect(wbsFindByIdSpy).toHaveBeenCalled();
      expect(projectFindByIdSpy).toHaveBeenCalled();
    });
  });
  describe('getTaskChangeLogs function()', () => {
    beforeEach(() => {
      jest.clearAllMocks();
    });

    test('Uses default pagination when page and limit are missing', async () => {
      const { getTaskChangeLogs } = makeSut();
      const originalQuery = { ...mockReq.query };
      const originalParams = { ...mockReq.params };

      mockReq.params.taskId = 'task123';
      mockReq.query = {};

      const changeLogs = [];

      const findChain = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        populate: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(changeLogs),
      };

      const findSpy = jest.spyOn(TaskChangeLog, 'find').mockReturnValue(findChain);
      const countSpy = jest.spyOn(TaskChangeLog, 'countDocuments').mockResolvedValue(0);

      await getTaskChangeLogs(mockReq, mockRes);

      expect(findSpy).toHaveBeenCalledWith({
        taskId: 'task123',
      });

      expect(findChain.skip).toHaveBeenCalledWith(0);
      expect(findChain.limit).toHaveBeenCalledWith(50);

      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith({
        changeLogs,
        pagination: {
          page: 1,
          limit: 50,
          total: 0,
          pages: 0,
        },
      });

      findSpy.mockRestore();
      countSpy.mockRestore();
      mockReq.query = originalQuery;
      mockReq.params = originalParams;
    });
  });
  describe('getUserTaskChangeLogs function()', () => {
    beforeEach(() => {
      jest.clearAllMocks();
    });

    test('Uses default pagination when page and limit are missing', async () => {
      const { getUserTaskChangeLogs } = makeSut();
      const originalQuery = { ...mockReq.query };
      const originalParams = { ...mockReq.params };

      mockReq.params.userId = 'user123';
      mockReq.query = {};

      const changeLogs = [];

      const findChain = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        populate: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(changeLogs),
      };

      const findSpy = jest.spyOn(TaskChangeLog, 'find').mockReturnValue(findChain);
      const countSpy = jest.spyOn(TaskChangeLog, 'countDocuments').mockResolvedValue(0);

      await getUserTaskChangeLogs(mockReq, mockRes);

      expect(findSpy).toHaveBeenCalledWith({
        userId: 'user123',
      });

      expect(findChain.skip).toHaveBeenCalledWith(0);
      expect(findChain.limit).toHaveBeenCalledWith(50);

      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith({
        changeLogs,
        pagination: {
          page: 1,
          limit: 50,
          total: 0,
          pages: 0,
        },
      });

      findSpy.mockRestore();
      countSpy.mockRestore();
      mockReq.query = originalQuery;
      mockReq.params = originalParams;
    });
  });
  describe('getResolvedTasks function()', () => {
    beforeEach(() => {
      jest.clearAllMocks();
    });

    test('Returns resolved tasks with pagination', async () => {
      const { getResolvedTasks } = makeSut();

      mockReq.query = {
        page: '2',
        limit: '10',
      };

      const resolvedTasks = [
        {
          _id: 'log-1',
          changeType: 'status_change',
          newValue: 'Resolved',
        },
      ];

      const findChain = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        populate: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(resolvedTasks),
      };

      const findSpy = jest.spyOn(TaskChangeLog, 'find').mockReturnValue(findChain);
      const countSpy = jest.spyOn(TaskChangeLog, 'countDocuments').mockResolvedValue(25);

      await getResolvedTasks(mockReq, mockRes);

      expect(findSpy).toHaveBeenCalledWith({
        changeType: 'status_change',
        newValue: { $in: ['Complete', 'Resolved', 'Closed'] },
      });

      expect(findChain.sort).toHaveBeenCalledWith({ timestamp: -1 });
      expect(findChain.skip).toHaveBeenCalledWith(10);
      expect(findChain.limit).toHaveBeenCalledWith(10);

      expect(countSpy).toHaveBeenCalledWith({
        changeType: 'status_change',
        newValue: { $in: ['Complete', 'Resolved', 'Closed'] },
      });

      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith({
        tasks: resolvedTasks,
        pagination: {
          page: 2,
          limit: 10,
          total: 25,
          pages: 3,
        },
      });
    });
    test('Uses default pagination when page and limit are missing', async () => {
      const { getResolvedTasks } = makeSut();
      const originalQuery = { ...mockReq.query };

      mockReq.query = {};

      const findChain = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        populate: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([]),
      };

      const findSpy = jest.spyOn(TaskChangeLog, 'find').mockReturnValue(findChain);
      const countSpy = jest.spyOn(TaskChangeLog, 'countDocuments').mockResolvedValue(0);

      await getResolvedTasks(mockReq, mockRes);

      expect(findChain.skip).toHaveBeenCalledWith(0);
      expect(findChain.limit).toHaveBeenCalledWith(50);

      expect(mockRes.json).toHaveBeenCalledWith({
        tasks: [],
        pagination: {
          page: 1,
          limit: 50,
          total: 0,
          pages: 0,
        },
      });

      findSpy.mockRestore();
      countSpy.mockRestore();
      mockReq.query = originalQuery;
    });
    test('Returns 500 when fetching resolved tasks fails', async () => {
      const { getResolvedTasks } = makeSut();

      mockReq.query = {
        page: '1',
        limit: '10',
      };

      const error = new Error('Database error');

      const findChain = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        populate: jest.fn().mockReturnThis(),
        lean: jest.fn().mockRejectedValue(error),
      };

      jest.spyOn(TaskChangeLog, 'find').mockReturnValue(findChain);

      await getResolvedTasks(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(500);
      expect(mockRes.json).toHaveBeenCalledWith({
        error: 'Database error',
      });
    });
  });
});
