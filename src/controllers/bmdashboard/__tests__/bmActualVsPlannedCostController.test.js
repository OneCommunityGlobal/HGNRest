jest.mock('../../../models/bmdashboard/buildingProject', () => ({ findById: jest.fn() }));
jest.mock('../../../models/bmdashboard/buildingTool', () => ({ find: jest.fn() }));
jest.mock('../../../models/bmdashboard/expenditure', () => ({ aggregate: jest.fn() }));
jest.mock('../../../services/bmdashboard/materialPurchaseCostService', () => ({
  getMaterialPurchaseCostByProject: jest.fn(),
}));
jest.mock('../../../startup/logger', () => ({
  logException: jest.fn(),
  logInfo: jest.fn(),
}));

const BuildingProject = require('../../../models/bmdashboard/buildingProject');
const BuildingTool = require('../../../models/bmdashboard/buildingTool');
const Expenditure = require('../../../models/bmdashboard/expenditure');
const {
  getMaterialPurchaseCostByProject,
} = require('../../../services/bmdashboard/materialPurchaseCostService');
const logger = require('../../../startup/logger');
const { getExpensesByProject } = require('../bmActualVsPlannedCostController');

const PROJECT_ID = '507f1f77bcf86cd799439011';

const makeRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

const mockProject = (project) => {
  BuildingProject.findById.mockReturnValue({ lean: jest.fn().mockResolvedValue(project) });
};

const mockTools = (tools) => {
  BuildingTool.find.mockReturnValue({
    select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(tools) }),
  });
};

const project = {
  _id: PROJECT_ID,
  name: 'Building 1',
  members: [{ hours: 10 }, { hours: 6 }, {}],
};

const tools = [
  {
    purchaseRecord: [
      { status: 'Approved', quantity: 2, unitPrice: 100 },
      { status: 'Pending', quantity: 5, unitPrice: 100 },
    ],
  },
  { purchaseRecord: [{ status: 'approved ', quantity: 1, unitPrice: 50 }] },
  {},
];

const callController = async (projectId = PROJECT_ID) => {
  const res = makeRes();
  await getExpensesByProject({ params: { projectId } }, res);
  return res;
};

describe('bmActualVsPlannedCostController.getExpensesByProject', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockProject(project);
    mockTools(tools);
    getMaterialPurchaseCostByProject.mockResolvedValue([
      { project: PROJECT_ID, totalCost: 1234.5 },
    ]);
    Expenditure.aggregate.mockResolvedValue([
      { _id: 'Materials', amount: 2000 },
      { _id: 'Labor', amount: 500 },
      { _id: 'Equipment', amount: 300 },
    ]);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns actual costs from stored data and planned costs from Expenditure', async () => {
    const res = await callController();

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      projectName: 'Building 1',
      totalActualCost: 400 + 250 + 1234.5,
      totalPlannedCost: 2800,
      breakdown: [
        // Labor: (10 + 6 + 0) hours x 25/hr, counted once per member
        { category: 'Labor', actualCost: 400, plannedCost: 500 },
        // Equipment: approved tool purchases only (2 x 100 + 1 x 50)
        { category: 'Equipment', actualCost: 250, plannedCost: 300 },
        { category: 'Materials', actualCost: 1234.5, plannedCost: 2000 },
      ],
    });
  });

  it('uses the shared material purchase cost service for materials actual', async () => {
    await callController();

    expect(getMaterialPurchaseCostByProject).toHaveBeenCalledWith({ projectIds: [PROJECT_ID] });
  });

  it('reads only planned Expenditure records for this project', async () => {
    await callController();

    const pipeline = Expenditure.aggregate.mock.calls[0][0];
    expect(pipeline[0].$match.type).toBe('planned');
    expect(pipeline[0].$match.projectId.toString()).toBe(PROJECT_ID);
  });

  it('returns identical output for the same data and never uses Math.random', async () => {
    const randomSpy = jest.spyOn(Math, 'random');

    const first = await callController();
    const second = await callController();

    expect(randomSpy).not.toHaveBeenCalled();
    expect(second.json.mock.calls[0][0]).toEqual(first.json.mock.calls[0][0]);
  });

  it('returns 0 for every category when there is no stored data', async () => {
    mockProject({ _id: PROJECT_ID, name: 'Empty' });
    mockTools([]);
    getMaterialPurchaseCostByProject.mockResolvedValue([]);
    Expenditure.aggregate.mockResolvedValue([]);

    const res = await callController();

    expect(res.json).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      projectName: 'Empty',
      totalActualCost: 0,
      totalPlannedCost: 0,
      breakdown: [
        { category: 'Labor', actualCost: 0, plannedCost: 0 },
        { category: 'Equipment', actualCost: 0, plannedCost: 0 },
        { category: 'Materials', actualCost: 0, plannedCost: 0 },
      ],
    });
  });

  it('returns planned 0 for categories without a planned record', async () => {
    Expenditure.aggregate.mockResolvedValue([{ _id: 'Labor', amount: 500 }]);

    const res = await callController();
    const { breakdown, totalPlannedCost } = res.json.mock.calls[0][0];

    expect(breakdown.map((item) => item.plannedCost)).toEqual([500, 0, 0]);
    expect(totalPlannedCost).toBe(500);
  });

  it('returns 400 for an invalid project id without querying', async () => {
    const res = await callController('not-an-id');

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Invalid project ID' });
    expect(BuildingProject.findById).not.toHaveBeenCalled();
  });

  it('returns 404 when the project does not exist', async () => {
    mockProject(null);

    const res = await callController();

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ error: 'Project not found' });
  });

  it('returns 500 and logs when a query fails', async () => {
    getMaterialPurchaseCostByProject.mockRejectedValue(new Error('DB down'));

    const res = await callController();

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'Internal Server Error' });
    expect(logger.logException).toHaveBeenCalled();
  });
});
