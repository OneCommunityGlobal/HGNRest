const mongoose = require('mongoose');
const BuildingProject = require('../../../models/bmdashboard/buildingProject');
const bmTimeLoggerController = require('../bmTimeLoggerController');
const { MAX_SESSION_MS } = require('../../../utilities/bmTimeLogLimits');

const HOUR = 60 * 60 * 1000;
const projectId = new mongoose.Types.ObjectId().toString();
const memberId = new mongoose.Types.ObjectId().toString();
const timeLogId = new mongoose.Types.ObjectId().toString();

const makeReq = () => ({ params: { projectId, memberId }, body: { timeLogId } });
const makeRes = () => {
  const res = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

describe('bmTimeLoggerController session cap', () => {
  afterEach(() => jest.restoreAllMocks());

  describe('pauseTimeLog', () => {
    const pauseWith = async (runningMs, previousTotal = 0) => {
      const bmTimeLog = {
        findOne: jest.fn().mockResolvedValue({
          currentIntervalStarted: new Date(Date.now() - runningMs),
          totalElapsedTime: previousTotal,
        }),
        findByIdAndUpdate: jest.fn().mockResolvedValue({}),
      };
      await bmTimeLoggerController(bmTimeLog).pauseTimeLog(makeReq(), makeRes());
      return bmTimeLog.findByIdAndUpdate.mock.calls[0][1].$set;
    };

    it('keeps a normal session as is', async () => {
      const set = await pauseWith(2 * HOUR);
      expect(set.totalElapsedTime).toBeGreaterThanOrEqual(2 * HOUR);
      expect(set.totalElapsedTime).toBeLessThan(2 * HOUR + 5000);
      expect(set.capped).toBe(false);
    });

    it('caps a timer left running for weeks at 12 hours', async () => {
      const set = await pauseWith(4799 * HOUR);
      expect(set.totalElapsedTime).toBe(MAX_SESSION_MS);
      expect(set.capped).toBe(true);
    });

    it('caps when earlier intervals plus the running one exceed 12 hours', async () => {
      const set = await pauseWith(3 * HOUR, 10 * HOUR);
      expect(set.totalElapsedTime).toBe(MAX_SESSION_MS);
      expect(set.capped).toBe(true);
    });
  });

  describe('stopTimeLog', () => {
    const stop = async () => {
      const bmTimeLog = {
        findOneAndUpdate: jest.fn().mockResolvedValue({ totalElapsedTime: MAX_SESSION_MS }),
      };
      const projectSpy = jest.spyOn(BuildingProject, 'findOneAndUpdate').mockResolvedValue({});
      await bmTimeLoggerController(bmTimeLog).stopTimeLog(makeReq(), makeRes());
      return { pipeline: bmTimeLog.findOneAndUpdate.mock.calls[0][1], projectSpy };
    };

    it('caps the session total at 12 hours and flags it', async () => {
      const { pipeline } = await stop();
      const completeStage = pipeline.find((s) => s.$set && s.$set.status === 'completed');
      expect(completeStage.$set.totalElapsedTime).toEqual({
        $min: ['$uncappedTotal', MAX_SESSION_MS],
      });
      expect(JSON.stringify(completeStage.$set.capped)).toContain(String(MAX_SESSION_MS));
    });

    it('saves the running interval before marking the log completed', async () => {
      const { pipeline } = await stop();
      const intervalsIdx = pipeline.findIndex((s) => s.$set && s.$set.intervals);
      const completeIdx = pipeline.findIndex((s) => s.$set && s.$set.status === 'completed');
      expect(intervalsIdx).toBeGreaterThanOrEqual(0);
      expect(intervalsIdx).toBeLessThan(completeIdx);
    });

    it('adds at most 12 hours to the member project hours', async () => {
      const { projectSpy } = await stop();
      expect(projectSpy.mock.calls[0][1].$inc['members.$.hours']).toBe(12);
    });
  });
});
