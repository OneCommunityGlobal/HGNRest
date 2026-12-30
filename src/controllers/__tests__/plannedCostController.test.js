const plannedCostController = require('../plannedCostController');

const PROJECT_ID = '507f1f77bcf86cd799439011';

const makeRes = () => ({
  status: jest.fn().mockReturnThis(),
  send: jest.fn().mockReturnThis(),
});

describe('plannedCostController', () => {
  let PlannedCost;
  let Project;
  let controller;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    PlannedCost = {
      collection: { name: 'plannedCosts' },
      find: jest.fn(),
      findOneAndUpdate: jest.fn(),
      findOneAndDelete: jest.fn(),
    };
    Project = { findById: jest.fn() };
    controller = plannedCostController(PlannedCost, Project);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('getPlannedCostBreakdown', () => {
    it('sums planned costs by category and returns the project total', async () => {
      const costs = [
        { category: 'Plumbing', plannedCost: 120 },
        { category: 'Plumbing', plannedCost: 80 },
        { category: 'Electrical', plannedCost: 50 },
      ];
      Project.findById.mockResolvedValue({ projectName: 'Community Center' });
      PlannedCost.find.mockResolvedValueOnce(costs).mockResolvedValueOnce(costs);
      const res = makeRes();

      await controller.getPlannedCostBreakdown({ params: { projectId: PROJECT_ID } }, res);

      expect(PlannedCost.find).toHaveBeenNthCalledWith(1, { projectId: PROJECT_ID });
      expect(PlannedCost.find).toHaveBeenNthCalledWith(2, {});
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        projectName: 'Community Center',
        total: 250,
        breakdown: { Plumbing: 200, Electrical: 50 },
      });
    });

    it('rejects an invalid project ID without querying the database', async () => {
      const res = makeRes();

      await controller.getPlannedCostBreakdown({ params: { projectId: 'invalid' } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith({ error: 'Invalid project ID' });
      expect(Project.findById).not.toHaveBeenCalled();
    });

    it('returns 404 when the project does not exist', async () => {
      Project.findById.mockResolvedValue(null);
      const res = makeRes();

      await controller.getPlannedCostBreakdown({ params: { projectId: PROJECT_ID } }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.send).toHaveBeenCalledWith({ error: 'Project not found' });
      expect(PlannedCost.find).not.toHaveBeenCalled();
    });

    it('returns 500 when a database query fails', async () => {
      Project.findById.mockRejectedValue(new Error('database unavailable'));
      const res = makeRes();

      await controller.getPlannedCostBreakdown({ params: { projectId: PROJECT_ID } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith({ error: 'Internal server error' });
    });
  });

  describe('getAllPlannedCostsForProject', () => {
    it('returns planned costs grouped by category', async () => {
      const costs = [
        { category: 'Structural', plannedCost: 300 },
        { category: 'Mechanical', plannedCost: 100 },
        { category: 'Structural', plannedCost: 200 },
      ];
      Project.findById.mockResolvedValue({ projectName: 'Community Center' });
      PlannedCost.find.mockResolvedValueOnce(costs);
      const res = makeRes();

      await controller.getAllPlannedCostsForProject({ params: { projectId: PROJECT_ID } }, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        projectName: 'Community Center',
        plannedCosts: costs,
        groupedCosts: { Structural: 500, Mechanical: 100 },
      });
    });

    it('returns 400 for an invalid project ID', async () => {
      const res = makeRes();

      await controller.getAllPlannedCostsForProject({ params: { projectId: 'invalid' } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith({ error: 'Invalid project ID' });
      expect(Project.findById).not.toHaveBeenCalled();
    });
  });

  describe('createOrUpdatePlannedCost', () => {
    it.each([
      [
        'invalid project ID',
        'invalid',
        { category: 'Plumbing', plannedCost: 100 },
        'Invalid project ID',
      ],
      [
        'missing required fields',
        PROJECT_ID,
        { category: 'Plumbing' },
        'Category and plannedCost are required',
      ],
      [
        'unsupported category',
        PROJECT_ID,
        { category: 'Other', plannedCost: 100 },
        'Invalid category',
      ],
    ])('rejects %s', async (_description, projectId, body, error) => {
      const res = makeRes();

      await controller.createOrUpdatePlannedCost({ params: { projectId }, body }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith({ error });
      expect(Project.findById).not.toHaveBeenCalled();
      expect(PlannedCost.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('returns 404 when the project does not exist', async () => {
      Project.findById.mockResolvedValue(null);
      const res = makeRes();

      await controller.createOrUpdatePlannedCost(
        {
          params: { projectId: PROJECT_ID },
          body: { category: 'Plumbing', plannedCost: 100 },
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.send).toHaveBeenCalledWith({ error: 'Project not found' });
      expect(PlannedCost.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('upserts the planned cost for a valid category', async () => {
      const result = { category: 'Plumbing', plannedCost: 100 };
      Project.findById.mockResolvedValue({ _id: PROJECT_ID });
      PlannedCost.findOneAndUpdate.mockResolvedValue(result);
      const res = makeRes();

      await controller.createOrUpdatePlannedCost(
        {
          params: { projectId: PROJECT_ID },
          body: { category: 'Plumbing', plannedCost: 100 },
        },
        res,
      );

      expect(PlannedCost.findOneAndUpdate).toHaveBeenCalledWith(
        { projectId: PROJECT_ID, category: 'Plumbing' },
        { plannedCost: 100 },
        { upsert: true, new: true },
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith({
        message: 'Planned cost updated successfully',
        data: result,
      });
    });
  });

  describe('deletePlannedCost', () => {
    it('rejects invalid project IDs and categories', async () => {
      const invalidIdRes = makeRes();
      await controller.deletePlannedCost(
        { params: { projectId: 'invalid', category: 'Plumbing' } },
        invalidIdRes,
      );
      expect(invalidIdRes.status).toHaveBeenCalledWith(400);
      expect(invalidIdRes.send).toHaveBeenCalledWith({ error: 'Invalid project ID' });

      const invalidCategoryRes = makeRes();
      await controller.deletePlannedCost(
        { params: { projectId: PROJECT_ID, category: 'Other' } },
        invalidCategoryRes,
      );
      expect(invalidCategoryRes.status).toHaveBeenCalledWith(400);
      expect(invalidCategoryRes.send).toHaveBeenCalledWith({ error: 'Invalid category' });
      expect(PlannedCost.findOneAndDelete).not.toHaveBeenCalled();
    });

    it('returns 404 when no planned cost matches', async () => {
      PlannedCost.findOneAndDelete.mockResolvedValue(null);
      const res = makeRes();

      await controller.deletePlannedCost(
        { params: { projectId: PROJECT_ID, category: 'Plumbing' } },
        res,
      );

      expect(PlannedCost.findOneAndDelete).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        category: 'Plumbing',
      });
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.send).toHaveBeenCalledWith({ error: 'Planned cost not found' });
    });

    it('deletes and returns a matching planned cost', async () => {
      const result = { category: 'Plumbing', plannedCost: 100 };
      PlannedCost.findOneAndDelete.mockResolvedValue(result);
      const res = makeRes();

      await controller.deletePlannedCost(
        { params: { projectId: PROJECT_ID, category: 'Plumbing' } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith({
        message: 'Planned cost deleted successfully',
        data: result,
      });
    });
  });
});
