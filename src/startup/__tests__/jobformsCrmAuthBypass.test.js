/**
 * Regression: CRM /jobforms/applications must require JWT even when the path
 * casing differs. Express matches routes case-insensitively, so auth exclusions
 * that only compared lowercase exact strings used to skip JWT for mixed-case
 * spellings and let clients forge body.requestor.
 */
const express = require('express');
const request = require('supertest');
const setupMiddleware = require('../middleware');

describe('jobforms CRM auth bypass guards', () => {
  let app;
  let listHandler;

  beforeEach(() => {
    listHandler = jest.fn((req, res) =>
      res.status(200).json({
        reachedList: true,
        user: req.user || null,
        bodyRequestor: req.body?.requestor || null,
      }),
    );

    app = express();
    setupMiddleware(app);
    // Mirror production case-insensitive routing to the CRM list handler.
    app.get('/api/jobforms/applications', listHandler);
  });

  it('returns 401 for unauthenticated lowercase CRM list path', async () => {
    const res = await request(app).get('/api/jobforms/applications');

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Unauthorized request: No header' });
    expect(listHandler).not.toHaveBeenCalled();
  });

  it('returns 401 for unauthenticated mixed-case CRM list path', async () => {
    const res = await request(app)
      .get('/api/jobforms/Applications')
      .send({ requestor: { role: 'Owner', requestorId: 'forged' } });

    expect(res.status).toBe(401);
    expect(listHandler).not.toHaveBeenCalled();
  });

  it('returns 401 for unauthenticated uppercase CRM list path', async () => {
    const res = await request(app)
      .get('/api/jobforms/APPLICATIONS')
      .send({ requestor: { role: 'Administrator', requestorId: 'forged' } });

    expect(res.status).toBe(401);
    expect(listHandler).not.toHaveBeenCalled();
  });

  it('still allows public GET of a normal form schema without a token', async () => {
    const formHandler = jest.fn((req, res) => res.status(200).json({ formId: req.params.formId }));
    app.get('/api/jobforms/:formId', formHandler);

    const res = await request(app).get('/api/jobforms/507f1f77bcf86cd799439011');

    expect(res.status).toBe(200);
    expect(formHandler).toHaveBeenCalled();
  });
});
