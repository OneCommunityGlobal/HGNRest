jest.mock('../../../models/bmdashboard/buildingProject', () => ({
  findById: jest.fn(),
}));

jest.mock('../../../models/bmdashboard/buildingInventoryItem', () => ({
  buildingMaterial: { find: jest.fn() },
  buildingEquipment: { find: jest.fn() },
}));

jest.mock('../../../utilities/projectBudgetHelper', () => ({
  ...jest.requireActual('../../../utilities/projectBudgetHelper'),
  getProjectBudget: jest.fn(),
}));

jest.mock('../../../models/bmdashboard/projectBudget', () => ({}));

const BuildingProject = require('../../../models/bmdashboard/buildingProject');
const {
  buildingMaterial,
  buildingEquipment,
} = require('../../../models/bmdashboard/buildingInventoryItem');
const { getProjectBudget } = require('../../../utilities/projectBudgetHelper');
const { getExpensesByProject, usageTimeToDays } = require('../bmActualVsPlannedCostController');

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

const plannedByCategory = (payload) =>
  Object.fromEntries(payload.breakdown.map((item) => [item.category, item.plannedCost]));

describe('bmActualVsPlannedCostController.getExpensesByProject', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    BuildingProject.findById.mockReturnValue(
      lean({ name: 'Building 3', members: [{ hours: 100 }, { hours: 300 }] }),
    );
    buildingMaterial.find.mockReturnValue(lean([{ stockBought: 50 }]));
    buildingEquipment.find.mockReturnValue(
      lean([{ purchaseRecord: [{ estUsageTime: '10 days', quantity: 1, status: 'Approved' }] }]),
    );
    getProjectBudget.mockResolvedValue(null);
  });

  it('prices summed member hours once and uses inventory data for actual costs', async () => {
    const payload = (await callEndpoint()).json.mock.calls[0][0];

    // 400 hours * $20 * 0.98 adjustment, not multiplied by the 2 members again
    expect(payload.breakdown[0]).toMatchObject({ category: 'Labor', actualCost: 7840 });
    expect(payload.breakdown[1].actualCost).toBe(500); // 10 days * $50
    expect(payload.breakdown[2].actualCost).toBe(500); // 50 units * $10
    expect(payload.totalActualCost).toBe(8840);
    expect(buildingMaterial.find).toHaveBeenCalledWith({ project: PROJECT_ID }, 'stockBought');
  });

  it('returns the same numbers on every request and zero when there is no inventory', async () => {
    buildingMaterial.find.mockReturnValue(lean([]));
    buildingEquipment.find.mockReturnValue(lean([]));

    const first = (await callEndpoint()).json.mock.calls[0][0];
    const second = (await callEndpoint()).json.mock.calls[0][0];

    expect(second).toEqual(first);
    expect(first.breakdown[1].actualCost).toBe(0);
    expect(first.breakdown[2].actualCost).toBe(0);
  });

  it('uses the saved budget for planned costs', async () => {
    getProjectBudget.mockResolvedValue({
      categories: { labor: 4000, materials: 3000, equipment: 2000 },
    });

    const payload = (await callEndpoint()).json.mock.calls[0][0];

    expect(getProjectBudget).toHaveBeenCalledWith(PROJECT_ID);
    expect(payload.totalPlannedCost).toBe(9000);
    expect(payload.hasBudget).toBe(true);
    expect(plannedByCategory(payload)).toEqual({ Labor: 4000, Equipment: 2000, Materials: 3000 });
  });

  it('reports 0 planned and hasBudget false when no budget is set', async () => {
    const payload = (await callEndpoint()).json.mock.calls[0][0];

    expect(payload.totalPlannedCost).toBe(0);
    expect(payload.hasBudget).toBe(false);
    expect(plannedByCategory(payload)).toEqual({ Labor: 0, Equipment: 0, Materials: 0 });
  });

  it('converts weeks and months to days and multiplies by quantity', async () => {
    buildingEquipment.find.mockReturnValue(
      lean([
        {
          purchaseRecord: [
            { estUsageTime: '2 weeks', quantity: 1, status: 'Approved' },
            { estUsageTime: '1 month', quantity: 2, status: 'Approved' },
          ],
        },
      ]),
    );

    const payload = (await callEndpoint()).json.mock.calls[0][0];

    // (14 days * 1 + 30 days * 2) * $50
    expect(payload.breakdown[1].actualCost).toBe(3700);
  });

  it('does not count pending or rejected equipment requests as actual cost', async () => {
    buildingEquipment.find.mockReturnValue(
      lean([
        {
          purchaseRecord: [
            { estUsageTime: '10 days', quantity: 1, status: 'Pending' },
            { estUsageTime: '10 days', quantity: 1, status: 'Rejected' },
          ],
        },
      ]),
    );

    const payload = (await callEndpoint()).json.mock.calls[0][0];

    expect(payload.breakdown[1].actualCost).toBe(0);
  });

  it('ignores members with missing or non-numeric hours', async () => {
    BuildingProject.findById.mockReturnValue(
      lean({ name: 'Building 3', members: [{ hours: 100 }, {}, { hours: 'n/a' }] }),
    );

    const payload = (await callEndpoint()).json.mock.calls[0][0];

    // 100 hours * $20 * 0.97 adjustment for 3 members
    expect(payload.breakdown[0].actualCost).toBe(1940);
    expect(Number.isNaN(payload.totalActualCost)).toBe(false);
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
});

describe('usageTimeToDays', () => {
  it.each([
    ['5 days', 5],
    ['1 day', 1],
    ['2 weeks', 14],
    ['1 month', 30],
    ['3 Months', 90],
    ['1 year', 365],
    ['7', 7],
    ['', 0],
    [undefined, 0],
    ['a few days', 0],
  ])('%p is %p days', (input, days) => {
    expect(usageTimeToDays(input)).toBe(days);
  });
});
