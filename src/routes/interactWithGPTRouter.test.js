/* eslint-disable import/order */
jest.mock('../services/interactWithGPTService', () => ({
  generateDraft: jest.fn(async ({ firstName }) => `Draft for ${firstName || 'the user'}`),
}));

jest.mock('../models/userProfile', () => ({ findById: jest.fn() }));

jest.mock('../startup/logger', () => ({ logException: jest.fn() }));

const express = require('express');
const request = require('supertest');
const UserProfile = require('../models/userProfile');
const logger = require('../startup/logger');
const { generateDraft } = require('../services/interactWithGPTService');
const { createInteractWithGPTRouter } = require('./interactWithGPTRouter');
const { createInteractWithGPTLimiter } = require('../middleware/interactWithGPTRateLimit');
const { MAX_PROMPT_LENGTH } = require('../controllers/interactWithGPTController');

const mockProfileLookup = (result) => {
  const lean = jest.fn();
  if (result instanceof Error) lean.mockRejectedValue(result);
  else lean.mockResolvedValue(result);
  UserProfile.findById.mockReturnValue({ select: jest.fn().mockReturnValue({ lean }) });
};

// Simulates the global JWT middleware, which sets req.body.requestor.
const buildApp = ({ requestorId = 'user-1', limiter } = {}) => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (requestorId) req.body.requestor = { requestorId };
    next();
  });
  app.use('/api', createInteractWithGPTRouter(limiter || createInteractWithGPTLimiter()));
  return app;
};

describe('POST /api/interactWithGPT', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockProfileLookup({ firstName: ' Sam ' });
  });

  it('returns a draft using the authenticated user firstName from the database', async () => {
    const response = await request(buildApp())
      .post('/api/interactWithGPT')
      .send({ prompt: 'Write a greeting' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ text: 'Draft for Sam' });
    expect(UserProfile.findById).toHaveBeenCalledWith('user-1');
  });

  it('ignores client-supplied userid and firstName', async () => {
    const response = await request(buildApp())
      .post('/api/interactWithGPT')
      .send({ prompt: 'Write a greeting', userid: 'spoofed-id', firstName: 'Mallory' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ text: 'Draft for Sam' });
    expect(UserProfile.findById).toHaveBeenCalledWith('user-1');
    expect(generateDraft).toHaveBeenCalledWith({ prompt: 'Write a greeting', firstName: 'Sam' });
  });

  it('falls back to a generic name when the profile lookup fails', async () => {
    mockProfileLookup(new Error('db down'));

    const response = await request(buildApp())
      .post('/api/interactWithGPT')
      .send({ prompt: 'Write a greeting' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ text: 'Draft for the user' });
    expect(logger.logException).toHaveBeenCalled();
  });

  it('falls back to a generic name when the profile has no firstName', async () => {
    mockProfileLookup(null);

    const response = await request(buildApp())
      .post('/api/interactWithGPT')
      .send({ prompt: 'Write a greeting' });

    expect(response.body).toEqual({ text: 'Draft for the user' });
  });

  it('returns 401 when there is no authenticated requestor', async () => {
    const response = await request(buildApp({ requestorId: null }))
      .post('/api/interactWithGPT')
      .send({ prompt: 'Write a greeting', userid: 'user-1' });

    expect(response.status).toBe(401);
    expect(generateDraft).not.toHaveBeenCalled();
  });

  it('returns 400 when prompt is missing', async () => {
    const response = await request(buildApp()).post('/api/interactWithGPT').send({});

    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/prompt is required/);
  });

  it('accepts a prompt of exactly the maximum length', async () => {
    const response = await request(buildApp())
      .post('/api/interactWithGPT')
      .send({ prompt: 'a'.repeat(MAX_PROMPT_LENGTH) });

    expect(response.status).toBe(200);
  });

  it('returns 400 when prompt exceeds the maximum length', async () => {
    const response = await request(buildApp())
      .post('/api/interactWithGPT')
      .send({ prompt: 'a'.repeat(MAX_PROMPT_LENGTH + 1) });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: 'prompt must not exceed 20000 characters.' });
    expect(generateDraft).not.toHaveBeenCalled();
  });

  it('returns 429 once the per-user rate limit is exceeded', async () => {
    const app = buildApp({ limiter: createInteractWithGPTLimiter({ max: 2 }) });
    const send = () => request(app).post('/api/interactWithGPT').send({ prompt: 'Hi' });

    expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(200);
    const limited = await send();

    expect(limited.status).toBe(429);
    expect(limited.body.error).toMatch(/Too many draft requests/);
    expect(limited.headers['retry-after']).toBeDefined();
    expect(generateDraft).toHaveBeenCalledTimes(2);
  });

  it('rate limits each user independently', async () => {
    const limiter = createInteractWithGPTLimiter({ max: 1 });
    const send = (app) => request(app).post('/api/interactWithGPT').send({ prompt: 'Hi' });

    expect((await send(buildApp({ requestorId: 'user-a', limiter }))).status).toBe(200);
    expect((await send(buildApp({ requestorId: 'user-b', limiter }))).status).toBe(200);
    expect((await send(buildApp({ requestorId: 'user-a', limiter }))).status).toBe(429);
  });

  it('returns the provider status and error message when generation fails', async () => {
    const error = new Error('LLM service is unavailable.');
    error.statusCode = 502;
    generateDraft.mockRejectedValueOnce(error);

    const response = await request(buildApp())
      .post('/api/interactWithGPT')
      .send({ prompt: 'Write a greeting' });

    expect(response.status).toBe(502);
    expect(response.body).toEqual({ error: 'LLM service is unavailable.' });
  });

  it('returns 500 with a default message for errors without a status', async () => {
    generateDraft.mockRejectedValueOnce(new Error(''));

    const response = await request(buildApp())
      .post('/api/interactWithGPT')
      .send({ prompt: 'Write a greeting' });

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: 'Draft generation failed.' });
  });
});
