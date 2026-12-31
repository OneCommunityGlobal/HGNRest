const mongoose = require('mongoose');

jest.mock('../utilities/permissions', () => ({
  hasPermission: jest.fn(),
}));
jest.mock('../models/project');

const helper = require('../utilities/permissions');
const Project = require('../models/project');

jest.mock('../utilities/nodeCache', () =>
  jest.fn(() => ({
    removeCache: jest.fn(),
    setCache: jest.fn(),
    getCache: jest.fn(),
  })),
);

jest.mock('../models/userProfile');
jest.mock('../models/task', () => ({ find: jest.fn(), findById: jest.fn() }));
jest.mock('../models/wbs', () => ({ find: jest.fn() }));
jest.mock('../utilities/emailSender');
jest.mock('../utilities/permissions');
jest.mock('../utilities/nodeCache');
const UserProfile = require('../models/userProfile');
const Task = require('../models/task');
const WBS = require('../models/wbs');

const TimeEntry = jest.fn().mockImplementation(() => ({
  save: jest.fn(),
  remove: jest.fn(),
  findOneAndUpdate: jest.fn(),
}));

// Static methods (mock them separately)
TimeEntry.findById = jest.fn();
TimeEntry.findOne = jest.fn();
TimeEntry.find = jest.fn().mockReturnValue({
  populate: jest.fn().mockReturnThis(),
  sort: jest.fn().mockReturnThis(),
  lean: jest.fn().mockReturnThis(),
  exec: jest.fn().mockResolvedValue([
    {
      _id: 'entry1',
      personId: { _id: 'user1', name: 'Test User' },
      projectId: { _id: 'proj1', projectName: 'Test Project', category: 'Category' },
      taskId: { _id: 'task1', taskName: 'Test Task', classification: 'Classification' },
      wbsId: { _id: 'wbs1', wbsName: 'Test WBS' },
      totalSeconds: 7200,
    },
  ]),
});
const timeEntryController = require('./timeEntryController');

beforeEach(() => {
  // jest.spyOn(mongoose.Types, 'ObjectId').mockImplementation(id => id);
  jest.spyOn(mongoose.Types.ObjectId, 'isValid').mockReturnValue(true);

  jest.spyOn(mongoose.Connection.prototype, 'startSession').mockImplementation(() => ({
    startTransaction: jest.fn(),
    commitTransaction: jest.fn(),
    abortTransaction: jest.fn(),
    endSession: jest.fn(),
  }));
});

