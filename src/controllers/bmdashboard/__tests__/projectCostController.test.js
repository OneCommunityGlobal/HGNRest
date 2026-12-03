const mongoose = require('mongoose');
const ProjectCost = require('../../../models/bmdashboard/projectCost');
const projectCostController = require('../projectCostController');

const makeResponse = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
});

// The body as the client receives it. Mongoose arrays are not plain arrays, so compare the JSON.
const sentBody = (res) => JSON.parse(JSON.stringify(res.json.mock.calls[0][0]));

// Real documents, so subdocuments have _doc and costs.id() like they do from the database
const makeProject = (costs, projectId = 7) => new ProjectCost({ projectId, costs });

const twoActualOneFuture = () => [
  { month: '2026-01', plannedCost: 100, actualCost: 110 },
  { month: '2026-02', plannedCost: 100, actualCost: 130 },
  { month: '2026-03', plannedCost: 200 },
];

const resolveSelf = function resolveSelf() {
  return Promise.resolve(this);
};

describe('projectCostController', () => {
  let controller;

  beforeEach(() => {
    jest.restoreAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(ProjectCost, 'findOne');
    jest.spyOn(ProjectCost, 'find');
    jest.spyOn(ProjectCost, 'findOneAndDelete');
    controller = projectCostController(ProjectCost);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('getProjectCosts', () => {
    it('returns planned and actual costs, keeping a missing actual cost as missing', async () => {
      ProjectCost.findOne.mockResolvedValue(
        makeProject([
          { month: '2026-01', plannedCost: 100, actualCost: 90 },
          { month: '2026-02', actualCost: null },
        ]),
      );
      const res = makeResponse();

      await controller.getProjectCosts({ params: { projectId: '7' } }, res);

      expect(ProjectCost.findOne).toHaveBeenCalledWith({
        $or: [{ projectId: '7' }, { projectId: 7 }],
      });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(sentBody(res)).toEqual({
        projectId: 7,
        costs: [
          { month: '2026-01', plannedCost: 100, actualCost: 90 },
          { month: '2026-02', plannedCost: 0, actualCost: null },
        ],
      });
    });

    it('returns 404 when the project does not exist', async () => {
      ProjectCost.findOne.mockResolvedValue(null);
      const res = makeResponse();

      await controller.getProjectCosts({ params: { projectId: '99' } }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ message: 'Project not found' });
    });

    it('returns 500 with a generic message when the lookup fails', async () => {
      ProjectCost.findOne.mockRejectedValue(new Error('db down'));
      const res = makeResponse();

      await controller.getProjectCosts({ params: { projectId: '7' } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Error fetching project costs. Please try again.',
      });
    });
  });

  describe('getProjectPredictions', () => {
    it('predicts future months from the average overspend of past months', async () => {
      // Past months ran 10% and 30% over plan, so the 200 planned next month is predicted at 240
      ProjectCost.findOne.mockResolvedValue(makeProject(twoActualOneFuture()));
      const res = makeResponse();

      await controller.getProjectPredictions({ params: { projectId: '7' } }, res);

      expect(ProjectCost.findOne).toHaveBeenCalledWith({ projectId: 7 });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(sentBody(res)).toEqual({
        projectId: 7,
        predictions: [{ month: '2026-03', plannedCost: 200, predictedCost: 240 }],
      });
    });

    it('predicts below plan when past months came in under budget', async () => {
      ProjectCost.findOne.mockResolvedValue(
        makeProject([
          { month: '2026-01', plannedCost: 100, actualCost: 80 },
          { month: '2026-02', plannedCost: 100, actualCost: 80 },
          { month: '2026-03', plannedCost: 50 },
          { month: '2026-04', plannedCost: 150 },
        ]),
      );
      const res = makeResponse();

      await controller.getProjectPredictions({ params: { projectId: '7' } }, res);

      const { predictions } = sentBody(res);
      expect(predictions.map((p) => [p.month, p.predictedCost])).toEqual([
        ['2026-03', 40],
        ['2026-04', 120],
      ]);
    });

    it('treats a missing planned cost on a future month as 0', async () => {
      ProjectCost.findOne.mockResolvedValue(
        makeProject([
          { month: '2026-01', plannedCost: 100, actualCost: 120 },
          { month: '2026-02', plannedCost: 100, actualCost: 120 },
          { month: '2026-03' },
        ]),
      );
      const res = makeResponse();

      await controller.getProjectPredictions({ params: { projectId: '7' } }, res);

      expect(sentBody(res).predictions).toEqual([{ month: '2026-03', predictedCost: 0 }]);
    });

    it('counts a past month with an actual cost of 0 as on plan', async () => {
      ProjectCost.findOne.mockResolvedValue(
        makeProject([
          { month: '2026-01', plannedCost: 100, actualCost: 0 },
          { month: '2026-02', plannedCost: 100, actualCost: 150 },
          { month: '2026-03', plannedCost: 100 },
        ]),
      );
      const res = makeResponse();

      await controller.getProjectPredictions({ params: { projectId: '7' } }, res);

      // Deviations are 0 and 0.5, so the average is 0.25
      expect(res.json.mock.calls[0][0].predictions[0].predictedCost).toBe(125);
    });

    it.each([
      [
        'every month already has an actual cost',
        [
          { month: '2026-01', plannedCost: 100, actualCost: 110 },
          { month: '2026-02', plannedCost: 100, actualCost: 120 },
        ],
      ],
      [
        'there is only one past month',
        [
          { month: '2026-01', plannedCost: 100, actualCost: 110 },
          { month: '2026-02', plannedCost: 100 },
          { month: '2026-03', plannedCost: 100 },
        ],
      ],
      ['the project has only one month', [{ month: '2026-01', plannedCost: 100 }]],
      ['the project has no months', []],
    ])('returns no predictions when %s', async (_label, costs) => {
      ProjectCost.findOne.mockResolvedValue(makeProject(costs));
      const res = makeResponse();

      await controller.getProjectPredictions({ params: { projectId: '7' } }, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(sentBody(res)).toEqual({ projectId: 7, predictions: [] });
    });

    it('returns 404 when the project does not exist', async () => {
      ProjectCost.findOne.mockResolvedValue(null);
      const res = makeResponse();

      await controller.getProjectPredictions({ params: { projectId: '99' } }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ message: 'Project not found' });
    });

    it('returns 500 with the error message when the lookup fails', async () => {
      ProjectCost.findOne.mockRejectedValue(new Error('db down'));
      const res = makeResponse();

      await controller.getProjectPredictions({ params: { projectId: '7' } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ message: 'db down' });
    });
  });

  describe('createProject', () => {
    it('saves the project with predictions and returns 201', async () => {
      const save = jest.spyOn(ProjectCost.prototype, 'save').mockImplementation(resolveSelf);
      const res = makeResponse();

      await controller.createProject({ body: { projectId: 7, costs: twoActualOneFuture() } }, res);

      expect(save).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(201);
      const saved = sentBody(res);
      expect(saved.projectId).toBe(7);
      expect(saved.costs.map((c) => [c.month, c.predictedCost])).toEqual([
        ['2026-01', null],
        ['2026-02', null],
        ['2026-03', 240],
      ]);
    });

    it('saves a project sent without costs', async () => {
      jest.spyOn(ProjectCost.prototype, 'save').mockImplementation(resolveSelf);
      const res = makeResponse();

      await controller.createProject({ body: { projectId: 8 } }, res);

      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json.mock.calls[0][0].costs).toHaveLength(0);
    });

    it('returns 400 with the error message when saving fails', async () => {
      jest
        .spyOn(ProjectCost.prototype, 'save')
        .mockRejectedValue(new Error('projectId is required'));
      const res = makeResponse();

      await controller.createProject({ body: { costs: [] } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ message: 'projectId is required' });
    });
  });

  describe('getAllProjects', () => {
    it('returns every project', async () => {
      const projects = [makeProject([], 1), makeProject([], 2)];
      ProjectCost.find.mockResolvedValue(projects);
      const res = makeResponse();

      await controller.getAllProjects({}, res);

      expect(ProjectCost.find).toHaveBeenCalledWith();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(projects);
    });

    it('returns 500 with the error message when the lookup fails', async () => {
      ProjectCost.find.mockRejectedValue(new Error('db down'));
      const res = makeResponse();

      await controller.getAllProjects({}, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ message: 'db down' });
    });
  });

  describe('getProjectByProjectId', () => {
    it('looks up by _id when given a MongoDB id', async () => {
      const id = new mongoose.Types.ObjectId().toString();
      const project = makeProject([]);
      ProjectCost.findOne.mockResolvedValue(project);
      const res = makeResponse();

      await controller.getProjectByProjectId({ params: { projectId: id } }, res);

      expect(ProjectCost.findOne).toHaveBeenCalledWith({ _id: id });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(project);
    });

    it('looks up by the numeric projectId otherwise', async () => {
      ProjectCost.findOne.mockResolvedValue(makeProject([]));
      const res = makeResponse();

      await controller.getProjectByProjectId({ params: { projectId: '42' } }, res);

      expect(ProjectCost.findOne).toHaveBeenCalledWith({ projectId: 42 });
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('returns 400 without querying when the id is neither format', async () => {
      const res = makeResponse();

      await controller.getProjectByProjectId({ params: { projectId: 'abc' } }, res);

      expect(ProjectCost.findOne).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Invalid project ID format',
        providedId: 'abc',
      });
    });

    it('returns 404 with the searched id when nothing matches', async () => {
      ProjectCost.findOne.mockResolvedValue(null);
      const res = makeResponse();

      await controller.getProjectByProjectId({ params: { projectId: '42' } }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ message: 'Project not found', searchedId: '42' });
    });

    it('returns 500 with the error message when the lookup fails', async () => {
      ProjectCost.findOne.mockRejectedValue(new Error('db down'));
      const res = makeResponse();

      await controller.getProjectByProjectId({ params: { projectId: '42' } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Error fetching project. Please try again.',
        error: 'db down',
      });
    });
  });

  describe('getProjectCost', () => {
    it('returns the whole project, matching the id as a string or a number', async () => {
      const project = makeProject(twoActualOneFuture());
      ProjectCost.findOne.mockResolvedValue(project);
      const res = makeResponse();

      await controller.getProjectCost({ params: { projectId: '7' } }, res);

      expect(ProjectCost.findOne).toHaveBeenCalledWith({
        $or: [{ projectId: '7' }, { projectId: 7 }],
      });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(project);
    });

    it('returns 404 when the project does not exist', async () => {
      ProjectCost.findOne.mockResolvedValue(null);
      const res = makeResponse();

      await controller.getProjectCost({ params: { projectId: '99' } }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ message: 'Project not found' });
    });

    it('returns 500 with the error message when the lookup fails', async () => {
      ProjectCost.findOne.mockRejectedValue(new Error('db down'));
      const res = makeResponse();

      await controller.getProjectCost({ params: { projectId: '7' } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Error fetching project. Please try again.',
        error: 'db down',
      });
    });
  });

  describe('addCostEntry', () => {
    it('adds the month to the project and saves it', async () => {
      const project = makeProject(twoActualOneFuture());
      const save = jest.spyOn(project, 'save').mockImplementation(resolveSelf);
      ProjectCost.findOne.mockResolvedValue(project);
      const res = makeResponse();

      await controller.addCostEntry(
        { params: { projectId: '7' }, body: { month: '2026-04', plannedCost: 50 } },
        res,
      );

      expect(ProjectCost.findOne).toHaveBeenCalledWith({ projectId: 7 });
      expect(save).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(Array.from(project.costs, (c) => c.month)).toEqual([
        '2026-01',
        '2026-02',
        '2026-03',
        '2026-04',
      ]);
      expect(project.costs[3].plannedCost).toBe(50);
    });

    it('returns 404 when the project does not exist', async () => {
      ProjectCost.findOne.mockResolvedValue(null);
      const res = makeResponse();

      await controller.addCostEntry(
        { params: { projectId: '99' }, body: { month: '2026-04' } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ message: 'Project not found' });
    });

    it('returns 400 with the error message when saving fails', async () => {
      const project = makeProject(twoActualOneFuture());
      jest.spyOn(project, 'save').mockRejectedValue(new Error('month is required'));
      ProjectCost.findOne.mockResolvedValue(project);
      const res = makeResponse();

      await controller.addCostEntry({ params: { projectId: '7' }, body: {} }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ message: 'month is required' });
    });
  });

  describe('updateCostEntry', () => {
    it('updates the month in place and saves it', async () => {
      const project = makeProject(twoActualOneFuture());
      const costId = project.costs[2]._id.toString();
      const save = jest.spyOn(project, 'save').mockImplementation(resolveSelf);
      ProjectCost.findOne.mockResolvedValue(project);
      const res = makeResponse();

      await controller.updateCostEntry(
        {
          params: { projectId: '7', costId },
          body: { month: '2026-03', plannedCost: 250, actualCost: 260 },
        },
        res,
      );

      expect(save).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
      const updated = project.costs.id(costId);
      expect(updated.plannedCost).toBe(250);
      expect(updated.actualCost).toBe(260);
    });

    it('returns 404 when the project does not exist', async () => {
      ProjectCost.findOne.mockResolvedValue(null);
      const res = makeResponse();

      await controller.updateCostEntry({ params: { projectId: '99', costId: 'x' }, body: {} }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ message: 'Project not found' });
    });

    it('returns 404 when the month does not exist on the project', async () => {
      const project = makeProject(twoActualOneFuture());
      const save = jest.spyOn(project, 'save');
      ProjectCost.findOne.mockResolvedValue(project);
      const res = makeResponse();

      await controller.updateCostEntry(
        {
          params: { projectId: '7', costId: new mongoose.Types.ObjectId().toString() },
          body: { month: '2026-09' },
        },
        res,
      );

      expect(save).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ message: 'Cost entry not found' });
    });

    it('returns 400 with the error message when saving fails', async () => {
      const project = makeProject(twoActualOneFuture());
      jest.spyOn(project, 'save').mockRejectedValue(new Error('validation failed'));
      ProjectCost.findOne.mockResolvedValue(project);
      const res = makeResponse();

      await controller.updateCostEntry(
        {
          params: { projectId: '7', costId: project.costs[0]._id.toString() },
          body: { month: '2026-01', plannedCost: 100, actualCost: 100 },
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ message: 'validation failed' });
    });
  });

  describe('deleteProject', () => {
    it('deletes the project by its numeric id', async () => {
      ProjectCost.findOneAndDelete.mockResolvedValue(makeProject([]));
      const res = makeResponse();

      await controller.deleteProject({ params: { projectId: '7' } }, res);

      expect(ProjectCost.findOneAndDelete).toHaveBeenCalledWith({ projectId: 7 });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ message: 'Project deleted successfully' });
    });

    it('returns 404 when the project does not exist', async () => {
      ProjectCost.findOneAndDelete.mockResolvedValue(null);
      const res = makeResponse();

      await controller.deleteProject({ params: { projectId: '99' } }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ message: 'Project not found' });
    });

    it('returns 500 with the error message when the delete fails', async () => {
      ProjectCost.findOneAndDelete.mockRejectedValue(new Error('db down'));
      const res = makeResponse();

      await controller.deleteProject({ params: { projectId: '7' } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ message: 'db down' });
    });
  });
});
