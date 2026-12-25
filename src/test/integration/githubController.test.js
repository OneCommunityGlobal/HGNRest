// Real router, controller, permission queries, services, and MongoDB. Only the
// GitHub HTTP boundary is intercepted; no real invitations or removals occur.
jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../startup/logger', () => ({ logInfo: jest.fn(), logException: jest.fn() }));

const originalToken = process.env.GITHUB_TOKEN;
const originalOrg = process.env.GITHUB_ORG_NAME;
process.env.GITHUB_TOKEN = 'test-only-token';
process.env.GITHUB_ORG_NAME = 'test-org';

const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const nock = require('nock');
const axios = require('axios');
const ApplicationAccess = require('../../models/applicationAccess');
const Role = require('../../models/role');
const UserProfile = require('../../models/userProfile');
const router = require('../../routes/automation/githubRouter');

if (originalToken === undefined) delete process.env.GITHUB_TOKEN;
else process.env.GITHUB_TOKEN = originalToken;
if (originalOrg === undefined) delete process.env.GITHUB_ORG_NAME;
else process.env.GITHUB_ORG_NAME = originalOrg;

const app = express();
app.use(express.json());
// Production authentication populates requestor before this router. Tests supply
// a fixture requestor directly; token authentication itself is outside scope.
app.use('/github', router);
const requestorId = new mongoose.Types.ObjectId();
const targetId = 'target-user';
const memberPath = '/orgs/test-org/memberships/stored-login';
const originalProxy = axios.defaults.proxy;
const input = (extra = {}) => ({
  requestor: { requestorId: requestorId.toString(), role: 'Test Admin' },
  targetUser: { targetUserId: targetId },
  username: 'stored-login',
  ...extra,
});
const api = () =>
  nock('https://api.github.com', { reqheaders: { authorization: 'Bearer test-only-token' } });
const invite = (extra = {}) => request(app).post('/github/invite').send(input(extra));
const remove = (extra = {}) => request(app).delete('/github/remove').send(input(extra));
const details = (extra = {}) => request(app).post('/github/user-details').send(input(extra));
const teams = (extra = {}) => request(app).post('/github/teams').send(input(extra));
let mongo;

function acceptInvitation(teamIds = []) {
  return api()
    .get('/users/stored-login')
    .reply(200, { id: 123 })
    .get(memberPath)
    .reply(404, { message: 'Not Found' })
    .post('/orgs/test-org/invitations', {
      invitee_id: 123,
      role: 'direct_member',
      team_ids: teamIds,
    })
    .reply(201, { id: 456 });
}
async function seedAccess(status = 'invited') {
  return ApplicationAccess.create({
    userId: targetId,
    apps: [
      {
        app: 'github',
        status,
        credentials: 'stored-login',
        invitedOn: new Date('2026-01-01T00:00:00Z'),
      },
      { app: 'sentry', status: 'invited', credentials: 'other@example.test' },
    ],
  });
}
async function savedGithub() {
  const saved = await ApplicationAccess.findOne({ userId: targetId }).lean();
  return saved?.apps.find((entry) => entry.app === 'github');
}

beforeAll(async () => {
  axios.defaults.proxy = false;
  nock.disableNetConnect();
  nock.enableNetConnect(/^(127\.0\.0\.1|localhost)(:\d+)?$/);
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri('github_controller_tests'), {
    useNewUrlParser: true,
    useUnifiedTopology: true,
  });
});
beforeEach(async () => {
  await Promise.all([
    ApplicationAccess.deleteMany({}),
    Role.deleteMany({}),
    UserProfile.collection.deleteMany({}),
  ]);
  await Role.collection.insertOne({
    roleName: 'Test Admin',
    permissions: ['manageHGNAccessSetup'],
  });
  await UserProfile.collection.insertOne({
    _id: requestorId,
    role: 'Test Admin',
    permissions: { frontPermissions: [], removedDefaultPermissions: [] },
  });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  const pending = nock.pendingMocks();
  nock.cleanAll();
  jest.restoreAllMocks();
  expect(pending).toEqual([]);
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
  axios.defaults.proxy = originalProxy;
  nock.enableNetConnect();
});

