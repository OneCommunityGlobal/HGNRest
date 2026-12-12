jest.mock('../../../models/bmdashboard/buildingProject', () => ({
  findById: jest.fn(),
}));

const BuildingProject = require('../../../models/bmdashboard/buildingProject');
const { getExpensesByProject } = require('../bmActualVsPlannedCostController 2');

const mockProject = (project) => {
  const lean = jest.fn().mockResolvedValue(project);
  BuildingProject.findById.mockReturnValue({ lean });
  return lean;
};

// Checks totals and the 40/30/30 planned split with float tolerance.
const expectCosts = (payload, { materials, equipment, labor, actual, planned }) => {
  expect(payload.totalActualCost).toBeCloseTo(actual);
  expect(payload.totalPlannedCost).toBeCloseTo(planned);

  const [laborRow, equipmentRow, materialsRow] = payload.breakdown;
  expect(laborRow.actualCost).toBeCloseTo(labor);
  expect(laborRow.plannedCost).toBeCloseTo(planned * 0.4);
  expect(equipmentRow.actualCost).toBeCloseTo(equipment);
  expect(equipmentRow.plannedCost).toBeCloseTo(planned * 0.3);
  expect(materialsRow.actualCost).toBeCloseTo(materials);
  expect(materialsRow.plannedCost).toBeCloseTo(planned * 0.3);
};

describe('bmActualVsPlannedCostController 2', () => {
  describe('getExpensesByProject', () => {
    let req;
    let res;
    let randomSpy;
    let consoleErrorSpy;

    beforeEach(() => {
      jest.clearAllMocks();
      req = { params: { projectId: 'proj1' } };
      res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn().mockReturnThis(),
      };
      randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.5);
      consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      randomSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    });

    const payload = () => res.json.mock.calls[0][0];

    it('returns 404 when the project does not exist', async () => {
      const lean = mockProject(null);

      await getExpensesByProject(req, res);

      expect(BuildingProject.findById).toHaveBeenCalledWith('proj1');
      expect(lean).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Project not found' });
    });

    it('calculates costs from complete project data without random fallbacks', async () => {
      mockProject({
        name: 'Tower A',
        members: [{ hours: 10 }, { hours: 20 }],
        materials: [
          {
            stockBought: 5,
            purchaseRecord: [{ estUsageTime: '3 days' }, { estUsageTime: '2 weeks' }],
          },
          {
            stockBought: 10,
            purchaseRecord: [{ estUsageTime: '4 days' }, {}],
          },
        ],
      });

      await getExpensesByProject(req, res);

      expect(randomSpy).not.toHaveBeenCalled();
      expect(res.status).not.toHaveBeenCalled();
      // materials (5+10)*10; equipment (3+2+4 days)*50; labor 20*30h*2*0.98
      // planned 1000 + 0.8*150 + 0.7*450 + 0.4*2 + 0.6*30 = 1453.8 (below actual)
      expectCosts(payload(), {
        materials: 150,
        equipment: 450,
        labor: 1176,
        actual: 1776,
        planned: 1453.8,
      });
    });

    it('returns the project id, name and breakdown categories in order', async () => {
      mockProject({
        name: 'Tower A',
        members: [{ hours: 1 }],
        materials: [{ stockBought: 1, purchaseRecord: [{ estUsageTime: '1 day' }] }],
      });

      await getExpensesByProject(req, res);

      expect(payload()).toEqual({
        projectId: 'proj1',
        projectName: 'Tower A',
        totalActualCost: expect.any(Number),
        totalPlannedCost: expect.any(Number),
        breakdown: [
          { category: 'Labor', actualCost: expect.any(Number), plannedCost: expect.any(Number) },
          {
            category: 'Equipment',
            actualCost: expect.any(Number),
            plannedCost: expect.any(Number),
          },
          {
            category: 'Materials',
            actualCost: expect.any(Number),
            plannedCost: expect.any(Number),
          },
        ],
      });
    });

    it('uses random fallbacks for missing stock, unparseable usage time and missing purchase records', async () => {
      mockProject({
        name: 'Tower B',
        members: [{ hours: 8 }],
        materials: [
          // no stockBought -> qty floor(0.5*50)+1 = 26; 'abc' -> floor(0.5*30)+1 = 16 days
          { purchaseRecord: [{ estUsageTime: 'abc days' }] },
          // no purchaseRecord -> floor(0.5*30)+1 = 16 days
          { stockBought: 2 },
        ],
      });

      await getExpensesByProject(req, res);

      expect(randomSpy).toHaveBeenCalled();
      // materials 26*10 + 2*10; equipment (16+16)*50; labor 20*8*1*0.99
      // predicted 2349.2 exceeds actual, so planned is capped at actual
      expectCosts(payload(), {
        materials: 280,
        equipment: 1600,
        labor: 158.4,
        actual: 2038.4,
        planned: 2038.4,
      });
    });

    it.each([
      ['missing', undefined],
      ['empty', []],
    ])(
      'falls back to random totals when materials are %s and caps planned at actual',
      async (_label, materials) => {
        mockProject({ name: 'Empty Site', materials });

        await getExpensesByProject(req, res);

        // materials floor(0.5*1000)+500; equipment floor(0.5*2000)+1000; no members -> no labor
        // predicted 1000 + 800 + 1400 = 3200 exceeds actual 3000
        expectCosts(payload(), {
          materials: 1000,
          equipment: 2000,
          labor: 0,
          actual: 3000,
          planned: 3000,
        });
      },
    );

    it('floors the labor adjustment factor at 0.5 for large teams', async () => {
      mockProject({
        name: 'Big Site',
        members: Array.from({ length: 60 }, () => ({ hours: 1 })),
        materials: [{ stockBought: 1, purchaseRecord: [{ estUsageTime: '1 day' }] }],
      });

      await getExpensesByProject(req, res);

      // 1 - 0.01*60 = 0.4 -> floored to 0.5; labor 20*60h*60*0.5
      expect(payload().breakdown[0].actualCost).toBeCloseTo(36000);
    });

    it('returns 500 and logs when the database query fails', async () => {
      BuildingProject.findById.mockReturnValue({
        lean: jest.fn().mockRejectedValue(new Error('DB down')),
      });

      await getExpensesByProject(req, res);

      expect(consoleErrorSpy).toHaveBeenCalledWith('Error fetching project expenses:', 'DB down');
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'Internal Server Error' });
    });
  });
});
