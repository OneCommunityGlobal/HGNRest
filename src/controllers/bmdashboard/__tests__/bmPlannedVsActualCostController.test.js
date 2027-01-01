jest.mock('../../../models/bmdashboard/buildingProject', () => ({ find: jest.fn() }));
jest.mock('../../../models/plannedCost', () => ({ collection: { aggregate: jest.fn() } }));
jest.mock('../../../models/actualCost', () => ({ aggregate: jest.fn() }));
jest.mock('../../../startup/logger', () => ({ logException: jest.fn() }));

const BuildingProject = require('../../../models/bmdashboard/buildingProject');
const PlannedCost = require('../../../models/plannedCost');
const ActualCost = require('../../../models/actualCost');
const logger = require('../../../startup/logger');
const { getPlannedVsActual, getCostVarianceTrend } = require('../bmPlannedVsActualCostController');

const B1 = '65419e61105441587e2dec99';
const B2 = '654946b2bc5772e8caf7e962';
const B3 = '654946c8bc5772e8caf7e963';
const projects = [
  { _id: B2, name: 'Building 2' },
  { _id: B1, name: 'Building 1' },
  { _id: B3, name: 'Building 3' },
];

const makeRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnThis();
  res.json = jest.fn().mockReturnThis();
  return res;
};

const mockProjects = (list) => BuildingProject.find.mockReturnValue({ lean: () => list });
const mockPlanned = (rows) =>
  PlannedCost.collection.aggregate.mockReturnValue({ toArray: () => Promise.resolve(rows) });
const plannedMatch = () => PlannedCost.collection.aggregate.mock.calls[0][0][0].$match;
const actualPipeline = () => ActualCost.aggregate.mock.calls[0][0];