describe('GitHub controller routes and persistent application access', () => {
  test('invites with submitted teams through the real service and persists credentials', async () => {
    acceptInvitation([7, 8]);
    const res = await invite({ teamIds: [7, 8] });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ message: 'Invitation sent to stored-login with ID: 123' });
    expect(await savedGithub()).toMatchObject({
      app: 'github',
      status: 'invited',
      credentials: 'stored-login',
      revokedOn: null,
      failedReason: null,
    });
    expect((await savedGithub()).invitedOn).toBeInstanceOf(Date);
    expect(await ApplicationAccess.countDocuments()).toBe(1);
  });
  test('reinvites into an existing record without duplicating GitHub or changing another app', async () => {
    const record = await seedAccess('revoked');
    await ApplicationAccess.updateOne(
      { _id: record._id, 'apps.app': 'github' },
      { $set: { 'apps.$.revokedOn': new Date(), 'apps.$.failedReason': 'old error' } },
    );
    acceptInvitation();
    expect((await invite()).status).toBe(201);
    const saved = await ApplicationAccess.findById(record._id).lean();
    expect(saved.apps).toHaveLength(2);
    expect(saved.apps.find((entry) => entry.app === 'sentry')).toEqual(record.toObject().apps[1]);
    expect(await savedGithub()).toMatchObject({
      status: 'invited',
      revokedOn: null,
      failedReason: null,
    });
  });
  test.each(['active', 'pending'])(
    'does not persist a duplicate invitation for a GitHub %s member',
    async (state) => {
      api()
        .get('/users/stored-login')
        .reply(200, { id: 123 })
        .get(memberPath)
        .reply(200, { state, role: 'member' });
      const res = await invite();
      expect(res.status).toBe(409);
      expect(res.body.message).toContain(
        state === 'active' ? 'active member' : 'pending invitation',
      );
      expect(await ApplicationAccess.countDocuments()).toBe(0);
    },
  );
  test('compensates with a GitHub removal when the real model rejects persistence', async () => {
    acceptInvitation();
    api().delete(memberPath).reply(204);
    // A one-shot model failure leaves routing, service logic, and compensation real.
    jest
      .spyOn(ApplicationAccess.prototype, 'save')
      .mockRejectedValueOnce(new Error('injected write failure'));
    const res = await invite();
    expect(res.status).toBe(500);
    expect(res.body.message).toBe(
      'Database update failed after successful GitHub invitation: injected write failure',
    );
    expect(await ApplicationAccess.countDocuments()).toBe(0);
  });
  test('retains the DB failure if external compensation also fails', async () => {
    acceptInvitation();
    api().delete(memberPath).reply(403, { message: 'Forbidden' });
    jest
      .spyOn(ApplicationAccess.prototype, 'save')
      .mockRejectedValueOnce(new Error('injected write failure'));
    const res = await invite();
    expect(res.status).toBe(500);
    expect(res.body.message).toContain('injected write failure');
    expect(console.error).toHaveBeenCalledWith(
      'Failed to rollback GitHub invitation:',
      expect.any(String),
    );
    expect(await ApplicationAccess.countDocuments()).toBe(0);
  });
  test('removes the stored GitHub username, persists revocation, and preserves other applications', async () => {
    const record = await seedAccess();
    api().delete(memberPath).reply(204);
    const res = await remove({ username: 'untrusted-other-login' });
    expect(res.status).toBe(200);
    expect(res.body.message).toBe(
      'stored-login has been successfully removed from the organization.',
    );
    expect(await savedGithub()).toMatchObject({
      status: 'revoked',
      credentials: 'stored-login',
      revokedOn: expect.any(Date),
    });
    const saved = await ApplicationAccess.findById(record._id).lean();
    expect(saved.apps.find((entry) => entry.app === 'sentry')).toEqual(record.toObject().apps[1]);
  });
  test('leaves access invited when GitHub rejects a removal', async () => {
    await seedAccess();
    api().delete(memberPath).reply(403, { message: 'Forbidden' });
    expect((await remove()).status).toBe(403);
    expect(await savedGithub()).toMatchObject({ status: 'invited', revokedOn: null });
  });
  test('does not contact GitHub without stored credentials', async () => {
    const res = await remove();
    expect(res.status).toBe(500);
    expect(res.body.message).toContain('GitHub access not found');
    expect(await ApplicationAccess.countDocuments()).toBe(0);
  });
  test('reports persistence failure after external removal and leaves the stored state unchanged', async () => {
    await seedAccess();
    api().delete(memberPath).reply(204);
    jest
      .spyOn(ApplicationAccess.prototype, 'save')
      .mockRejectedValueOnce(new Error('injected revoke failure'));
    const res = await remove();
    expect(res.status).toBe(500);
    expect(res.body.message).toBe('Database update failed: injected revoke failure');
    expect(await savedGithub()).toMatchObject({ status: 'invited', revokedOn: null });
  });
  test('returns mapped user details using DB credentials and real service response parsing', async () => {
    await seedAccess();
    api()
      .get('/users/stored-login')
      .reply(200, { id: 123 })
      .get('/user/123')
      .reply(200, { name: 'Test User', email: 'private@example.test' })
      .get(memberPath)
      .reply(200, { state: 'active', role: 'member' })
      .get('/orgs/test-org/members/stored-login/teams')
      .reply(200, [{ name: 'HGN' }, { name: 'Docs' }]);
    const res = await details({ username: 'untrusted-other-login' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      message: 'GitHub user details retrieved successfully',
      data: {
        'GitHub Username': 'stored-login',
        'Display Name': 'Test User',
        'Organization Role': 'member',
        'Member Status': 'active',
        Teams: 'HGN, Docs',
      },
    });
  });
  test.each(['revoked', 'failed'])(
    'blocks GitHub detail requests for persisted %s access',
    async (status) => {
      await seedAccess(status);
      const res = await details();
      expect(res.status).toBe(403);
      expect(res.body.message).toContain(`Cannot view details for ${status}`);
    },
  );
  test('returns 404 when the target has no access entry', async () => {
    expect((await details()).status).toBe(404);
  });
  test('returns only allowed organization teams through the real service', async () => {
    api()
      .get('/orgs/test-org/teams')
      .reply(200, [
        {
          id: 7,
          name: 'HGN',
          slug: 'highest-good-network-team',
          description: 'Development',
          privacy: 'closed',
        },
        { id: 8, name: 'Other', slug: 'other-team' },
      ]);
    const res = await teams();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      message: 'Teams retrieved successfully',
      data: [
        {
          id: 7,
          name: 'HGN',
          slug: 'highest-good-network-team',
          description: 'Development',
          privacy: 'closed',
          isDefault: true,
        },
      ],
    });
  });
});

