// Total Material Cost Per Project, Actual vs Planned Costs and the Actual Expenditure pie
// must show the same material cost for a project. All three use the real
// materialPurchaseCostService here; only the database models are mocked.
jest.mock('../../../models/bmdashboard/buildingMaterial', () => ({ aggregate: jest.fn() }));
jest.mock('../../../models/bmdashboard/buildingProject', () => ({ findById: jest.fn() }));
jest.mock('../../../models/bmdashboard/buildingTool', () => ({ find: jest.fn() }));
jest.mock('../../../models/bmdashboard/expenditure', () => ({ aggregate: jest.fn() }));
jest.mock('../../../utilities/cache', () => ({ get: jest.fn(), set: jest.fn() }));
jest.mock('../../../startup/logger', () => ({
  logException: jest.fn(),
  logInfo: jest.fn(),
}));

const BuildingMaterial = require('../../../models/bmdashboard/buildingMaterial');
const BuildingProject = require('../../../models/bmdashboard/buildingProject');
const BuildingTool = require('../../../models/bmdashboard/buildingTool');
const Expenditure = require('../../../models/bmdashboard/expenditure');
const materialCostController = require('../../materialCostController');
const { getExpensesByProject } = require('../bmActualVsPlannedCostController');
const { getProjectExpensesPie } = require('../expenditureController');

const PROJECT_ID = '507f1f77bcf86cd799439011';
const OTHER_PROJECT_ID = '507f1f77bcf86cd799439012';
// Building 1 in the ticket: $127,636 of approved material purchases
const BUILDING_1_MATERIAL_COST = 127636;

const makeRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

const materialPipeline = (callIndex) => BuildingMaterial.aggregate.mock.calls[callIndex][0];
const matchStage = (pipeline) => pipeline.find((stage) => stage.$match).$match;
const withoutMatch = (pipeline) => pipeline.filter((stage) => !stage.$match);

async function getTotalMaterialCostK(query) {
  const res = makeRes();
  await materialCostController().getMaterialCosts({ query }, res);
  return res.json.mock.calls[0][0];
}

async function getActualVsPlannedMaterials() {
  const res = makeRes();
  await getExpensesByProject({ params: { projectId: PROJECT_ID } }, res);
  return res.json.mock.calls[0][0].breakdown.find((item) => item.category === 'Materials');
}

async function getPieActualMaterials() {
  const res = makeRes();
  await getProjectExpensesPie({ params: { projectId: PROJECT_ID } }, res);
  return res.json.mock.calls[0][0].actual.find((item) => item.category === 'Materials');
}

describe('material cost consistency across dashboards', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    BuildingMaterial.aggregate.mockResolvedValue([
      { project: PROJECT_ID, totalCost: BUILDING_1_MATERIAL_COST },
    ]);
    BuildingProject.findById.mockReturnValue({
      lean: jest.fn().mockResolvedValue({ _id: PROJECT_ID, name: 'Building 1', members: [] }),
    });
    BuildingTool.find.mockReturnValue({
      select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
    });
    // Old expenditure records that disagree with the purchases must not leak through
    Expenditure.aggregate.mockImplementation(async (pipeline) =>
      pipeline[1].$group._id.type
        ? [
            { _id: { type: 'actual', category: 'Materials' }, amount: 1054 },
            { _id: { type: 'planned', category: 'Materials' }, amount: 2431 },
          ]
        : [{ _id: 'Materials', amount: 2431 }],
    );
  });

  it('shows the same materials cost for the same project on all three charts', async () => {
    const [tmcpp] = await getTotalMaterialCostK({ projectId: PROJECT_ID });
    const avp = await getActualVsPlannedMaterials();
    const pie = await getPieActualMaterials();

    expect(tmcpp.totalCostK * 1000).toBeCloseTo(BUILDING_1_MATERIAL_COST);
    expect(avp.actualCost).toBe(BUILDING_1_MATERIAL_COST);
    expect(pie.amount).toBe(BUILDING_1_MATERIAL_COST);
    expect(avp.plannedCost).toBe(2431);
  });

  it('runs the exact same aggregation (status, period, unit-price fallback) for one project', async () => {
    await getTotalMaterialCostK({ projectId: PROJECT_ID });
    await getActualVsPlannedMaterials();
    await getPieActualMaterials();

    expect(BuildingMaterial.aggregate).toHaveBeenCalledTimes(3);
    expect(materialPipeline(1)).toEqual(materialPipeline(0));
    expect(materialPipeline(2)).toEqual(materialPipeline(0));

    const match = matchStage(materialPipeline(0));
    expect(match['purchaseRecord.status']).toBe('Approved');
    // All-time, like Total Material Cost Per Project
    expect(match['purchaseRecord.date']).toBeUndefined();
  });

  it('matches the all-projects Total Material Cost query apart from the project filter', async () => {
    BuildingMaterial.aggregate.mockResolvedValueOnce([
      { project: PROJECT_ID, totalCost: BUILDING_1_MATERIAL_COST },
      { project: OTHER_PROJECT_ID, totalCost: 5000 },
    ]);

    const allProjects = await getTotalMaterialCostK({});
    const avp = await getActualVsPlannedMaterials();

    const building1 = allProjects.find((row) => row.project === PROJECT_ID);
    expect(building1.totalCostK * 1000).toBeCloseTo(avp.actualCost);

    const { project: allFilter, ...allMatch } = matchStage(materialPipeline(0));
    const { project: oneFilter, ...oneMatch } = matchStage(materialPipeline(1));
    expect(allFilter).toBeUndefined();
    expect(oneFilter.$in.map(String)).toEqual([PROJECT_ID]);
    expect(oneMatch).toEqual(allMatch);
    expect(withoutMatch(materialPipeline(1))).toEqual(withoutMatch(materialPipeline(0)));
  });
});
