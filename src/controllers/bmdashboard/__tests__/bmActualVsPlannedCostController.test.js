jest.mock('../../../models/bmdashboard/buildingProject');
jest.mock('../../../models/bmdashboard/buildingInventoryItem', () => ({
  buildingMaterial: { find: jest.fn() },
  buildingEquipment: { find: jest.fn() },
}));

const BuildingProject = require('../../../models/bmdashboard/buildingProject');
const {
  buildingMaterial,
  buildingEquipment,
} = require('../../../models/bmdashboard/buildingInventoryItem');
const { getExpensesByProject } = require('../bmActualVsPlannedCostController');

const lean = (value) => ({ lean: jest.fn().mockResolvedValue(value) });

const callEndpoint = async () => {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  await getExpensesByProject({ params: { projectId: 'p1' } }, res);
  return res;
};

describe('getExpensesByProject', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    BuildingProject.findById.mockImplementation(() =>
      lean({ name: 'Building 3', members: [{ hours: 100 }, { hours: 300 }] }),
    );
    buildingMaterial.find.mockImplementation(() => lean([{ stockBought: 50 }]));
    buildingEquipment.find.mockImplementation(() =>
      lean([{ purchaseRecord: [{ estUsageTime: '10 days' }] }]),
    );
  });

  it('prices summed member hours once and uses inventory data, so totals are realistic', async () => {
    const res = await callEndpoint();
    const body = res.json.mock.calls[0][0];

    // 400 hours * $20 * 0.98 adjustment, not multiplied by the 2 members again
    expect(body.breakdown[0]).toMatchObject({ category: 'Labor', actualCost: 7840 });
    expect(body.breakdown[1].actualCost).toBe(500); // 10 days * $50
    expect(body.breakdown[2].actualCost).toBe(500); // 50 units * $10
    expect(body.totalActualCost).toBe(8840);
    // 1000 + 0.8 * 500 + 0.7 * 500 + 0.4 * 2 + 0.6 * 7840
    expect(body.totalPlannedCost).toBeCloseTo(6454.8);
    expect(buildingMaterial.find).toHaveBeenCalledWith({ project: 'p1' }, 'stockBought');
  });

  it('returns the same numbers on every request and zero when there is no inventory', async () => {
    buildingMaterial.find.mockImplementation(() => lean([]));
    buildingEquipment.find.mockImplementation(() => lean([]));

    const first = (await callEndpoint()).json.mock.calls[0][0];
    const second = (await callEndpoint()).json.mock.calls[0][0];

    expect(second).toEqual(first);
    expect(first.breakdown[1].actualCost).toBe(0);
    expect(first.breakdown[2].actualCost).toBe(0);
  });

  it('returns 404 when the project does not exist', async () => {
    BuildingProject.findById.mockImplementation(() => lean(null));
    const res = await callEndpoint();
    expect(res.status).toHaveBeenCalledWith(404);
  });
});
