const express = require('express');
const request = require('supertest');

jest.mock('../../utilities/permissions', () => ({ hasPermission: jest.fn() }));
jest.mock('../../controllers/instagramController', () => ({
  createPost: jest.fn(),
  schedulePost: jest.fn(),
  getScheduledPosts: jest.fn(),
  deleteScheduledPost: jest.fn(),
  retryScheduledPost: jest.fn(),
  getHistory: jest.fn((_req, res) => res.json([])),
}));

const { hasPermission } = require('../../utilities/permissions');
const router = require('../instagram');

function appFor(user) {
  const app = express();
  app.use((req, res, next) => {
    req.user = user;
    next();
  });
  app.use('/api/instagram', router);
  return app;
}

const user = { requestorId: 'user-1' };

it.each([
  ['post', '/post'],
  ['post', '/schedule'],
  ['patch', '/schedule/123'],
  ['get', '/schedule'],
  ['delete', '/schedule/123'],
  ['post', '/schedule/123/retry'],
  ['get', '/history'],
])('requires sendEmails for %s %s', async (method, path) => {
  hasPermission.mockResolvedValueOnce(false);
  await request(appFor(user))[method](`/api/instagram${path}`).expect(403);
  expect(hasPermission).toHaveBeenCalledWith(user, 'sendEmails');
});

it('rejects unauthenticated requests', async () => {
  await request(appFor(null)).get('/api/instagram/history').expect(401);
});

it('lets an authorized user read history', async () => {
  hasPermission.mockResolvedValueOnce(true);
  await request(appFor(user)).get('/api/instagram/history').expect(200, []);
});
