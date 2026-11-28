jest.mock('../../../models/bmdashboard/expenditureCostBreakdown', () => ({
  distinct: jest.fn(),
  aggregate: jest.fn(),
}));

jest.mock('../../../models/bmdashboard/buildingProject', () => ({
  find: jest.fn(),
}));

jest.mock('../../../startup/logger', () => ({
  logException: jest.fn(),
  logInfo: jest.fn(),
}));

const ExpenditureCostBreakdown = require('../../../models/bmdashboard/expenditureCostBreakdown');
const BuildingProject = require('../../../models/bmdashboard/buildingProject');
const logger = require('../../../startup/logger');
const {
  getProjectsWithExpenditure,
  getCostBreakdown,
} = require('../expenditureCostBreakdownController');

const VALID_ID = '507f1f77bcf86cd799439011';
const OTHER_ID = '507f1f77bcf86cd799439012';

const makeRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnThis();
  res.json = jest.fn().mockReturnThis();
  return res;
};

describe('expenditureCostBreakdownController', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('getProjectsWithExpenditure', () => {
    it('returns project ids with names, sorted by name, falling back to id', async () => {
      ExpenditureCostBreakdown.distinct.mockResolvedValue([VALID_ID, OTHER_ID]);
      BuildingProject.find.mockReturnValue({
        select: () => ({ lean: () => Promise.resolve([{ _id: VALID_ID, name: 'Zeta' }]) }),
      });

      const res = makeRes();
      await getProjectsWithExpenditure({}, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        data: [
          { projectId: OTHER_ID, projectName: OTHER_ID },
          { projectId: VALID_ID, projectName: 'Zeta' },
        ],
      });
    });

    it('returns 500 and logs on failure', async () => {
      ExpenditureCostBreakdown.distinct.mockRejectedValue(new Error('db down'));
      const res = makeRes();
      await getProjectsWithExpenditure({}, res);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(logger.logException).toHaveBeenCalled();
    });
  });

  describe('getCostBreakdown', () => {
    const call = async (projectId, query) => {
      const res = makeRes();
      await getCostBreakdown({ params: { projectId }, query }, res);
      return res;
    };

    it('rejects an invalid project id', async () => {
      const res = await call('bad-id', {});
      expect(res.status).toHaveBeenCalledWith(400);
      expect(ExpenditureCostBreakdown.aggregate).not.toHaveBeenCalled();
    });

    it('rejects From after To', async () => {
      const res = await call(VALID_ID, { fromDate: '2025-03-10', toDate: '2025-03-01' });
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'From date cannot be after To date' });
    });

    it('rejects future dates', async () => {
      const res = await call(VALID_ID, { fromDate: '2025-01-01', toDate: '2999-01-01' });
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'Dates cannot be in the future' });
    });

    it('rejects malformed dates', async () => {
      const res = await call(VALID_ID, { fromDate: '03/01/2025', toDate: '2025-03-10' });
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('returns current vs previous period breakdown with per-category changes', async () => {
      ExpenditureCostBreakdown.aggregate
        .mockResolvedValueOnce([
          { _id: 'Plumbing', totalCost: 200 },
          { _id: 'Electrical', totalCost: 100 },
        ])
        .mockResolvedValueOnce([{ _id: 'Plumbing', totalCost: 100 }]);

      const res = await call(VALID_ID, { fromDate: '2025-03-01', toDate: '2025-03-10' });

      expect(res.status).toHaveBeenCalledWith(200);
      const body = res.json.mock.calls[0][0];
      expect(body.current).toEqual({
        plumbing: 200,
        electrical: 100,
        structural: 0,
        mechanical: 0,
      });
      expect(body.currentTotal).toBe(300);
      expect(body.previousTotal).toBe(100);
      expect(body.percentageChange).toBe(200);
      expect(body.categoryChanges).toEqual({
        plumbing: 100,
        electrical: null,
        structural: null,
        mechanical: null,
      });
      // 10-day range -> previous period is the 10 days before it
      expect(body.previousDateRange).toEqual({ from: '2025-02-19', to: '2025-02-28' });
    });

    it('returns null percentageChange when there is no previous data', async () => {
      ExpenditureCostBreakdown.aggregate
        .mockResolvedValueOnce([{ _id: 'Structural', totalCost: 50 }])
        .mockResolvedValueOnce([]);
      const res = await call(VALID_ID, { fromDate: '2025-03-01', toDate: '2025-03-31' });
      expect(res.json.mock.calls[0][0].percentageChange).toBeNull();
    });
  });
});
