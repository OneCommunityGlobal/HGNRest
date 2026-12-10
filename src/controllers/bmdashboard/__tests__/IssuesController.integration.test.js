const express = require('express');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');
const BuildingIssue = require('../../../models/bmdashboard/buildingIssue');
const BuildingProject = require('../../../models/bmdashboard/buildingProject');
const issuesRouter = require('../../../routes/bmdashboard/IssuesRouter');

const app = express();
app.use('/api/issues', issuesRouter);

const projectId = new mongoose.Types.ObjectId();
const legacyProjectId = new mongoose.Types.ObjectId();
const emptyProjectId = new mongoose.Types.ObjectId();
const createdBy = new mongoose.Types.ObjectId();
const dateRange = { startDate: '2026-11-22', endDate: '2026-11-26' };
const makeIssue = (issueType, status, date, project = projectId) => ({
  projectId: project,
  createdBy,
  issueType,
  status,
  issueDate: new Date(date),
});

const breakdown = (filters) => request(app).get('/api/issues/breakdown').query(filters).expect(200);

describe('GET /api/issues/breakdown', () => {
  let mongo;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create({ instance: { ip: '127.0.0.1' } });
    await mongoose.connect(mongo.getUri(), {
      useNewUrlParser: true,
      useUnifiedTopology: true,
      autoIndex: false,
    });
    await BuildingProject.insertMany([
      { _id: projectId, name: 'Breakdown fixture' },
      { _id: legacyProjectId, name: 'Historical fixture' },
      { _id: emptyProjectId, name: 'Empty fixture' },
    ]);
    await BuildingIssue.insertMany([
      makeIssue('Safety', 'open', '2026-11-22T00:00:00.000Z'),
      makeIssue('METs quality / functionality', 'closed', '2026-11-23'),
      makeIssue('Labor', 'open', '2026-11-24'),
      makeIssue('Labor', 'closed', '2026-11-24'),
      makeIssue('Weather', 'open', '2026-11-25'),
      makeIssue('Other', 'closed', '2026-11-26T23:59:59.999Z'),
      makeIssue('Safety', 'open', '2026-11-21T23:59:59.999Z'),
      makeIssue('Safety', 'open', '2026-11-27T00:00:00.000Z'),
      makeIssue('Safety', 'open', '2026-11-24', legacyProjectId),
      makeIssue('Mechanical', 'closed', '2026-11-24', legacyProjectId),
      makeIssue('Technical1', 'open', '2026-11-24', legacyProjectId),
    ]);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    if (mongo) await mongo.stop();
  });

  it('counts all five types across both statuses within the selected project and inclusive dates', async () => {
    const { body } = await breakdown({ projects: projectId.toString(), ...dateRange });
    expect(body).toEqual([
      {
        projectId: projectId.toString(),
        projectName: 'Breakdown fixture',
        Safety: 1,
        'METs quality / functionality': 1,
        Labor: 2,
        Weather: 1,
        Other: 1,
      },
    ]);
  });

  it.each([
    ['Safety', { Safety: 1 }],
    ['METs quality / functionality', { 'METs quality / functionality': 1 }],
    ['Labor', { Labor: 2 }],
    ['Weather', { Weather: 1 }],
    ['Other', { Other: 1 }],
    ['Safety, Labor, invalid', { Safety: 1, Labor: 2 }],
  ])('filters by %s', async (issueTypes, counts) => {
    const { body } = await breakdown({ projects: projectId.toString(), ...dateRange, issueTypes });
    expect(body).toEqual([
      { projectId: projectId.toString(), projectName: 'Breakdown fixture', ...counts },
    ]);
  });

  it('preserves historical records in Other in both the full and filtered breakdown', async () => {
    const filters = { projects: legacyProjectId.toString(), ...dateRange };
    const project = { projectId: legacyProjectId.toString(), projectName: 'Historical fixture' };
    const all = await breakdown(filters);
    expect(all.body).toEqual([
      { ...project, Safety: 1, 'METs quality / functionality': 0, Labor: 0, Weather: 0, Other: 2 },
    ]);

    const filtered = await breakdown({ ...filters, issueTypes: 'Other,Safety' });
    expect(filtered.body).toEqual([{ ...project, Safety: 1, Other: 2 }]);
  });

  it('returns zero counts for a selected project without matching issues', async () => {
    const { body } = await breakdown({ projects: emptyProjectId.toString(), ...dateRange });
    expect(body).toEqual([
      {
        projectId: emptyProjectId.toString(),
        projectName: 'Empty fixture',
        Safety: 0,
        'METs quality / functionality': 0,
        Labor: 0,
        Weather: 0,
        Other: 0,
      },
    ]);
  });

  it.each([{ startDate: '2026-11-28' }, { projects: projectId.toString(), issueTypes: 'invalid' }])(
    'returns an empty result for %j',
    async (filters) => {
      const { body } = await breakdown(filters);
      expect(body).toEqual([]);
    },
  );
});
