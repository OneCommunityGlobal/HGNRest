jest.mock('../../../models/bmdashboard/buildingProject', () => ({
  findById: jest.fn(),
}));

jest.mock('../../../models/bmdashboard/buildingTool', () => ({
  find: jest.fn(),
}));

jest.mock('../../../services/bmdashboard/materialPurchaseCostService', () => ({
  getMaterialPurchaseCostByProject: jest.fn(),
}));

jest.mock('../../../utilities/projectBudgetHelper', () => ({
  ...jest.requireActual('../../../utilities/projectBudgetHelper'),
  getProjectBudget: jest.fn(),
}));

jest.mock('../../../models/bmdashboard/projectBudget', () => ({}));

const BuildingProject = require('../../../models/bmdashboard/buildingProject');
const BuildingTool = require('../../../models/bmdashboard/buildingTool');
const {
  getMaterialPurchaseCostByProject,
} = require('../../../services/bmdashboard/materialPurchaseCostService');
const { getProjectBudget } = require('../../../utilities/projectBudgetHelper');
const { getExpensesByProject } = require('../bmActualVsPlannedCostController');

const PROJECT_ID = '507f1f77bcf86cd799439011';

const lean = (value) => ({ lean: () => Promise.resolve(value) });

const makeRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnThis();
  res.json = jest.fn().mockReturnThis();
  return res;
};

const callEndpoint = async (projectId = PROJECT_ID) => {
  const res = makeRes();
  await getExpensesByProject({ params: { projectId } }, res);
  return res;
};

const actualByCategory = (payload) =>
  Object.fromEntries(payload.breakdown.map((item) => [item.category, item.actualCost]));

const plannedByCategory = (payload) =>
  Object.fromEntries(payload.breakdown.map((item) => [item.category, item.plannedCost]));

describe('bmActualVsPlannedCostController.getExpensesByProject', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    BuildingProject.findById.mockReturnValue(
      lean({ name: 'Building 3', members: [{ hours: 100 }, { hours: 300 }] }),
    );
    getMaterialPurchaseCostByProject.mockResolvedValue([{ project: PROJECT_ID, totalCost: 1500 }]);
    BuildingTool.find.mockReturnValue(
      lean([{ purchaseRecord: [{ status: 'Approved', quantity: 2, unitPrice: 250 }] }]),
    );
    getProjectBudget.mockResolvedValue(null);
  });

  it('uses the same cost rules as the other Financials cards', async () => {
    const payload = (await callEndpoint()).json.mock.calls[0][0];

    expect(getMaterialPurchaseCostByProject).toHaveBeenCalledWith({ projectIds: [PROJECT_ID] });
    expect(BuildingTool.find).toHaveBeenCalledWith({ project: PROJECT_ID }, 'purchaseRecord');
    // Labor: 400 hours x $25. Materials: approved purchases. Equipment: 2 x $250.
    expect(actualByCategory(payload)).toEqual({ Labor: 10000, Equipment: 500, Materials: 1500 });
    expect(payload.totalActualCost).toBe(12000);
  });

  it('returns identical numbers on repeated calls (no random values)', async () => {
    const first = (await callEndpoint()).json.mock.calls[0][0];
    const second = (await callEndpoint()).json.mock.calls[0][0];

    expect(second).toEqual(first);
  });

  it('shows 0 for a project with no purchases', async () => {
    getMaterialPurchaseCostByProject.mockResolvedValue([]);
    BuildingTool.find.mockReturnValue(lean([]));

    const payload = (await callEndpoint()).json.mock.calls[0][0];

    expect(actualByCategory(payload)).toMatchObject({ Equipment: 0, Materials: 0 });
  });

  it('does not count pending or rejected tool purchases', async () => {
    BuildingTool.find.mockReturnValue(
      lean([
        {
          purchaseRecord: [
            { status: 'Pending', quantity: 1, unitPrice: 100 },
            { status: 'Rejected', quantity: 1, unitPrice: 100 },
          ],
        },
      ]),
    );

    const payload = (await callEndpoint()).json.mock.calls[0][0];

    expect(actualByCategory(payload).Equipment).toBe(0);
  });

  it('ignores members with missing or non-numeric hours', async () => {
    BuildingProject.findById.mockReturnValue(
      lean({ name: 'Building 3', members: [{ hours: 100 }, {}, { hours: 'n/a' }] }),
    );

    const payload = (await callEndpoint()).json.mock.calls[0][0];

    expect(actualByCategory(payload).Labor).toBe(2500);
    expect(Number.isNaN(payload.totalActualCost)).toBe(false);
  });

  it('rounds currency to cents', async () => {
    getMaterialPurchaseCostByProject.mockResolvedValue([{ totalCost: 0.1 + 0.2 }]);
    BuildingTool.find.mockReturnValue(lean([]));
    BuildingProject.findById.mockReturnValue(lean({ name: 'Building 3', members: [] }));

    const payload = (await callEndpoint()).json.mock.calls[0][0];

    expect(payload.totalActualCost).toBe(0.3);
  });

  it('uses the saved project budget for planned costs', async () => {
    getProjectBudget.mockResolvedValue({
      categories: { labor: 4000, equipment: 2000, materials: 3000 },
    });

    const payload = (await callEndpoint()).json.mock.calls[0][0];

    expect(getProjectBudget).toHaveBeenCalledWith(PROJECT_ID);
    expect(payload.totalPlannedCost).toBe(9000);
    expect(payload.hasBudget).toBe(true);
    expect(plannedByCategory(payload)).toEqual({ Labor: 4000, Equipment: 2000, Materials: 3000 });
  });

  it('reports planned costs as 0 when no budget is set', async () => {
    const payload = (await callEndpoint()).json.mock.calls[0][0];

    expect(payload.totalPlannedCost).toBe(0);
    expect(payload.hasBudget).toBe(false);
    expect(plannedByCategory(payload)).toEqual({ Labor: 0, Equipment: 0, Materials: 0 });
  });

  it('returns 400 for an invalid project ID without querying the database', async () => {
    const res = await callEndpoint('not-a-valid-id');

    expect(res.status).toHaveBeenCalledWith(400);
    expect(BuildingProject.findById).not.toHaveBeenCalled();
  });

  it('returns 404 when the project does not exist', async () => {
    BuildingProject.findById.mockReturnValue(lean(null));

    const res = await callEndpoint();

    expect(res.status).toHaveBeenCalledWith(404);
    expect(getProjectBudget).not.toHaveBeenCalled();
  });

  it('returns 500 when a cost query fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    getMaterialPurchaseCostByProject.mockRejectedValue(new Error('db down'));

    const res = await callEndpoint();

    expect(res.status).toHaveBeenCalledWith(500);
  });
});
