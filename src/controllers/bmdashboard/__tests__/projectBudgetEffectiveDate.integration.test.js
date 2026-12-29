jest.mock('../../../startup/logger', () => ({ logException: jest.fn() }));

const express = require('express');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');
// Registers the model that setBy points to
require('../../../models/userProfile');
const BuildingProject = require('../../../models/bmdashboard/buildingProject');
const ProjectBudget = require('../../../models/bmdashboard/projectBudget');
const ProjectCostTracking = require('../../../models/bmdashboard/projectCostTracking');
const expenditureRouter = require('../../../routes/bmdashboard/bmExpenditureRouter');
const actualVsPlannedRouter = require('../../../routes/bmdashboard/bmActualVsPlannedCostRouter');
const projectBudgetRouter = require('../../../routes/bmdashboard/projectBudgetRouter');
const projectCostTrackingRouter = require('../../../routes/bmdashboard/projectCostTrackingRouter');

// Budgets are saved and read through the real routes on a disposable MongoDB
describe('budget effective dates in the cost endpoints', () => {
  const projectId = new mongoose.Types.ObjectId();
  const requestor = { requestorId: String(new mongoose.Types.ObjectId()), role: 'Administrator' };
  let mongo;
  let app;

  const saveBudget = async (labor, effectiveDate) => {
    const res = await request(app)
      .put(`/api/bm/project/${projectId}/budget`)
      .send({ categories: { labor, materials: 0, equipment: 0 }, effectiveDate });
    expect(res.status).toBe(200);
  };

  // Planned amount returned by the pie, Actual vs Planned and cost tracking endpoints
  const plannedAmounts = async (query = '') => {
    const [pie, expenses, costs] = await Promise.all(
      [
        `/api/bm/expenditure/${projectId}/pie`,
        `/api/bm/project/${projectId}/expenses`,
        `/api/bm/projects/${projectId}/costs`,
      ].map((path) => request(app).get(path + query)),
    );
    expect([pie.status, expenses.status, costs.status]).toEqual([200, 200, 200]);
    return [
      pie.body.planned.reduce((sum, item) => sum + item.amount, 0),
      expenses.body.totalPlannedCost,
      costs.body.plannedBudget,
    ];
  };

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create({ instance: { ip: '127.0.0.1' } });
    await mongoose.connect(mongo.getUri('budget_dates_disposable'), {
      useNewUrlParser: true,
      useUnifiedTopology: true,
      useFindAndModify: false,
      autoIndex: false,
    });
    await BuildingProject.collection.insertOne({ _id: projectId, name: 'Building 1' });

    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.body.requestor = requestor;
      next();
    });
    app.use('/api/bm', expenditureRouter, actualVsPlannedRouter, projectBudgetRouter);
    app.use('/api', projectCostTrackingRouter(ProjectCostTracking));
  });

  beforeEach(() => ProjectBudget.deleteMany({}));

  afterAll(async () => {
    await mongoose.disconnect();
    if (mongo) await mongo.stop();
  });

  it('gives each period the budget that was in effect, in any save order', async () => {
    await saveBudget(100000, '2026-11-01');
    await saveBudget(120000, '2026-12-15');
    await saveBudget(110000, '2026-12-01');

    expect(await plannedAmounts('?toDate=2026-10-31')).toEqual([0, 0, null]);
    expect(await plannedAmounts('?toDate=2026-11-30')).toEqual([100000, 100000, 100000]);
    expect(await plannedAmounts('?toDate=2026-12-05')).toEqual([110000, 110000, 110000]);
    expect(await plannedAmounts('?toDate=2026-12-20')).toEqual([120000, 120000, 120000]);
  });

  it('keeps the current budget until a later one starts', async () => {
    await saveBudget(100000, '2020-01-01');
    await saveBudget(200000, '2999-01-01');

    expect(await plannedAmounts()).toEqual([100000, 100000, 100000]);
  });

  it('replaces a budget that is saved again for the same date', async () => {
    await saveBudget(100000, '2020-01-01');
    await saveBudget(90000, '2020-01-01');

    expect(await plannedAmounts()).toEqual([90000, 90000, 90000]);
  });

  it('still returns the last save and its history to the Set Budget page', async () => {
    await saveBudget(100000, '2026-11-01');
    await saveBudget(120000, '2999-01-01');

    const res = await request(app).get(`/api/bm/project/${projectId}/budget`);

    expect(res.body.budget.categories.labor).toBe(120000);
    expect(res.body.budget.history.map((entry) => entry.categories.labor)).toEqual([100000]);
  });
});
