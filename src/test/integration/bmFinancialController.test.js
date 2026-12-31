jest.mock('../../startup/logger', () => ({ logInfo: jest.fn(), logException: jest.fn() }));

const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const Project = require('../../models/bmdashboard/buildingProject');
const Material = require('../../models/bmdashboard/buildingMaterial');
const Tool = require('../../models/bmdashboard/buildingTool');
const createRouter = require('../../routes/bmdashboard/bmFinancialRouter');

// Exercise production routes, controller and models only against disposable data.
// Global authentication middleware is not mounted; these tests do not establish authorization.
const app = express();
app.use(express.json());
app.use('/api/financials', createRouter(Project, Material, Tool));
let mongo;
let residential;
let commercial;

const purchase = (overrides = {}) => ({
  date: new Date('2026-02-10T12:00:00Z'),
  quantity: 3,
  unitPrice: 10,
  priority: 'Medium',
  status: 'Approved',
  ...overrides,
});
const endpoint = (suffix, id = residential._id) => `/api/financials/project/${id}/${suffix}`;
const get = (suffix, id) => request(app).get(endpoint(suffix, id));

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri('financial_controller_tests'), {
    useNewUrlParser: true,
    useUnifiedTopology: true,
    useFindAndModify: false,
  });
});

beforeEach(async () => {
  await Promise.all([Project.deleteMany({}), Material.deleteMany({}), Tool.deleteMany({})]);
  residential = await Project.create({
    name: 'Fixture residence',
    projectType: 'residential',
    dateCreated: new Date('2026-01-01T00:00:00Z'),
    members: [{ hours: 2, hourlyRate: 25 }, { hours: 1.5, hourlyRate: 25 }, {}],
  });
  commercial = await Project.create({
    name: 'Fixture workplace',
    projectType: 'commercial',
    dateCreated: new Date('2026-01-31T23:59:59.999Z'),
    members: [{ hours: 4, hourlyRate: 25 }],
  });
  await Material.create([
    {
      project: residential._id,
      purchaseRecord: [
        purchase(),
        purchase({ status: 'Pending', quantity: 99 }),
        purchase({ status: 'Rejected', quantity: 99 }),
      ],
    },
    { project: residential._id, purchaseRecord: [purchase({ quantity: 2, unitPrice: 7.5 })] },
    { project: commercial._id, purchaseRecord: [purchase({ quantity: 5, unitPrice: 8 })] },
  ]);
  await Tool.create({
    project: residential._id,
    purchaseRecord: [
      purchase({ quantity: 1, unitPrice: 12 }),
      purchase({ quantity: 2, unitPrice: 4 }),
      purchase({ status: 'Pending' }),
    ],
  });
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

describe('building financial routes and MongoDB queries', () => {
  test('sums stored approved purchases and fractional member hours for one project', async () => {
    const response = await get('total-cost');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ totalCost: 152.5 });
  });

  test('returns the persisted material, tool and labor breakdown', async () => {
    const response = await get('costs');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ materialsCost: 45, toolsCost: 20, laborCost: 87.5 });
  });

  test('does not include another project or unassigned purchases', async () => {
    await Material.create({ purchaseRecord: [purchase({ quantity: 999 })] });
    await Tool.create({ project: commercial._id, purchaseRecord: [purchase({ quantity: 999 })] });
    expect((await get('total-cost')).body).toEqual({ totalCost: 152.5 });
  });

  test('returns zero for a real project with no members or purchases', async () => {
    const empty = await Project.create({ name: 'Empty fixture' });
    expect((await get('costs', empty._id)).body).toEqual({
      materialsCost: 0,
      toolsCost: 0,
      laborCost: 0,
    });
  });

  test('uses model defaults for missing unit prices and member hours', async () => {
    const empty = await Project.create({ name: 'Defaults fixture', members: [{}] });
    await Material.create({
      project: empty._id,
      purchaseRecord: [{ quantity: 5, priority: 'Low', status: 'Approved' }],
    });
    await Tool.create({
      project: empty._id,
      purchaseRecord: [{ quantity: 2, priority: 'High', status: 'Approved' }],
    });
    expect((await get('total-cost', empty._id)).body).toEqual({ totalCost: 0 });
  });

  test.each(['total-cost', 'costs'])('rejects a malformed id at %s', async (suffix) => {
    const response = await get(suffix, 'invalid');
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ message: 'Invalid project ID' });
  });

  test.each(['total-cost', 'costs'])(
    'returns 404 for a nonexistent project at %s',
    async (suffix) => {
      const response = await get(suffix, new mongoose.Types.ObjectId());
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ message: 'Project not found' });
    },
  );

  test('filters project types using actual MongoDB and returns independent costs', async () => {
    const response = await request(app)
      .get('/api/financials/projects')
      .query({ projectType: 'commercial' });
    expect(response.status).toBe(200);
    expect(response.body).toEqual([
      {
        projectId: String(commercial._id),
        totalCost: 140,
        materialCost: 40,
        laborCost: 100,
        equipmentCost: 0,
      },
    ]);
  });

  test('keeps totals distinct for multiple projects of the same type', async () => {
    await Project.updateOne({ _id: commercial._id }, { projectType: 'residential' });
    const response = await request(app)
      .get('/api/financials/projects')
      .query({ projectType: 'residential' });
    const byId = Object.fromEntries(response.body.map((row) => [row.projectId, row.totalCost]));
    expect(byId).toEqual({ [residential._id]: 152.5, [commercial._id]: 140 });
  });

  test('returns an empty report for an unmatched project type', async () => {
    const response = await request(app)
      .get('/api/financials/projects')
      .query({ projectType: 'private' });
    expect(response.status).toBe(200);
    expect(response.body).toEqual([]);
  });

  test('includes projects exactly at both creation-date boundaries', async () => {
    await Project.create({ name: 'Before', dateCreated: new Date('2025-12-31T23:59:59.999Z') });
    await Project.create({ name: 'After', dateCreated: new Date('2026-02-01T00:00:00Z') });
    const response = await request(app).get('/api/financials/projects').query({
      startDate: '2026-01-01T00:00:00Z',
      endDate: '2026-01-31T23:59:59.999Z',
    });
    expect(response.status).toBe(200);
    expect(response.body.map((row) => row.projectId).sort()).toEqual(
      [String(residential._id), String(commercial._id)].sort(),
    );
    expect(response.body.reduce((sum, row) => sum + row.totalCost, 0)).toBe(292.5);
  });

  test('returns an empty report when no project was created in the requested range', async () => {
    const response = await request(app)
      .get('/api/financials/projects')
      .query({ startDate: '2025-01-01', endDate: '2025-01-31' });
    expect(response.status).toBe(200);
    expect(response.body).toEqual([]);
  });

  test('gives a complete date range precedence over projectType', async () => {
    const response = await request(app).get('/api/financials/projects').query({
      startDate: '2026-01-01T00:00:00Z',
      endDate: '2026-01-01T00:00:00Z',
      projectType: 'commercial',
    });
    expect(response.status).toBe(200);
    expect(response.body.map((row) => row.projectId)).toEqual([String(residential._id)]);
  });

  test.each([{}, { startDate: '2026-01-01' }, { endDate: '2026-01-31' }])(
    'rejects incomplete report query %j',
    async (query) => {
      const response = await request(app).get('/api/financials/projects').query(query);
      expect(response.status).toBe(400);
      expect(response.body.message).toContain('Invalid query parameters');
    },
  );

  test('reports a date casting error without changing stored documents', async () => {
    const response = await request(app)
      .get('/api/financials/projects')
      .query({ startDate: 'invalid', endDate: '2026-01-31' });
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ message: 'Internal server error' });
    expect(await Project.countDocuments({})).toBe(2);
  });

  test('compares actual monthly purchases including the last millisecond of the previous month', async () => {
    const now = new Date();
    const currentStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const previousStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const nextStart = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    await Material.deleteMany({});
    await Tool.deleteMany({});
    await Material.create({
      project: residential._id,
      purchaseRecord: [
        purchase({ date: previousStart, quantity: 2 }),
        purchase({ date: new Date(currentStart.getTime() - 1), quantity: 3 }),
        purchase({ date: currentStart, quantity: 10 }),
        purchase({ date: nextStart, quantity: 999 }),
        purchase({ date: new Date(previousStart.getTime() - 1), quantity: 999 }),
        purchase({ date: currentStart, quantity: 999, status: 'Pending' }),
      ],
    });
    await Tool.create({
      project: residential._id,
      purchaseRecord: [
        purchase({ date: previousStart, quantity: 4 }),
        purchase({ date: currentStart, quantity: 1 }),
      ],
    });
    const response = await get('mom-changes');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      materialCostChange: 100,
      laborCostChange: 0,
      equipmentCostChange: -75,
    });
  });

  test('returns zero purchase changes with no purchases in either month', async () => {
    await Material.deleteMany({});
    await Tool.deleteMany({});
    const response = await get('mom-changes');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      materialCostChange: 0,
      laborCostChange: 0,
      equipmentCostChange: 0,
    });
  });

  test('rejects an invalid monthly comparison id', async () => {
    const response = await get('mom-changes', 'invalid');
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ message: 'Invalid project ID' });
  });

  test('financial reads leave project and purchase records byte-for-byte equivalent', async () => {
    const snapshot = async () =>
      JSON.stringify(
        await Promise.all([
          Project.find({}).sort('_id').lean(),
          Material.find({}).sort('_id').lean(),
          Tool.find({}).sort('_id').lean(),
        ]),
      );
    const before = await snapshot();
    await get('total-cost');
    await get('costs');
    await get('mom-changes');
    await request(app).get('/api/financials/projects').query({ projectType: 'residential' });
    expect(await snapshot()).toBe(before);
  });
});