describe('bmPlannedVsActualCostController', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockProjects(projects);
    mockPlanned([]);
    ActualCost.aggregate.mockResolvedValue([]);
  });

  describe.each([
    ['getPlannedVsActual', getPlannedVsActual],
    ['getCostVarianceTrend', getCostVarianceTrend],
  ])('%s filter validation', (_name, handler) => {
    it.each([
      [{ projectId: 'bad' }, 'Invalid project ID'],
      [{ projectId: [B1] }, 'Invalid project ID'],
      [{ projectId: { $ne: null } }, 'Invalid project ID'],
      [{ category: 'Roofing' }, 'Invalid category'],
      [{ category: { $ne: null } }, 'Invalid category'],
      [{ startDate: ['2026-05-01'] }, 'Invalid startDate. Use YYYY-MM-DD'],
      [{ startDate: '05/01/2026' }, 'Invalid startDate. Use YYYY-MM-DD'],
      [{ startDate: '2026-05-10', endDate: '2026-05-01' }, 'startDate cannot be after endDate'],
    ])('returns 400 for %j', async (query, message) => {
      const res = makeRes();
      await handler({ query }, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ message });
      expect(BuildingProject.find).not.toHaveBeenCalled();
    });

    it('returns 404 when the project is not an active BM project', async () => {
      mockProjects([]);
      const res = makeRes();
      await handler({ query: { projectId: B1 } }, res);
      const [query, projection] = BuildingProject.find.mock.calls[0];
      expect(query.isActive).toBe(true);
      expect(String(query._id)).toBe(B1);
      expect(projection).toEqual({ name: 1 });
      expect(res.status).toHaveBeenCalledWith(404);
    });

    it('returns 500 and logs on a database error', async () => {
      const error = new Error('db down');
      ActualCost.aggregate.mockRejectedValue(error);
      const res = makeRes();
      await handler({ query: {} }, res);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(logger.logException).toHaveBeenCalledWith(error, expect.any(String));
    });
  });

  describe('getPlannedVsActual', () => {
    it('returns one row per BM project with cost data, sorted by name', async () => {
      mockPlanned([
        { _id: B2, planned: 2000 },
        { _id: B1, planned: 1000 },
      ]);
      ActualCost.aggregate.mockResolvedValue([
        { _id: B1, actual: 1200 },
        { _id: B3, actual: 300 },
      ]);
      const res = makeRes();
      await getPlannedVsActual({ query: {} }, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith([
        { projectId: B1, projectName: 'Building 1', planned: 1000, actual: 1200 },
        { projectId: B2, projectName: 'Building 2', planned: 2000, actual: 0 },
        { projectId: B3, projectName: 'Building 3', planned: 0, actual: 300 },
      ]);
    });

    it('matches project ids stored as ObjectId or string', async () => {
      mockProjects([projects[1]]);
      await getPlannedVsActual({ query: { projectId: B1 } }, makeRes());
      const ids = plannedMatch().projectId.$in.map(String);
      expect(ids).toEqual([B1, B1]);
      expect(plannedMatch().projectId.$in.map((id) => typeof id)).toEqual(['object', 'string']);
      expect(actualPipeline()[0].$match.projectId.$in.map(String)).toEqual([B1, B1]);
    });

    it('applies category to both sides and dates only to actual cost', async () => {
      await getPlannedVsActual(
        { query: { category: 'Plumbing', startDate: '2026-05-01', endDate: '2026-05-31' } },
        makeRes(),
      );
      expect(plannedMatch().category).toBe('Plumbing');
      expect(plannedMatch()).not.toHaveProperty('date');
      expect(actualPipeline()[0].$match.category).toBe('Plumbing');
      expect(actualPipeline()[2].$match.costDate).toEqual({
        $gte: new Date('2026-05-01T00:00:00.000Z'),
        $lte: new Date('2026-05-31T23:59:59.999Z'),
      });
    });

    it('returns an empty list when no project has cost data', async () => {
      const res = makeRes();
      await getPlannedVsActual({ query: {} }, res);
      expect(res.json).toHaveBeenCalledWith([]);
    });
  });

  describe('getCostVarianceTrend', () => {
    beforeEach(() => {
      mockPlanned([
        { _id: B1, planned: 1000 },
        { _id: B2, planned: 500 },
      ]);
      ActualCost.aggregate.mockResolvedValue([
        { _id: '2026-04-20', actual: 400 },
        { _id: '2026-05-02', actual: 600 },
        { _id: '2026-05-09', actual: 800 },
      ]);
    });

    it('returns cumulative actual minus total planned for each day', async () => {
      const res = makeRes();
      await getCostVarianceTrend({ query: {} }, res);
      expect(res.json).toHaveBeenCalledWith({
        totalPlanned: 1500,
        points: [
          {
            date: '2026-04-20',
            actual: 400,
            cumulativeActual: 400,
            planned: 1500,
            variance: -1100,
          },
          {
            date: '2026-05-02',
            actual: 600,
            cumulativeActual: 1000,
            planned: 1500,
            variance: -500,
          },
          { date: '2026-05-09', actual: 800, cumulativeActual: 1800, planned: 1500, variance: 300 },
        ],
      });
    });

    it('counts spend before startDate in the running total but hides those days', async () => {
      const res = makeRes();
      await getCostVarianceTrend({ query: { startDate: '2026-05-01' } }, res);
      const { points } = res.json.mock.calls[0][0];
      expect(points.map((p) => p.date)).toEqual(['2026-05-02', '2026-05-09']);
      expect(points[0].cumulativeActual).toBe(1000);
      // startDate is not sent to the database, so earlier spend is included
      expect(actualPipeline()[2].$match.costDate).toEqual({ $ne: null });
    });

    it('returns no points when there is no actual cost', async () => {
      ActualCost.aggregate.mockResolvedValue([]);
      const res = makeRes();
      await getCostVarianceTrend({ query: { projectId: B1 } }, res);
      expect(res.json).toHaveBeenCalledWith({ totalPlanned: 1500, points: [] });
    });
  });
});
