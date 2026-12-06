const request = require('supertest');
const express = require('express');

jest.mock('jsonwebtoken', () => ({
  ...jest.requireActual('jsonwebtoken'),
  verify: jest.fn(),
}));

const jwt = require('jsonwebtoken');

jest.mock('../../../models/userProfile', () => ({
  findById: jest.fn(),
}));

jest.mock('../../../startup/logger', () => ({
  logException: jest.fn(),
}));

jest.mock('../../../controllers/bmdashboard/bmProjectController', () =>
  jest.fn(() => ({
    fetchAllProjects: (req, res) => res.status(200).json({ success: true }),
    fetchSingleProject: (req, res) => res.status(200).json({ success: true }),
    fetchProjectsNames: (req, res) => res.status(200).json({ success: true }),
    fetchProjectMembers: (req, res) => res.status(200).json({ success: true }),
    fetchProjectHourlyRates: (req, res) => res.status(200).json({ user: req.user }),
    updateMemberHourlyRate: (req, res) => res.status(200).json({ user: req.user }),
    updateTaskLaborBudget: (req, res) => res.status(200).json({ user: req.user }),
  })),
);

const UserProfile = require('../../../models/userProfile');
const { logException } = require('../../../startup/logger');
const createProjectRouter = require('../bmProjectRouter');

describe('BM Project Router - Pay Rate Authorization', () => {
  let app;

  const projectId = '507f1f77bcf86cd799439011';
  const memberId = '507f1f77bcf86cd799439012';
  const userId = '507f191e810c19729de860ea';

  const hourlyRatesUrl = `/project/${projectId}/hourly-rates`;
  const memberRateUrl = `/project/${projectId}/users/${memberId}/hourly-rate`;
  const laborBudgetUrl = `/project/${projectId}/tasks/labor-budget`;

  beforeEach(() => {
    jest.clearAllMocks();

    app = express();
    app.use(express.json());
    app.use(createProjectRouter({}));

    jwt.verify.mockReturnValue({
      userid: userId,
      expiryTimestamp: new Date(Date.now() + 60000).toISOString(),
    });

    UserProfile.findById.mockReturnValue({
      select: jest.fn().mockResolvedValue({
        role: 'Administrator',
        isActive: true,
      }),
    });
  });

  it('rejects requests without an authentication token', async () => {
    const response = await request(app).get(hourlyRatesUrl);

    expect(response.status).toBe(401);
    expect(response.body).toEqual({
      message: 'Authentication required.',
    });
    expect(jwt.verify).not.toHaveBeenCalled();
  });

  it('rejects an expired token', async () => {
    jwt.verify.mockReturnValue({
      userid: userId,
      expiryTimestamp: new Date(Date.now() - 60000).toISOString(),
    });

    const response = await request(app)
      .get(hourlyRatesUrl)
      .set('Authorization', 'Bearer expired-token');

    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Invalid or expired token.');
  });

  it('rejects a token without a user ID', async () => {
    jwt.verify.mockReturnValue({
      expiryTimestamp: new Date(Date.now() + 60000).toISOString(),
    });

    const response = await request(app)
      .get(hourlyRatesUrl)
      .set('Authorization', 'Bearer missing-user');

    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Invalid or expired token.');
  });

  it('rejects an invalid expiry timestamp', async () => {
    jwt.verify.mockReturnValue({
      userid: userId,
      expiryTimestamp: 'invalid-date',
    });

    const response = await request(app)
      .get(hourlyRatesUrl)
      .set('Authorization', 'Bearer invalid-expiry');

    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Invalid or expired token.');
  });

  it('rejects a user that does not exist', async () => {
    UserProfile.findById.mockReturnValue({
      select: jest.fn().mockResolvedValue(null),
    });

    const response = await request(app)
      .get(hourlyRatesUrl)
      .set('Authorization', 'Bearer valid-token');

    expect(response.status).toBe(403);
    expect(response.body.message).toBe('Account is inactive or unavailable.');
  });

  it('rejects an inactive user', async () => {
    UserProfile.findById.mockReturnValue({
      select: jest.fn().mockResolvedValue({
        role: 'Administrator',
        isActive: false,
      }),
    });

    const response = await request(app)
      .get(hourlyRatesUrl)
      .set('Authorization', 'Bearer valid-token');

    expect(response.status).toBe(403);
    expect(response.body.message).toBe('Account is inactive or unavailable.');
  });

  it('rejects users without sufficient permissions', async () => {
    UserProfile.findById.mockReturnValue({
      select: jest.fn().mockResolvedValue({
        role: 'Volunteer',
        isActive: true,
      }),
    });

    const response = await request(app)
      .get(hourlyRatesUrl)
      .set('Authorization', 'Bearer valid-token');

    expect(response.status).toBe(403);
    expect(response.body.message).toBe('Insufficient permissions.');
  });

  it('allows an Administrator to fetch hourly rates', async () => {
    const response = await request(app)
      .get(hourlyRatesUrl)
      .set('Authorization', 'Bearer valid-token');

    expect(response.status).toBe(200);
    expect(response.body.user).toEqual({
      userid: userId,
      role: 'Administrator',
    });
  });

  it('allows an Owner to fetch hourly rates', async () => {
    UserProfile.findById.mockReturnValue({
      select: jest.fn().mockResolvedValue({
        role: 'Owner',
        isActive: true,
      }),
    });

    const response = await request(app)
      .get(hourlyRatesUrl)
      .set('Authorization', 'Bearer valid-token');

    expect(response.status).toBe(200);
    expect(response.body.user.role).toBe('Owner');
  });

  it('allows an Administrator to update a member hourly rate', async () => {
    const response = await request(app)
      .put(memberRateUrl)
      .set('Authorization', 'Bearer valid-token')
      .send({ hourlyRate: 25 });

    expect(response.status).toBe(200);
    expect(response.body.user.role).toBe('Administrator');
  });

  it('allows an Administrator to update a task labor budget', async () => {
    const response = await request(app)
      .put(laborBudgetUrl)
      .set('Authorization', 'Bearer valid-token')
      .send({ task: 'Electrical Work', budget: 500 });

    expect(response.status).toBe(200);
    expect(response.body.user.role).toBe('Administrator');
  });

  it('rejects a token when JWT verification throws', async () => {
    jwt.verify.mockImplementation(() => {
      throw new Error('Invalid signature');
    });

    const response = await request(app)
      .get(hourlyRatesUrl)
      .set('Authorization', 'Bearer invalid-token');

    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Invalid authentication token.');
    expect(logException).toHaveBeenCalledWith(expect.any(Error), 'authorizePayRateUpdate');
  });

  it('handles database errors during authorization', async () => {
    UserProfile.findById.mockReturnValue({
      select: jest.fn().mockRejectedValue(new Error('Database error')),
    });

    const response = await request(app)
      .get(hourlyRatesUrl)
      .set('Authorization', 'Bearer valid-token');

    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Invalid authentication token.');
    expect(logException).toHaveBeenCalled();
  });
});
