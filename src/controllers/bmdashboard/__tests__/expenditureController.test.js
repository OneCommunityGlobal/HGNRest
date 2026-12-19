jest.mock('../../../models/bmdashboard/expenditure', () => ({
  distinct: jest.fn(),
  aggregate: jest.fn(),
}));

jest.mock('../../../services/bmdashboard/materialPurchaseCostService', () => ({
  getMaterialPurchaseCostByProject: jest.fn(),
}));

jest.mock('../../../startup/logger', () => ({
  logException: jest.fn(),
  logInfo: jest.fn(),
}));

const Expenditure = require('../../../models/bmdashboard/expenditure');
const {
  getMaterialPurchaseCostByProject,
} = require('../../../services/bmdashboard/materialPurchaseCostService');
const logger = require('../../../startup/logger');
const { getProjectExpensesPie, getProjectIdsWithExpenditure } = require('../expenditureController');

const VALID_ID = '507f1f77bcf86cd799439011';
const INVALID_ID = 'not-a-valid-id';

const makeRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnThis();
  res.json = jest.fn().mockReturnThis();
  return res;
};

describe('expenditureController', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getMaterialPurchaseCostByProject.mockResolvedValue([]);
  });

  // ---------------------------------------------------------------------------
  describe('getProjectIdsWithExpenditure', () => {
    it('returns 200 with the array of project IDs on success', async () => {
      const ids = [VALID_ID, '507f1f77bcf86cd799439012'];
      Expenditure.distinct.mockResolvedValue(ids);

      const res = makeRes();
      await getProjectIdsWithExpenditure({}, res);

      expect(Expenditure.distinct).toHaveBeenCalledWith('projectId');
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(ids);
    });

    it('returns 200 with an empty array when no expenditure records exist', async () => {
      Expenditure.distinct.mockResolvedValue([]);

      const res = makeRes();
      await getProjectIdsWithExpenditure({}, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith([]);
    });

    it('returns 500 and calls logger on DB error', async () => {
      const error = new Error('DB failure');
      Expenditure.distinct.mockRejectedValue(error);

      const res = makeRes();
      await getProjectIdsWithExpenditure({}, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ message: 'Failed to retrieve project IDs' });
      expect(logger.logException).toHaveBeenCalledWith(
        error,
        'expenditureController.getProjectIdsWithExpenditure',
      );
    });
  });

  // ---------------------------------------------------------------------------
  describe('getProjectExpensesPie', () => {
    it('returns 400 for an invalid projectId without calling aggregate', async () => {
      const req = { params: { projectId: INVALID_ID } };
      const res = makeRes();

      await getProjectExpensesPie(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ message: 'Invalid project ID' });
      expect(Expenditure.aggregate).not.toHaveBeenCalled();
      expect(getMaterialPurchaseCostByProject).not.toHaveBeenCalled();
    });

    it('returns 400 for a short non-hex string without calling aggregate', async () => {
      const req = { params: { projectId: '12345' } };
      const res = makeRes();

      await getProjectExpensesPie(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(Expenditure.aggregate).not.toHaveBeenCalled();
    });

    it('returns 200 with { actual, planned } shape on success', async () => {
      Expenditure.aggregate.mockResolvedValue([
        { _id: { type: 'actual', category: 'Labor' }, amount: 1000 },
        { _id: { type: 'actual', category: 'Equipment' }, amount: 700 },
        { _id: { type: 'planned', category: 'Equipment' }, amount: 2000 },
      ]);
      getMaterialPurchaseCostByProject.mockResolvedValue([
        { project: VALID_ID, totalCost: 127636 },
      ]);

      const req = { params: { projectId: VALID_ID } };
      const res = makeRes();

      await getProjectExpensesPie(req, res);

      expect(Expenditure.aggregate).toHaveBeenCalledTimes(1);
      expect(res.json).toHaveBeenCalledWith({
        actual: [
          { category: 'Labor', amount: 1000 },
          { category: 'Equipment', amount: 700 },
          { category: 'Materials', amount: 127636 },
        ],
        planned: [{ category: 'Equipment', amount: 2000 }],
      });
      // status should NOT be explicitly set to 200 (res.json implies 200)
      expect(res.status).not.toHaveBeenCalled();
    });

    it('takes actual Materials from approved purchases for the same project, all-time', async () => {
      Expenditure.aggregate.mockResolvedValue([]);
      getMaterialPurchaseCostByProject.mockResolvedValue([{ project: VALID_ID, totalCost: 500 }]);

      const res = makeRes();
      await getProjectExpensesPie({ params: { projectId: VALID_ID } }, res);

      // No dates: the same period as Total Material Cost Per Project
      expect(getMaterialPurchaseCostByProject).toHaveBeenCalledWith({ projectIds: [VALID_ID] });
      expect(res.json.mock.calls[0][0].actual).toEqual([{ category: 'Materials', amount: 500 }]);
    });

    it('ignores actual Materials expenditure records but keeps planned Materials', async () => {
      Expenditure.aggregate.mockResolvedValue([
        { _id: { type: 'actual', category: 'Materials' }, amount: 1054 },
        { _id: { type: 'planned', category: 'Materials' }, amount: 2431 },
      ]);
      getMaterialPurchaseCostByProject.mockResolvedValue([{ project: VALID_ID, totalCost: 900 }]);

      const res = makeRes();
      await getProjectExpensesPie({ params: { projectId: VALID_ID } }, res);

      expect(res.json).toHaveBeenCalledWith({
        actual: [{ category: 'Materials', amount: 900 }],
        planned: [{ category: 'Materials', amount: 2431 }],
      });
    });

    it('returns actual Materials of 0 when no expenditure or purchases exist', async () => {
      Expenditure.aggregate.mockResolvedValue([]);

      const req = { params: { projectId: VALID_ID } };
      const res = makeRes();

      await getProjectExpensesPie(req, res);

      expect(res.json).toHaveBeenCalledWith({
        actual: [{ category: 'Materials', amount: 0 }],
        planned: [],
      });
    });

    it('returns 500 and calls logger with projectId on DB error', async () => {
      const error = new Error('Aggregate failed');
      Expenditure.aggregate.mockRejectedValue(error);

      const req = { params: { projectId: VALID_ID } };
      const res = makeRes();

      await getProjectExpensesPie(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Server error retrieving expenses pie data.',
      });
      expect(logger.logException).toHaveBeenCalledWith(
        error,
        'expenditureController.getProjectExpensesPie',
        { projectId: VALID_ID },
      );
    });

    it('returns 500 when the material purchase cost lookup fails', async () => {
      const error = new Error('Material lookup failed');
      Expenditure.aggregate.mockResolvedValue([]);
      getMaterialPurchaseCostByProject.mockRejectedValue(error);

      const res = makeRes();
      await getProjectExpensesPie({ params: { projectId: VALID_ID } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(logger.logException).toHaveBeenCalledWith(
        error,
        'expenditureController.getProjectExpensesPie',
        { projectId: VALID_ID },
      );
    });
  });
});
