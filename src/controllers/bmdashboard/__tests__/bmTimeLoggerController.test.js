jest.mock('../../../models/bmdashboard/buildingProject', () => ({
  findOneAndUpdate: jest.fn(),
}));

const mongoose = require('mongoose');
const BuildingProject = require('../../../models/bmdashboard/buildingProject');
const bmTimeLoggerController = require('../bmTimeLoggerController');

describe('bmTimeLoggerController', () => {
  const projectId = new mongoose.Types.ObjectId().toString();
  const memberId = new mongoose.Types.ObjectId().toString();
  const timeLogId = new mongoose.Types.ObjectId().toString();
  const fixedNow = new Date('2026-12-09T20:00:00.000Z');

  let bmTimeLog;
  let controller;
  let req;
  let res;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(fixedNow);

    bmTimeLog = {
      findOne: jest.fn(),
      findByIdAndUpdate: jest.fn(),
      findOneAndUpdate: jest.fn(),
      create: jest.fn(),
      aggregate: jest.fn(),
    };
    controller = bmTimeLoggerController(bmTimeLog);

    req = {
      params: { projectId, memberId },
      body: {},
    };
    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('startTimeLog', () => {
    it('creates a new time log with ObjectId references and the requested task', async () => {
      const createdTimeLog = { _id: timeLogId, status: 'ongoing' };
      bmTimeLog.findOne.mockResolvedValue(null);
      bmTimeLog.create.mockResolvedValue(createdTimeLog);
      req.body.task = 'Install windows';

      await controller.startTimeLog(req, res);

      expect(bmTimeLog.findOne).toHaveBeenCalledWith({
        project: expect.any(mongoose.Types.ObjectId),
        member: expect.any(mongoose.Types.ObjectId),
        status: { $in: ['ongoing', 'paused'] },
      });
      expect(bmTimeLog.create).toHaveBeenCalledWith({
        project: expect.objectContaining({ _bsontype: 'ObjectID' }),
        member: expect.objectContaining({ _bsontype: 'ObjectID' }),
        task: 'Install windows',
        status: 'ongoing',
        currentIntervalStarted: fixedNow,
        totalElapsedTime: 0,
        intervals: [],
      });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Time log started successfully',
        timeLog: createdTimeLog,
      });
    });

    it('uses the default task and preserves non-ObjectId identifiers', async () => {
      req.params = { projectId: 'project-key', memberId: 'member-key' };
      bmTimeLog.findOne.mockResolvedValue(null);
      bmTimeLog.create.mockResolvedValue({ status: 'ongoing' });

      await controller.startTimeLog(req, res);

      expect(bmTimeLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          project: 'project-key',
          member: 'member-key',
          task: 'Default Task',
        }),
      );
    });

    it('resumes a paused time log and initializes missing intervals', async () => {
      const pausedTimeLog = { _id: timeLogId, status: 'paused', intervals: null };
      const resumedTimeLog = { ...pausedTimeLog, status: 'ongoing' };
      bmTimeLog.findOne.mockResolvedValue(pausedTimeLog);
      bmTimeLog.findByIdAndUpdate.mockResolvedValue(resumedTimeLog);

      await controller.startTimeLog(req, res);

      expect(pausedTimeLog.intervals).toEqual([]);
      expect(bmTimeLog.findByIdAndUpdate).toHaveBeenCalledWith(
        timeLogId,
        { $set: { status: 'ongoing', currentIntervalStarted: fixedNow } },
        { new: true, runValidators: true },
      );
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ timeLog: resumedTimeLog }));
    });

    it('resumes a paused time log without replacing an existing intervals array', async () => {
      const pausedTimeLog = { _id: timeLogId, status: 'paused', intervals: [] };
      bmTimeLog.findOne.mockResolvedValue(pausedTimeLog);
      bmTimeLog.findByIdAndUpdate.mockResolvedValue({ ...pausedTimeLog, status: 'ongoing' });

      await controller.startTimeLog(req, res);

      expect(pausedTimeLog.intervals).toEqual([]);
      expect(bmTimeLog.findByIdAndUpdate).toHaveBeenCalled();
    });

    it('returns an already ongoing time log without creating or updating it', async () => {
      const ongoingTimeLog = { _id: timeLogId, status: 'ongoing' };
      bmTimeLog.findOne.mockResolvedValue(ongoingTimeLog);

      await controller.startTimeLog(req, res);

      expect(bmTimeLog.create).not.toHaveBeenCalled();
      expect(bmTimeLog.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ timeLog: ongoingTimeLog }));
    });

    it('returns 500 when starting the time log fails', async () => {
      bmTimeLog.findOne.mockRejectedValue(new Error('database unavailable'));

      await controller.startTimeLog(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Error starting time log',
        error: 'database unavailable',
      });
    });
  });

  describe('pauseTimeLog', () => {
    it('adds an interval and accumulates elapsed time', async () => {
      const startedAt = new Date('2026-12-09T19:30:00.000Z');
      const currentTimeLog = {
        _id: timeLogId,
        currentIntervalStarted: startedAt,
        totalElapsedTime: 60000,
        status: 'ongoing',
      };
      const updatedTimeLog = { ...currentTimeLog, status: 'paused' };
      bmTimeLog.findOne.mockResolvedValue(currentTimeLog);
      bmTimeLog.findByIdAndUpdate.mockResolvedValue(updatedTimeLog);
      req.body.timeLogId = timeLogId;

      await controller.pauseTimeLog(req, res);

      expect(bmTimeLog.findOne).toHaveBeenCalledWith({
        _id: timeLogId,
        project: projectId,
        member: memberId,
        status: 'ongoing',
      });
      expect(bmTimeLog.findByIdAndUpdate).toHaveBeenCalledWith(
        timeLogId,
        {
          $push: {
            intervals: {
              startTime: startedAt,
              endTime: fixedNow,
              duration: 1800000,
            },
          },
          $set: {
            totalElapsedTime: 1860000,
            status: 'paused',
            currentIntervalStarted: null,
          },
        },
        { new: true, runValidators: true },
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Time log paused successfully',
        timeLog: updatedTimeLog,
      });
    });

    it('returns 404 when there is no active time log to pause', async () => {
      bmTimeLog.findOne.mockResolvedValue(null);
      req.body.timeLogId = timeLogId;

      await controller.pauseTimeLog(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ message: 'Active time log not found' });
      expect(bmTimeLog.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('uses safe defaults when the current interval and total are missing', async () => {
      const currentTimeLog = { _id: timeLogId, status: 'ongoing' };
      bmTimeLog.findOne.mockResolvedValue(currentTimeLog);
      bmTimeLog.findByIdAndUpdate.mockResolvedValue({ ...currentTimeLog, status: 'paused' });
      req.body.timeLogId = timeLogId;

      await controller.pauseTimeLog(req, res);

      expect(bmTimeLog.findByIdAndUpdate).toHaveBeenCalledWith(
        timeLogId,
        expect.objectContaining({
          $set: expect.objectContaining({ totalElapsedTime: 0 }),
        }),
        expect.any(Object),
      );
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('returns 500 when pausing fails', async () => {
      bmTimeLog.findOne.mockRejectedValue(new Error('pause failure'));

      await controller.pauseTimeLog(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Error pausing time log',
        error: 'pause failure',
      });
    });
  });

  describe('stopTimeLog', () => {
    it('completes the time log and increments the project member hours', async () => {
      const stoppedTimeLog = { _id: timeLogId, totalElapsedTime: 7200000, status: 'completed' };
      const updatedProject = { _id: projectId };
      bmTimeLog.findOneAndUpdate.mockResolvedValue(stoppedTimeLog);
      BuildingProject.findOneAndUpdate.mockResolvedValue(updatedProject);
      req.body.timeLogId = timeLogId;

      await controller.stopTimeLog(req, res);

      expect(bmTimeLog.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: timeLogId,
          project: projectId,
          member: memberId,
          $or: [{ status: 'ongoing' }, { status: 'paused' }],
        },
        expect.arrayContaining([
          expect.objectContaining({ $set: expect.objectContaining({ status: 'completed' }) }),
        ]),
        { new: true, runValidators: true },
      );
      expect(BuildingProject.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: projectId, 'members.user': memberId },
        { $inc: { 'members.$.hours': 2 } },
        { new: true },
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Time log stopped successfully',
        timeLog: stoppedTimeLog,
        project: updatedProject,
      });
    });

    it('returns 404 when no active time log can be stopped', async () => {
      bmTimeLog.findOneAndUpdate.mockResolvedValue(null);
      req.body.timeLogId = timeLogId;

      await controller.stopTimeLog(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ message: 'Active time log not found' });
      expect(BuildingProject.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('returns 500 when stopping fails', async () => {
      bmTimeLog.findOneAndUpdate.mockRejectedValue(new Error('stop failure'));

      await controller.stopTimeLog(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Error stopping time log',
        error: 'stop failure',
      });
    });
  });

  describe('getProjectTimeLogs', () => {
    it('returns logs filtered by a valid member ObjectId', async () => {
      const logs = [{ _id: timeLogId, status: 'completed' }];
      bmTimeLog.aggregate.mockResolvedValue(logs);

      await controller.getProjectTimeLogs(req, res);

      const pipeline = bmTimeLog.aggregate.mock.calls[0][0];
      expect(pipeline[0]).toEqual({
        $match: {
          project: expect.any(mongoose.Types.ObjectId),
          member: expect.any(mongoose.Types.ObjectId),
        },
      });
      expect(pipeline).toHaveLength(6);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(logs);
    });

    it('returns project logs without a member filter for the all-logs route', async () => {
      const logs = [];
      bmTimeLog.aggregate.mockResolvedValue(logs);
      req.params = { projectId, memberId: 'logs' };

      await controller.getProjectTimeLogs(req, res);

      expect(bmTimeLog.aggregate.mock.calls[0][0][0]).toEqual({
        $match: { project: expect.any(mongoose.Types.ObjectId) },
      });
      expect(res.json).toHaveBeenCalledWith(logs);
    });

    it('does not add a member filter for an invalid member identifier', async () => {
      bmTimeLog.aggregate.mockResolvedValue([]);
      req.params.memberId = 'not-an-object-id';

      await controller.getProjectTimeLogs(req, res);

      expect(bmTimeLog.aggregate.mock.calls[0][0][0]).toEqual({
        $match: { project: expect.any(mongoose.Types.ObjectId) },
      });
    });

    it('returns all project logs when no member identifier is provided', async () => {
      bmTimeLog.aggregate.mockResolvedValue([]);
      req.params = { projectId };

      await controller.getProjectTimeLogs(req, res);

      expect(bmTimeLog.aggregate.mock.calls[0][0][0]).toEqual({
        $match: { project: expect.any(mongoose.Types.ObjectId) },
      });
    });

    it('returns 500 when fetching logs fails', async () => {
      bmTimeLog.aggregate.mockRejectedValue(new Error('aggregation failure'));

      await controller.getProjectTimeLogs(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Error fetching time logs',
        error: 'aggregation failure',
      });
    });
  });
});
