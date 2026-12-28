jest.mock('../../models/educationTask', () => ({ aggregate: jest.fn() }));
jest.mock('../../models/userProfile', () => ({ find: jest.fn() }));
jest.mock('../../models/bmdashboard/studentTask', () => ({ aggregate: jest.fn() }));
jest.mock('../../models/strategy', () => ({ find: jest.fn() }));
jest.mock('../../utilities/cache', () => {
  const store = new Map();
  return {
    analytics: {
      get: jest.fn((k) => store.get(k)),
      set: jest.fn((k, v) => store.set(k, v)),
      flush: () => store.clear(),
    },
  };
});

const EducationTask = require('../../models/educationTask');
const UserProfile = require('../../models/userProfile');
const StudentTask = require('../../models/bmdashboard/studentTask');
const Strategy = require('../../models/strategy');
const cache = require('../../utilities/cache');
const { getInsights } = require('./insightsController')();

const chain = (data) => ({
  select: jest.fn().mockReturnThis(),
  maxTimeMS: jest.fn().mockReturnThis(),
  lean: jest.fn().mockResolvedValue(data),
});
const aggregateResult = (rows) => ({ option: jest.fn().mockResolvedValue(rows) });

const mockRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

const reqAs = (requestor, query = {}) => ({ body: { requestor }, query });
const educator = { requestorId: 'u1', role: 'Educator' };

const STUDENT_ID = '65f0000000000000000000a1';
const taskFacet = {
  overall: [{ _id: null, total: 1, done: 1, avgScore: 80 }],
  scoreWindows: [],
  dueWindows: [],
  students: [{ _id: null, total: 1, newCurrent: 0, activeCurrent: 1, activePrevious: 0 }],
  topStudents: [
    { _id: STUDENT_ID, avgScore: 80, currentAvg: null, previousAvg: null },
    { _id: 'not-an-object-id', avgScore: 70, currentAvg: null, previousAvg: null },
  ],
};

const mockHappyPath = () => {
  EducationTask.aggregate.mockReturnValue(aggregateResult([taskFacet]));
  StudentTask.aggregate.mockReturnValue(aggregateResult([{ _id: 'ls1', total: 1, done: 1 }]));
  Strategy.find.mockReturnValue(chain([{ _id: 'ls1', name: 'Lead with observation' }]));
  UserProfile.find.mockReturnValue(chain([{ _id: STUDENT_ID, firstName: 'Ada', lastName: 'L' }]));
};

describe('insightsController.getInsights', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    cache.analytics.flush();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns 401 without a requestor', async () => {
    const res = mockRes();
    await getInsights({ body: {}, query: {} }, res);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(EducationTask.aggregate).not.toHaveBeenCalled();
  });

  it('returns 403 for students', async () => {
    const res = mockRes();
    await getInsights(reqAs({ requestorId: 'u1', role: 'Student' }), res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(EducationTask.aggregate).not.toHaveBeenCalled();
  });

  it.each(['Volunteer', 'Mentor', 'Core Team', undefined])(
    'returns 403 for a non-educator role (%s)',
    async (role) => {
      const res = mockRes();
      await getInsights(reqAs({ requestorId: 'u1', role }), res);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(EducationTask.aggregate).not.toHaveBeenCalled();
    },
  );

  it('does not serve a cached result to a non-educator role', async () => {
    cache.analytics.set('educationPortal:insights:v1', { summary: {} });
    const res = mockRes();
    await getInsights(reqAs({ requestorId: 'u1', role: 'Volunteer' }), res);
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it('builds insights with database aggregations and query time limits', async () => {
    mockHappyPath();
    const res = mockRes();
    await getInsights(reqAs(educator), res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(EducationTask.aggregate.mock.results[0].value.option).toHaveBeenCalledWith({
      maxTimeMS: 15000,
      allowDiskUse: true,
    });
    expect(StudentTask.aggregate.mock.results[0].value.option).toHaveBeenCalledWith({
      maxTimeMS: 15000,
    });
    // Only valid ObjectIds are looked up
    expect(UserProfile.find).toHaveBeenCalledWith({ _id: { $in: [STUDENT_ID] } });

    const body = res.json.mock.calls[0][0];
    expect(body).toMatchObject({ averageScore: 80, completionRate: 100, totalStudents: 1 });
    expect(body.topStudents).toEqual([
      { id: STUDENT_ID, name: 'Ada L', avatar: 'AL', score: 80, trend: 0 },
    ]);
    expect(body.lifeStrategies).toEqual([
      { id: 'ls1', strategy: 'Lead with observation', impact: 100, taskCount: 1 },
    ]);
  });

  it('serves the cached result on the next call and rebuilds with ?refresh=true', async () => {
    mockHappyPath();
    await getInsights(reqAs(educator), mockRes());
    expect(EducationTask.aggregate).toHaveBeenCalledTimes(1);

    const cachedRes = mockRes();
    await getInsights(reqAs(educator), cachedRes);
    expect(EducationTask.aggregate).toHaveBeenCalledTimes(1);
    expect(cachedRes.status).toHaveBeenCalledWith(200);
    expect(cachedRes.json.mock.calls[0][0].averageScore).toBe(80);

    await getInsights(reqAs(educator, { refresh: 'true' }), mockRes());
    expect(EducationTask.aggregate).toHaveBeenCalledTimes(2);
  });

  it('skips the student lookup when there are no graded tasks', async () => {
    EducationTask.aggregate.mockReturnValue(aggregateResult([]));
    StudentTask.aggregate.mockReturnValue(aggregateResult([]));
    Strategy.find.mockReturnValue(chain([]));

    const res = mockRes();
    await getInsights(reqAs({ requestorId: 'u1', role: 'Administrator' }), res);

    expect(UserProfile.find).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].totalStudents).toBe(0);
  });

  it('returns 500 and does not cache when a query fails', async () => {
    EducationTask.aggregate.mockReturnValue({
      option: jest.fn().mockRejectedValue(new Error('db down')),
    });
    StudentTask.aggregate.mockReturnValue(aggregateResult([]));
    Strategy.find.mockReturnValue(chain([]));

    const res = mockRes();
    await getInsights(reqAs(educator), res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(cache.analytics.set).not.toHaveBeenCalled();
  });

  it('answers 504 with the still-running query when the deadline passes', async () => {
    jest.useFakeTimers();
    EducationTask.aggregate.mockReturnValue({
      option: jest.fn().mockReturnValue(new Promise(() => {})),
    });
    StudentTask.aggregate.mockReturnValue(aggregateResult([]));
    Strategy.find.mockReturnValue(chain([]));

    const res = mockRes();
    const pending = getInsights(reqAs(educator), res);
    await jest.advanceTimersByTimeAsync(20000);
    await pending;

    expect(res.status).toHaveBeenCalledWith(504);
    const body = res.json.mock.calls[0][0];
    expect(body.error).toBe('Insights took too long to load');
    expect(body.diagnostics.stillRunning).toEqual(['educationTasks']);
    expect(Object.keys(body.diagnostics.finished)).toEqual(
      expect.arrayContaining(['lifeStrategyCounts', 'strategies']),
    );
  });
});
