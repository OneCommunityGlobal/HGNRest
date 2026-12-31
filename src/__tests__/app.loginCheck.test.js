// Loads the real app.js, so these tests check where each router is mounted.
// jest.mock is not hoisted in this repo, so every mock stays above every require.
jest.mock('@sentry/node', () => ({
  Handlers: {
    requestHandler: () => (req, res, next) => next(),
    errorHandler: () => (err, req, res, next) => next(err),
  },
  init: jest.fn(),
  requestDataIntegration: jest.fn(() => ({ name: 'requestDataIntegration' })),
  setTag: jest.fn(),
  captureMessage: jest.fn(),
  captureException: jest.fn(),
}));
jest.mock('@sentry/integrations', () => ({
  extraErrorDataIntegration: jest.fn(() => ({ name: 'extraErrorDataIntegration' })),
}));
jest.mock('geoip-lite', () => ({ lookup: jest.fn(() => null) }));
// models/faqs queries the database as soon as it loads
jest.mock('../models/faqs', () => ({}));
// A random signing key for this run only
jest.mock('../config', () => ({
  ...jest.requireActual('../config'),
  JWT_SECRET: require('crypto').randomBytes(32).toString('hex'),
}));
jest.mock('../models/helpFeedback', () => {
  const HelpFeedback = jest.fn((doc) => ({ ...doc, save: jest.fn().mockResolvedValue() }));
  HelpFeedback.findOne = jest.fn();
  HelpFeedback.deleteMany = jest.fn();
  return HelpFeedback;
});
jest.mock('../models/helpRequest', () => {
  const HelpRequest = jest.fn((doc) => ({ ...doc, save: jest.fn().mockResolvedValue() }));
  HelpRequest.findOne = jest.fn();
  HelpRequest.find = jest.fn();
  HelpRequest.findByIdAndUpdate = jest.fn();
  return HelpRequest;
});
jest.mock('../helpers/helpRequestEligibility', () => ({ getHelpRequestEligibility: jest.fn() }));

const jwt = require('jsonwebtoken');
const request = require('supertest');
const { JWT_SECRET } = require('../config');
const { app } = require('../app');
const HelpFeedback = require('../models/helpFeedback');
const HelpRequest = require('../models/helpRequest');
const UserProfile = require('../models/userProfile');
const { getHelpRequestEligibility } = require('../helpers/helpRequestEligibility');

const ownId = '64a000000000000000000001';
const otherId = '64a000000000000000000002';
const signIn = (role) =>
  jwt.sign(
    {
      userid: ownId,
      role,
      expiryTimestamp: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    },
    JWT_SECRET,
  );
const token = signIn('Volunteer');
const ownerToken = signIn('Owner');

// One server on 127.0.0.1 for the whole file, so no request can reach another program's port
let server;
beforeAll((done) => {
  server = app.listen(0, '127.0.0.1', done);
});
afterAll((done) => {
  server.close(done);
});
beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  console.log.mockRestore();
});

const call = (method, path, { auth, body } = {}) => {
  const req = request(server)[method](path);
  if (auth) req.set('Authorization', auth);
  return body === undefined ? req : req.send(body);
};
const dataCalls = () => [
  HelpFeedback,
  HelpFeedback.findOne,
  HelpFeedback.deleteMany,
  HelpRequest,
  HelpRequest.find,
  HelpRequest.findOne,
  HelpRequest.findByIdAndUpdate,
  getHelpRequestEligibility,
];

describe('test, feedback and help request routes need a login', () => {
  it.each([
    ['post', '/api/test/set-team-code'],
    ['post', '/api/feedback/submit'],
    ['post', '/api/feedback/close-permanently'],
    ['post', '/api/feedback/delete-close-permanently'],
    ['post', '/api/helprequest/create'],
    ['get', `/api/helprequest/check-modal/${otherId}`],
    ['head', `/api/helprequest/check-modal/${otherId}`],
    ['put', '/api/helprequest/update-date'],
    ['get', '/api/helprequest/all'],
    ['head', '/api/helprequest/all'],
    ['get', '/api/helprequest/eligibility'],
  ])('%s %s gets 401 without a login', async (method, path) => {
    const res = await call(method, path);
    expect(res.status).toBe(401);
    dataCalls().forEach((fn) => expect(fn).not.toHaveBeenCalled());
  });

  it('refuses a made-up token', async () => {
    const res = await call('post', '/api/feedback/submit', {
      auth: 'not-a-real-token',
      body: { receivedHelp: 'yes' },
    });
    expect(res.status).toBe(401);
    expect(HelpFeedback).not.toHaveBeenCalled();
  });
});

