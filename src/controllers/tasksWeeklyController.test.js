jest.mock('../models/task', () => ({
  aggregate: jest.fn(),
  countDocuments: jest.fn(),
}));

const Task = require('../models/task');
const { getTrends, getSummary } = require('./tasksWeeklyController');

const DAY_IN_MS = 24 * 60 * 60 * 1000;
const validQuery = { start: '2025-01-06', end: '2025-02-02', weeks: '4' };

const makeRes = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
});

describe('tasksWeeklyController', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Task.aggregate.mockResolvedValue([]);
    Task.countDocuments.mockResolvedValue(0);
  });

  describe('getTrends', () => {
    it('returns completed task counts for each requested week', async () => {
      Task.aggregate.mockImplementation(async (pipeline) => {
        const { $gte, $lte } = pipeline[0].$match.completedDatetime;
        return [
          { completedDatetime: $gte },
          { completedDatetime: new Date($gte.getTime() + 7 * DAY_IN_MS) },
          { completedDatetime: $lte },
        ];
      });
      const res = makeRes();

      await getTrends({ query: validQuery }, res);

      const [data] = res.json.mock.calls[0];
      expect(data).toHaveLength(4);
      expect(data.map(({ completed }) => completed)).toEqual([1, 1, 0, 1]);
      expect(data.every(({ week }) => /^\d{4}-\d{2}-\d{2}$/.test(week))).toBe(true);
      expect(Task.aggregate).toHaveBeenCalledWith([
        {
          $match: {
            completedDatetime: {
              $ne: null,
              $gte: expect.any(Date),
              $lte: expect.any(Date),
            },
          },
        },
        { $project: { completedDatetime: 1 } },
      ]);
    });

    it.each([
      [
        'rejects reversed date ranges',
        { start: '2025-02-02', end: '2025-01-06', weeks: '4' },
        'Invalid start or end date.',
      ],
      [
        'rejects unsupported week counts',
        { ...validQuery, weeks: '5' },
        'weeks must be one of 4, 8, 12',
      ],
      [
        'rejects date ranges longer than 12 weeks',
        { start: '2025-01-06', end: '2025-04-06', weeks: '12' },
        'Date range cannot exceed 12 weeks.',
      ],
    ])('%s', async (_description, query, error) => {
      const res = makeRes();

      await getTrends({ query }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error });
      expect(Task.aggregate).not.toHaveBeenCalled();
    });
  });

  describe('getSummary', () => {
    it('returns task totals and rounds average completion time to one decimal place', async () => {
      Task.countDocuments
        .mockResolvedValueOnce(12)
        .mockResolvedValueOnce(4)
        .mockResolvedValueOnce(7);
      Task.aggregate.mockResolvedValue([{ avgMs: 2 * DAY_IN_MS + 7 * 60 * 60 * 1000 }]);
      const res = makeRes();

      await getSummary({ query: validQuery }, res);

      expect(res.json).toHaveBeenCalledWith({
        totalTasks: 12,
        completedThisWeek: 4,
        openTasks: 7,
        averageCompletionTimeDays: 2.3,
      });
      expect(Task.countDocuments).toHaveBeenCalledTimes(3);

      const [, , openTasksFilter] = Task.countDocuments.mock.calls.map(([filter]) => filter);
      expect(openTasksFilter.status).toEqual({ $nin: ['Completed', 'Closed', 'Complete'] });
      expect(Task.aggregate).toHaveBeenCalledTimes(1);
    });

    it('returns zero average completion time when no completed tasks match', async () => {
      const res = makeRes();

      await getSummary({ query: validQuery }, res);

      expect(res.json).toHaveBeenCalledWith({
        totalTasks: 0,
        completedThisWeek: 0,
        openTasks: 0,
        averageCompletionTimeDays: 0,
      });
    });
  });
});
