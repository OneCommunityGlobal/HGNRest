jest.mock('../../models/injury', () => ({
  aggregate: jest.fn(),
}));

const express = require('express');
const request = require('supertest');
const InjurySeverity = require('../../models/injury');
const router = require('../injuryAnalytics');

const app = express();
app.use('/api', router);

describe('injury analytics', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('includes form injuries in the distribution aggregation', async () => {
    InjurySeverity.aggregate.mockResolvedValue([
      { _id: 'Minor', count: 3 },
      { _id: 'Critical', count: 1 },
    ]);

    const response = await request(app).get('/api/injuries/distribution').query({
      startDate: '2026-12-01',
      endDate: '2026-12-31',
    });

    expect(response.status).toBe(200);
    expect(response.body.total).toBe(4);
    expect(response.body.distribution).toEqual([
      { category: 'Minor', count: 3, percent: '75.0' },
      { category: 'Critical', count: 1, percent: '25.0' },
    ]);

    const pipeline = InjurySeverity.aggregate.mock.calls[0][0];
    const union = pipeline[1].$unionWith;

    expect(union.coll).toBe('injurySeverity');
    expect(union.pipeline[0].$match).toEqual({
      description: { $type: 'string', $ne: '' },
      workerCategory: { $type: 'string', $ne: '' },
    });
    expect(union.pipeline[1].$match).toEqual(pipeline[0].$match);
  });

  it('includes projects from form-submitted injuries', async () => {
    InjurySeverity.aggregate.mockResolvedValue([
      { _id: '65419e61105441587e2dec99', name: 'Building 1' },
    ]);

    const response = await request(app).get('/api/injuries/projects');

    expect(response.status).toBe(200);
    expect(response.body).toEqual([
      {
        value: '65419e61105441587e2dec99',
        label: 'Building 1',
      },
    ]);

    const pipeline = InjurySeverity.aggregate.mock.calls[0][0];

    expect(pipeline[0].$unionWith.coll).toBe('injurySeverity');
    expect(pipeline[1].$group._id).toBe('$projectId');
  });
});