describe('GitHub controller permissions through real database-backed checks', () => {
  test.each(['invite', 'remove', 'user-details', 'teams'])(
    'denies %s without the required role permission',
    async (endpoint) => {
      await Role.updateOne({ roleName: 'Test Admin' }, { $set: { permissions: [] } });
      const req =
        endpoint === 'remove'
          ? request(app).delete(`/github/${endpoint}`)
          : request(app).post(`/github/${endpoint}`);
      const res = await req.send(input());
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ message: 'Unauthorized request' });
      expect(await ApplicationAccess.countDocuments()).toBe(0);
    },
  );
  test('respects removal of the role default permission for the caller', async () => {
    await UserProfile.collection.updateOne(
      { _id: requestorId },
      { $set: { 'permissions.removedDefaultPermissions': ['manageHGNAccessSetup'] } },
    );
    expect((await teams()).status).toBe(403);
  });
  test('allows an individually granted permission when the role has none', async () => {
    await Role.updateOne({ roleName: 'Test Admin' }, { $set: { permissions: [] } });
    await UserProfile.collection.updateOne(
      { _id: requestorId },
      { $set: { 'permissions.frontPermissions': ['manageHGNAccessSetup'] } },
    );
    api().get('/orgs/test-org/teams').reply(200, []);
    expect((await teams()).body).toEqual({ message: 'Teams retrieved successfully', data: [] });
  });
  test('resolves a string requestor ID against the real user model', async () => {
    api().get('/orgs/test-org/teams').reply(200, []);
    expect((await teams({ requestor: requestorId.toString() })).status).toBe(200);
  });
});