describe('TimeEntryController', () => {
  let controller;
  beforeAll(() => {});
  beforeEach(() => {
    controller = timeEntryController(TimeEntry);
  });
  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('getTimeEntriesForUsersList', () => {
    it('should return time entries for specified users', async () => {
      const req = {
        body: { users: ['user1', 'user2'], fromDate: '2025-01-01', toDate: '2025-01-31' },
      };
      const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
      const findSpy = jest.spyOn(TimeEntry, 'find').mockReturnValue({
        populate: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([
          {
            _id: 'entry1',
            personId: { _id: 'user1', name: 'Test User' },
            projectId: { _id: 'proj1', projectName: 'Test Project', category: 'Category' },
            taskId: { _id: 'task1', taskName: 'Test Task', classification: 'Classification' },
            wbsId: { _id: 'wbs1', wbsName: 'Test WBS' },
            totalSeconds: 7200,
          },
        ]),
        then(resolve, reject) {
          return this.exec().then(resolve, reject);
        },
      });

      await controller.getTimeEntriesForUsersList(req, res);
      expect(findSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          personId: { $in: ['user1', 'user2'] },
          dateOfWork: { $gte: '2025-01-01', $lte: '2025-01-31' },
          entryType: { $in: ['default', null, 'person'] },
        }),
        '-createdDateTime',
      );

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(expect.any(Array));
    });
    it('should handle errors when fetching time entries', async () => {
      const req = {
        body: { users: ['user1', 'user2'], fromDate: '2025-01-01', toDate: '2025-01-31' },
      };
      const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
      const errorMsg = 'Database error';
      jest.spyOn(TimeEntry, 'find').mockImplementationOnce(() => ({
        populate: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockRejectedValue(new Error(errorMsg)),
        then() {
          return this.exec();
        },
      }));

      await expect(controller.getTimeEntriesForUsersList(req, res));
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith(expect.objectContaining({ message: errorMsg }));
    });
  });

  describe('getTimeEntriesForSpecifiedProject', () => {
    it('should return time entries for a specified project', async () => {
      const req = { params: { fromDate: '2025-01-01', toDate: '2025-01-31', projectId: 'proj1' } };
      const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };

      await controller.getTimeEntriesForSpecifiedProject(req, res);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(expect.any(Array));
    });
  });

  describe('startRecalculation', () => {
    it('should start recalculation and return a task ID', async () => {
      const req = {};
      const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };

      await controller.startRecalculation(req, res);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'The recalculation task started in the background' }),
      );
    });
  });

  describe('getTimeEntriesForSpecifiedPeriod', () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const params = { fromdate: '2025-01-01T12:00:00Z', todate: '2025-01-31T12:00:00Z', userId };
    const projectId = new mongoose.Types.ObjectId();
    const taskId = new mongoose.Types.ObjectId();
    const links = ['https://example.com/one', 'https://example.com/two'];

    const request = async (entries, query) => {
      const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
      TimeEntry.find.mockReturnValueOnce({
        sort: jest.fn().mockResolvedValue(
          entries.map((entry) => ({
            toObject: () => ({ totalSeconds: 3900, ...entry }),
          })),
        ),
      });
      await controller.getTimeEntriesForSpecifiedPeriod({ params, query }, res);
      expect(res.status).toHaveBeenCalledWith(200);
      return res.send.mock.calls[0][0];
    };

    beforeEach(() => {
      Task.find.mockReturnValue({
        lean: async () => [{ _id: taskId, taskName: 'Test Task', relatedWorkLinks: links }],
      });
      jest.spyOn(Project, 'find').mockReturnValue({
        lean: async () => [{ _id: projectId, projectName: 'Test Project' }],
      });
    });

    it('should return 400 if request is invalid', async () => {
      const req = { params: { fromdate: 'invalid', todate: '2025-01-31', userId: 'user1' } };
      const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
      await controller.getTimeEntriesForSpecifiedPeriod(req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith(
        expect.objectContaining({
          error: 'Invalid date format',
        }),
      );
    });

    it.each([undefined, 'false'])(
      'preserves the original response for includeTaskLinks=%s',
      async (flag) => {
        const result = await request(
          [{ projectId, taskId }],
          flag ? { includeTaskLinks: flag } : undefined,
        );
        expect(TimeEntry.find).toHaveBeenCalledWith({
          entryType: { $in: ['default', 'person', null] },
          personId: userId,
          dateOfWork: { $gte: '2025-01-01', $lte: '2025-01-31' },
        });
        expect(Task.find).toHaveBeenCalledWith(
          { _id: { $in: [String(taskId)] } },
          'taskName wbsId',
        );
        expect(result).toEqual([
          {
            projectId,
            taskId,
            taskName: 'Test Task',
            projectName: 'Test Project',
            hours: 1,
            minutes: 5,
          },
        ]);
      },
    );

    it('loads links once for repeated tasks and handles missing, deleted and malformed data', async () => {
      const tasks = [
        { _id: taskId, relatedWorkLinks: links },
        { _id: new mongoose.Types.ObjectId(), relatedWorkLinks: [null, links[0], 42, ' '] },
        { _id: new mongoose.Types.ObjectId(), relatedWorkLinks: [] },
        { _id: new mongoose.Types.ObjectId(), relatedWorkLinks: 'invalid' },
        { _id: new mongoose.Types.ObjectId(), deleted: true, relatedWorkLinks: links },
      ];
      Task.find.mockReturnValueOnce({ lean: async () => tasks });
      const entries = [
        ...tasks.map((task) => ({ taskId: task._id, projectId })),
        { taskId: String(taskId), projectId },
        { taskId: new mongoose.Types.ObjectId(), projectId },
        { taskId: 'bad-id', projectId },
        { projectId },
        {},
      ];
      const result = await request(entries, { includeTaskLinks: 'true' });
      expect(result.map((entry) => entry.relatedWorkLinks)).toEqual([
        links,
        [links[0]],
        [],
        [],
        [],
        links,
        [],
        [],
        undefined,
        undefined,
      ]);
      expect(Task.find).toHaveBeenCalledTimes(1);
      const ids = Task.find.mock.calls[0][0]._id.$in;
      expect(ids).toHaveLength(7);
      expect(ids).not.toContain('bad-id');
      expect(Project.find).toHaveBeenCalledTimes(1);
      expect(WBS.find).not.toHaveBeenCalled();
      expect(Task.findById).not.toHaveBeenCalled();
    });

    it('resolves legacy task IDs without additional per-entry lookups', async () => {
      const wbsId = new mongoose.Types.ObjectId();
      Task.find.mockReturnValueOnce({
        lean: async () => [{ _id: taskId, wbsId, relatedWorkLinks: links }],
      });
      WBS.find.mockReturnValueOnce({ lean: async () => [{ _id: wbsId, projectId }] });
      const result = await request([{ projectId: taskId }, { projectId: taskId }], {
        includeTaskLinks: 'true',
      });
      expect(result[0]).toMatchObject({ taskId, wbsId, projectId, relatedWorkLinks: links });
      expect(result[1]).toEqual(result[0]);
      expect(WBS.find).toHaveBeenCalledTimes(1);
    });

    it('skips all related lookups for an empty period', async () => {
      expect(await request([], { includeTaskLinks: 'true' })).toEqual([]);
      expect(Task.find).not.toHaveBeenCalled();
      expect(Project.find).not.toHaveBeenCalled();
      expect(WBS.find).not.toHaveBeenCalled();
    });
  });

  describe('checkRecalculationStatus', () => {
    it('should return status for an existing recalculation task', async () => {
      // Start a recalculation to create a task
      const reqStart = {};
      const resStart = { status: jest.fn().mockReturnThis(), send: jest.fn() };
      await controller.startRecalculation(reqStart, resStart);
      const startResponse = resStart.send.mock.calls[0][0];
      const { taskId } = startResponse;
      const req = { params: { taskId } };
      const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
      await controller.checkRecalculationStatus(req, res);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(
        expect.objectContaining({ status: expect.any(String), startTime: expect.any(String) }),
      );
    });

    it('should return 404 for a non-existent recalculation task', async () => {
      const req = { params: { taskId: 'nonexistent-task' } };
      const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
      await controller.checkRecalculationStatus(req, res);
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.send).toHaveBeenCalledWith({ message: 'Task not found' });
    });
  });

  describe('editTimeEntry', () => {
    it('should return 400 if timeEntryId is missing', async () => {
      const req = { params: {}, body: {} };
      const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
      await controller.editTimeEntry(req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith({
        error: 'ObjectId in request param is not in correct format',
      });
    });

    it('should return 400 if no time entry is found', async () => {
      const req = {
        params: { timeEntryId: 'nonexistent' },
        body: { requestor: { requestorId: 'user1' } },
      };
      const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
      jest.spyOn(TimeEntry, 'findById').mockResolvedValue(null);
      await controller.editTimeEntry(req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith({ error: 'No valid records found for nonexistent' });
    });
  });

  describe('deleteTimeEntry', () => {
    // Ensure moment is available for this block
    const moment = require('moment-timezone');
    it('should return 400 if timeEntryId is missing', async () => {
      const req = { params: {}, body: { requestor: { requestorId: 'user1' } } };
      const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
      await controller.deleteTimeEntry(req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith({ error: 'Bad request' });
    });

    it('should return 400 if time entry is not found', async () => {
      const req = {
        params: { timeEntryId: 'nonexistent' },
        body: { requestor: { requestorId: 'user1' } },
      };
      const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
      jest.spyOn(TimeEntry, 'findById').mockResolvedValue(null);
      await controller.deleteTimeEntry(req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith({ message: 'No valid record found' });
    });

    it('should delete time entry successfully', async () => {
      const fakeTimeEntry = {
        _id: 'entry1',
        personId: 'user1',
        totalSeconds: 3600,
        dateOfWork: moment().tz('America/Los_Angeles').format('YYYY-MM-DD'),
        projectId: 'proj1',
        taskId: 'task1',
        isTangible: true,
        remove: jest.fn().mockResolvedValue(),
      };
      jest.spyOn(TimeEntry, 'findById').mockResolvedValue(fakeTimeEntry);
      // Force UserProfile.findById to return null so that the helper calls are skipped.
      UserProfile.findById = jest.fn().mockResolvedValue(null);
      jest.spyOn(helper, 'hasPermission').mockResolvedValue(true);
      const req = {
        params: { timeEntryId: 'entry1' },
        body: { requestor: { requestorId: 'user1' } },
      };
      const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
      await controller.deleteTimeEntry(req, res);
      expect(fakeTimeEntry.remove).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith({ message: 'Successfully deleted' });
    });
  });
});
