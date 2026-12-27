jest.mock('../../startup/logger', () => ({ logException: jest.fn() }));

const mongoose = require('mongoose');
const logger = require('../../startup/logger');
const createController = require('./bmFinancialController');

describe('building financial controller', () => {
  const projectId = '507f1f77bcf86cd799439011';
  let Project;
  let Material;
  let Tool;
  let controller;
  let res;
  const project = (overrides = {}) => ({
    _id: projectId,
    members: [
      { hours: 2, hourlyRate: 25 },
      { hours: 3, hourlyRate: 25 },
    ],
    ...overrides,
  });
  const purchase = (overrides = {}) => ({
    quantity: 2,
    unitPrice: 10,
    status: 'Approved',
    date: new Date(2026, 11, 5),
    ...overrides,
  });
  const req = (overrides = {}) => ({ params: { projectId }, query: {}, ...overrides });

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    Project = { findById: jest.fn().mockResolvedValue(project()), find: jest.fn() };
    Material = { find: jest.fn().mockResolvedValue([{ purchaseRecord: [purchase()] }]) };
    Tool = {
      find: jest.fn().mockResolvedValue([{ purchaseRecord: [purchase({ unitPrice: 5 })] }]),
    };
    controller = createController(Project, Material, Tool);
    res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe.each(['getTotalProjectCost', 'getCostBreakdown'])('%s', (handler) => {
    test('returns calculated approved purchase and member labor costs', async () => {
      await controller[handler](req(), res);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        handler === 'getTotalProjectCost'
          ? { totalCost: 155 }
          : { materialsCost: 20, toolsCost: 10, laborCost: 125 },
      );
      expect(Material.find).toHaveBeenCalledWith({ project: projectId });
      expect(Tool.find).toHaveBeenCalledWith({ project: projectId });
    });

    test('rejects an invalid project id before database access', async () => {
      await controller[handler](req({ params: { projectId: 'not-an-id' } }), res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ message: 'Invalid project ID' });
      expect(Project.findById).not.toHaveBeenCalled();
      expect(Material.find).not.toHaveBeenCalled();
    });

    test('returns not found without loading purchases', async () => {
      Project.findById.mockResolvedValue(null);
      await controller[handler](req(), res);
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ message: 'Project not found' });
      expect(Material.find).not.toHaveBeenCalled();
    });

    test.each(['project', 'materials', 'tools', 'labor'])(
      'handles %s lookup failure',
      async (step) => {
        const error = new Error(`${step} unavailable`);
        if (step === 'project') Project.findById.mockRejectedValue(error);
        if (step === 'materials') Material.find.mockRejectedValue(error);
        if (step === 'tools') Tool.find.mockRejectedValue(error);
        if (step === 'labor') {
          Project.findById.mockResolvedValueOnce(project()).mockRejectedValueOnce(error);
        }
        await controller[handler](req(), res);
        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.json).toHaveBeenCalledWith({ message: error.message });
        expect(logger.logException).toHaveBeenCalledWith(error.message);
      },
    );
  });

  test('sums approved records across documents and ignores pending or rejected purchases', async () => {
    Material.find.mockResolvedValue([
      { purchaseRecord: [purchase(), purchase({ quantity: 3, unitPrice: 7 })] },
      { purchaseRecord: [purchase({ status: ' approved ', quantity: 1, unitPrice: 4 })] },
      { purchaseRecord: [purchase({ status: 'Pending' }), purchase({ status: 'Rejected' })] },
    ]);
    Tool.find.mockResolvedValue([
      { purchaseRecord: [purchase({ status: 'APPROVED', quantity: 3, unitPrice: 2 })] },
      { purchaseRecord: [purchase({ status: 'Pending' })] },
    ]);
    await controller.getCostBreakdown(req(), res);
    expect(res.json).toHaveBeenCalledWith({ materialsCost: 45, toolsCost: 6, laborCost: 125 });
  });

  test('treats missing purchase fields and non-array histories as zero cost', async () => {
    Material.find.mockResolvedValue([
      {},
      { purchaseRecord: null },
      {
        purchaseRecord: [purchase({ quantity: undefined }), purchase({ unitPrice: undefined }), {}],
      },
    ]);
    Tool.find.mockResolvedValue([
      {},
      { purchaseRecord: 'invalid' },
      { purchaseRecord: [{ quantity: null, unitPrice: null, status: null }] },
    ]);
    await controller.getCostBreakdown(req(), res);
    expect(res.json).toHaveBeenCalledWith({ materialsCost: 0, toolsCost: 0, laborCost: 125 });
  });

  test('returns zero costs for empty purchase and member collections', async () => {
    Material.find.mockResolvedValue([]);
    Tool.find.mockResolvedValue([]);
    Project.findById.mockResolvedValue(project({ members: [] }));
    await controller.getTotalProjectCost(req(), res);
    expect(res.json).toHaveBeenCalledWith({ totalCost: 0 });
  });

  test.each([null, {}, { members: null }])(
    'handles absent labor data: %j',
    async (laborProject) => {
      Project.findById.mockResolvedValueOnce(project()).mockResolvedValueOnce(laborProject);
      await controller.getCostBreakdown(req(), res);
      expect(res.json).toHaveBeenCalledWith({ materialsCost: 20, toolsCost: 10, laborCost: 0 });
    },
  );

  test('uses zero hours for members without hours while preserving fractional hours', async () => {
    Project.findById.mockResolvedValue(
      project({
        members: [{}, { hours: 0, hourlyRate: 25 }, { hours: 1.5, hourlyRate: 25 }],
      }),
    );
    await controller.getCostBreakdown(req(), res);
    expect(res.json).toHaveBeenCalledWith({ materialsCost: 20, toolsCost: 10, laborCost: 37.5 });
  });

  describe('project type reports', () => {
    test('filters projects by type and keeps their costs separate', async () => {
      Project.find.mockResolvedValue([project(), project({ _id: '507f1f77bcf86cd799439012' })]);
      Project.findById.mockResolvedValue(project({ members: [{ hours: 1, hourlyRate: 25 }] }));
      await controller.getProjectsFinancialsByType(
        req({ query: { projectType: 'commercial' } }),
        res,
      );
      expect(Project.find).toHaveBeenCalledWith({ projectType: 'commercial' });
      expect(res.json).toHaveBeenCalledWith([
        { projectId, totalCost: 55, materialCost: 20, laborCost: 25, equipmentCost: 10 },
        {
          projectId: '507f1f77bcf86cd799439012',
          totalCost: 55,
          materialCost: 20,
          laborCost: 25,
          equipmentCost: 10,
        },
      ]);
    });

    test('returns an empty list when no projects match', async () => {
      Project.find.mockResolvedValue([]);
      await controller.getProjectsFinancialsByType(req(), res);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith([]);
      expect(Material.find).not.toHaveBeenCalled();
    });

    test.each([
      ['materials', 135, 0, 125, 10],
      ['tools', 145, 20, 125, 0],
      ['labor', 30, 20, 0, 10],
    ])(
      'isolates a %s failure and still returns other costs',
      async (step, total, material, labor, tool) => {
        Project.find.mockResolvedValue([project()]);
        const error = new Error('lookup failed');
        if (step === 'materials') Material.find.mockRejectedValue(error);
        if (step === 'tools') Tool.find.mockRejectedValue(error);
        if (step === 'labor') Project.findById.mockRejectedValue(error);
        await controller.getProjectsFinancialsByType(req(), res);
        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.json).toHaveBeenCalledWith([
          {
            projectId,
            totalCost: total,
            materialCost: material,
            laborCost: labor,
            equipmentCost: tool,
          },
        ]);
        expect(logger.logException).toHaveBeenCalledWith(expect.stringContaining(error.message));
      },
    );

    test('returns a generic error when the project list query fails', async () => {
      Project.find.mockRejectedValue(new Error('database unavailable'));
      await controller.getProjectsFinancialsByType(req(), res);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ message: 'Internal server error' });
    });
  });

  describe('date range reports', () => {
    const rangeQuery = { startDate: '2026-01-01', endDate: '2026-12-31' };

    test('selects project creation dates inclusively and calculates each project total', async () => {
      Project.find.mockResolvedValue([project()]);
      await controller.getProjectsFinancialsByDateRange(req({ query: rangeQuery }), res);
      expect(Project.find).toHaveBeenCalledWith({
        dateCreated: { $gte: new Date(rangeQuery.startDate), $lte: new Date(rangeQuery.endDate) },
      });
      expect(res.json).toHaveBeenCalledWith([
        { projectId, totalCost: 155, materialCost: 20, laborCost: 125, equipmentCost: 10 },
      ]);
    });

    test('returns an empty list for an empty date range', async () => {
      Project.find.mockResolvedValue([]);
      await controller.getProjectsFinancialsByDateRange(req({ query: rangeQuery }), res);
      expect(res.json).toHaveBeenCalledWith([]);
    });

    test.each(['projects', 'materials', 'tools', 'labor'])(
      'fails the report on a %s error',
      async (step) => {
        Project.find.mockResolvedValue([project()]);
        const error = new Error(`${step} unavailable`);
        if (step === 'projects') Project.find.mockRejectedValue(error);
        if (step === 'materials') Material.find.mockRejectedValue(error);
        if (step === 'tools') Tool.find.mockRejectedValue(error);
        if (step === 'labor') Project.findById.mockRejectedValue(error);
        await controller.getProjectsFinancialsByDateRange(req({ query: rangeQuery }), res);
        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.json).toHaveBeenCalledWith({ message: 'Internal server error' });
      },
    );
  });

  describe('month comparisons', () => {
    beforeEach(() => {
      jest.useFakeTimers({ now: new Date(2026, 11, 15, 12) });
    });

    test('rejects an invalid id before querying purchases', async () => {
      await controller.getMonthOverMonthChanges(req({ params: { projectId: 'invalid' } }), res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(Material.find).not.toHaveBeenCalled();
    });

    test('compares complete calendar months with start-inclusive and end-exclusive boundaries', async () => {
      Material.find.mockResolvedValue([
        {
          purchaseRecord: [
            purchase({ date: new Date(2026, 10, 1), quantity: 10 }),
            purchase({ date: new Date(2026, 11, 1), quantity: 15 }),
            purchase({ date: new Date(2027, 0, 1), quantity: 999 }),
            purchase({ date: new Date(2026, 9, 31, 23, 59, 59, 999), quantity: 999 }),
            purchase({ status: 'Pending', quantity: 999 }),
            purchase({ date: 'invalid', quantity: 999 }),
          ],
        },
        {},
      ]);
      Tool.find.mockResolvedValue([
        {
          purchaseRecord: [
            purchase({ date: new Date(2026, 10, 30, 23, 59, 59, 999), quantity: 4 }),
            purchase({ date: new Date(2026, 11, 31, 23, 59, 59, 999), quantity: 3 }),
          ],
        },
      ]);
      await controller.getMonthOverMonthChanges(req(), res);
      expect(res.json).toHaveBeenCalledWith({
        materialCostChange: 50,
        laborCostChange: 0,
        equipmentCostChange: -25,
      });
      expect(Material.find).toHaveBeenCalledWith({
        project: new mongoose.Types.ObjectId(projectId),
      });
    });

    test.each([
      [[], [], 0],
      [[purchase()], [], 100],
      [[], [purchase({ date: new Date(2026, 10, 10) })], -100],
    ])('handles zero baselines and a disappearing cost', async (current, previous, expected) => {
      Material.find.mockResolvedValue([{ purchaseRecord: [...current, ...previous] }]);
      Tool.find.mockResolvedValue([]);
      await controller.getMonthOverMonthChanges(req(), res);
      expect(res.json).toHaveBeenCalledWith({
        materialCostChange: expected,
        laborCostChange: 0,
        equipmentCostChange: 0,
      });
    });

    test('rounds percentage changes to two decimal places', async () => {
      Material.find.mockResolvedValue([
        {
          purchaseRecord: [
            purchase({ quantity: 1, unitPrice: 3, date: new Date(2026, 10, 10) }),
            purchase({ quantity: 1, unitPrice: 4 }),
          ],
        },
      ]);
      await controller.getMonthOverMonthChanges(req(), res);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ materialCostChange: 33.33 }));
    });

    test('uses zero for missing quantities and unit prices in monthly purchases', async () => {
      Material.find.mockResolvedValue([
        { purchaseRecord: [purchase({ quantity: undefined }), purchase({ unitPrice: undefined })] },
      ]);
      Tool.find.mockResolvedValue([]);
      await controller.getMonthOverMonthChanges(req(), res);
      expect(res.json).toHaveBeenCalledWith({
        materialCostChange: 0,
        laborCostChange: 0,
        equipmentCostChange: 0,
      });
    });

    test('handles the previous December when the current month is January', async () => {
      jest.setSystemTime(new Date(2027, 0, 15, 12));
      Material.find.mockResolvedValue([
        {
          purchaseRecord: [
            purchase({ date: new Date(2026, 11, 31), quantity: 1 }),
            purchase({ date: new Date(2027, 0, 1), quantity: 2 }),
          ],
        },
      ]);
      await controller.getMonthOverMonthChanges(req(), res);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ materialCostChange: 100 }));
    });

    test.each(['materials', 'tools', 'labor'])('handles %s failure', async (step) => {
      const error = new Error('database unavailable');
      if (step === 'materials') Material.find.mockRejectedValue(error);
      if (step === 'tools') Tool.find.mockRejectedValue(error);
      if (step === 'labor') Project.findById.mockRejectedValue(error);
      await controller.getMonthOverMonthChanges(req(), res);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ message: 'Internal server error' });
    });
  });
});