describe('routes only Owners can use', () => {
  const teamCodeBody = { userId: otherId, teamCode: 'T-123' };
  const dateBody = { helpRequestId: otherId, requestedAt: '2026-01-15' };
  let setTeamCode;

  beforeEach(() => {
    setTeamCode = jest.spyOn(UserProfile, 'findByIdAndUpdate').mockResolvedValue(teamCodeBody);
    HelpRequest.findByIdAndUpdate.mockResolvedValue({ _id: otherId });
    HelpRequest.find.mockResolvedValue([{ _id: otherId }]);
  });
  afterEach(() => setTeamCode.mockRestore());

  describe.each(['Volunteer', 'Administrator'])('as %s', (role) => {
    it.each([
      ['post', '/api/test/set-team-code', teamCodeBody],
      ['put', '/api/helprequest/update-date', dateBody],
      ['get', '/api/helprequest/all', undefined],
    ])('%s %s gets 403', async (method, path, body) => {
      const res = await call(method, path, { auth: signIn(role), body });
      expect(res.status).toBe(403);
      [setTeamCode, ...dataCalls()].forEach((fn) => expect(fn).not.toHaveBeenCalled());
    });
  });

  it('lets an Owner set a team code', async () => {
    const res = await call('post', '/api/test/set-team-code', {
      auth: ownerToken,
      body: teamCodeBody,
    });
    expect(res.status).toBe(200);
    expect(setTeamCode).toHaveBeenCalledWith(otherId, { teamCode: 'T-123' }, { new: true });
  });

  it('lets an Owner change the date of a help request', async () => {
    const res = await call('put', '/api/helprequest/update-date', {
      auth: ownerToken,
      body: dateBody,
    });
    expect(res.status).toBe(200);
    expect(HelpRequest.findByIdAndUpdate).toHaveBeenCalledWith(
      otherId,
      { requestedAt: new Date('2026-01-15') },
      { new: true },
    );
  });

  it('lets an Owner list all help requests', async () => {
    const res = await call('get', '/api/helprequest/all', { auth: ownerToken });
    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ _id: otherId }]);
  });
});

describe('with a login', () => {
  it('saves feedback for the signed-in user, not the ids in the body', async () => {
    const body = { userId: otherId, receivedHelp: 'yes', requestor: { requestorId: otherId } };
    const res = await call('post', '/api/feedback/submit', { auth: token, body });
    expect(res.status).toBe(201);
    expect(HelpFeedback).toHaveBeenCalledWith(expect.objectContaining({ userId: ownId }));
    expect(res.body.feedback.userId).toBe(ownId);
  });

  it('closes the modal for the signed-in user', async () => {
    const res = await call('post', '/api/feedback/close-permanently', {
      auth: token,
      body: { userId: otherId },
    });
    expect(res.status).toBe(200);
    expect(HelpFeedback).toHaveBeenCalledWith(
      expect.objectContaining({ userId: ownId, closedPermanently: true }),
    );
  });

  it('deletes only the close records of the signed-in user', async () => {
    HelpFeedback.deleteMany.mockResolvedValue({ deletedCount: 1 });
    const res = await call('post', '/api/feedback/delete-close-permanently', {
      auth: token,
      body: { userId: otherId },
    });
    expect(res.status).toBe(200);
    expect(HelpFeedback.deleteMany).toHaveBeenCalledWith({
      userId: ownId,
      closedPermanently: true,
    });
  });

  it('checks the modal for the signed-in user, not the id in the URL', async () => {
    HelpFeedback.findOne.mockResolvedValue(null);
    HelpRequest.findOne.mockReturnValue({ sort: jest.fn().mockResolvedValue(null) });
    const res = await call('get', `/api/helprequest/check-modal/${otherId}`, { auth: token });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ shouldShow: false });
    expect(HelpFeedback.findOne).toHaveBeenCalledWith({ userId: ownId, closedPermanently: true });
    expect(HelpRequest.findOne).toHaveBeenCalledWith(expect.objectContaining({ userId: ownId }));
  });

  it('still creates a help request for the signed-in user', async () => {
    getHelpRequestEligibility.mockResolvedValue({ eligible: true, questionnaireCompleted: true });
    const res = await call('post', '/api/helprequest/create', {
      auth: token,
      body: { userId: otherId, topic: 'HTML' },
    });
    expect(res.status).toBe(201);
    expect(getHelpRequestEligibility).toHaveBeenCalledWith(ownId);
  });
});
