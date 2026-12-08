// Real router, controller, permission queries, services and disposable MongoDB.
// Nock intercepts the external Sentry HTTP boundary; no live invitations/removals.
jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../startup/logger', () => ({ logInfo: jest.fn(), logException: jest.fn() }));

const originalToken = process.env.SENTRY_API_TOKEN;
const originalOrg = process.env.SENTRY_ORG_SLUG;
process.env.SENTRY_API_TOKEN = 'test-only-token';
process.env.SENTRY_ORG_SLUG = 'test-org';

const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const nock = require('nock');
const axios = require('axios');
const ApplicationAccess = require('../../models/applicationAccess');
const Role = require('../../models/role');
const UserProfile = require('../../models/userProfile');
const router = require('../../routes/automation/sentryRouter');

if (originalToken === undefined) delete process.env.SENTRY_API_TOKEN;
else process.env.SENTRY_API_TOKEN = originalToken;
if (originalOrg === undefined) delete process.env.SENTRY_ORG_SLUG;
else process.env.SENTRY_ORG_SLUG = originalOrg;

const app = express();
app.use(express.json());
// Global token authentication is outside scope; fixtures supply requestor.
app.use('/sentry', router);
const requestorId = new mongoose.Types.ObjectId();
const targetId = 'target-user';
const email = 'stored+tests@example.test';
const org = '/api/0/organizations/test-org';
const members = `${org}/members/`;
const member = { id: '42', email, name: 'Test User', pending: true, orgRole: 'member' };
const teamList = [
  { slug: 'backend', name: 'Backend' },
  { slug: 'frontend', name: 'Frontend' },
];
const originalProxy = axios.defaults.proxy;
const input = (extra = {}) => ({
  requestor: { requestorId: requestorId.toString(), role: 'Test Admin' },
  targetUser: { targetUserId: targetId, email },
  ...extra,
});
const api = () =>
  nock('https://sentry.io', {
    reqheaders: { authorization: 'Bearer test-only-token', 'content-type': 'application/json' },
  });
const search = (scope, records) => scope.get(members).query({ query: email }).reply(200, records);
const invite = (extra = {}) => request(app).post('/sentry/invite').send(input(extra));
const remove = (extra = {}) => request(app).delete('/sentry/remove').send(input(extra));
const details = (extra = {}) => request(app).post('/sentry/user-details').send(input(extra));
let mongo;

function acceptInvitation(teams = teamList) {
  const scope = search(api(), [])
    .get(`${org}/teams/`)
    .reply(200, teams)
    .post(members, {
      email,
      orgRole: 'member',
      teamRoles: teams.map((team) => ({ teamSlug: team.slug, role: 'contributor' })),
      sendInvite: true,
    })
    .reply(201, member);
  return search(scope, [member]);
}
function prepareRemoval(teams = teamList) {
  return search(search(api(), [member]), [member])
    .get(`${org}/teams/`)
    .reply(200, teams);
}
function acceptRemoval(teams = teamList) {
  let scope = prepareRemoval(teams);
  teams.forEach((team) => {
    scope = scope.delete(`${members}42/teams/${team.slug}/`).reply(204);
  });
  scope = scope.delete(`${members}42/`).reply(204);
  return search(scope, []);
}
async function seedAccess(status = 'invited') {
  return ApplicationAccess.create({
    userId: targetId,
    apps: [
      { app: 'sentry', status, credentials: email, invitedOn: new Date('2026-01-01T00:00:00Z') },
      { app: 'github', status: 'invited', credentials: 'other-login' },
    ],
  });
}
async function savedSentry() {
  const saved = await ApplicationAccess.findOne({ userId: targetId }).lean();
  return saved?.apps.find((entry) => entry.app === 'sentry');
}

beforeAll(async () => {
  axios.defaults.proxy = false;
  nock.disableNetConnect();
  nock.enableNetConnect(/^(127\.0\.0\.1|localhost)(:\d+)?$/);
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri('sentry_controller_tests'), {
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

describe('Sentry controller invitations through real services and database', () => {
  test.each([[teamList], [[]]])(
    'verifies invitation, assigns available teams and persists credentials (%j)',
    async (teams) => {
      acceptInvitation(teams);
      const res = await invite({ role: 'admin' });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        message: 'Invitation sent with access to all teams',
        data: { email, userId: targetId, invitationId: '42', teamsAssigned: teams.length },
      });
      expect(await savedSentry()).toMatchObject({
        status: 'invited',
        credentials: email,
        invitedOn: expect.any(Date),
        revokedOn: null,
        failedReason: null,
      });
      expect(await ApplicationAccess.countDocuments()).toBe(1);
    },
  );
  test('reinvites an existing revoked app without duplicating it or modifying GitHub access', async () => {
    const record = await seedAccess('revoked');
    await ApplicationAccess.updateOne(
      { _id: record._id, 'apps.app': 'sentry' },
      { $set: { 'apps.$.revokedOn': new Date(), 'apps.$.failedReason': 'old error' } },
    );
    acceptInvitation();
    expect((await invite()).status).toBe(201);
    const saved = await ApplicationAccess.findById(record._id).lean();
    expect(saved.apps).toHaveLength(2);
    expect(saved.apps.find((entry) => entry.app === 'github')).toEqual(record.toObject().apps[1]);
    expect(await savedSentry()).toMatchObject({
      status: 'invited',
      revokedOn: null,
      failedReason: null,
    });
  });
  test.each([true, false])(
    'does not write access or send another invitation for an existing member; pending=%s',
    async (pending) => {
      search(api(), [{ ...member, pending }]);
      const res = await invite();
      expect(res.status).toBe(409);
      expect(res.body.message).toContain(pending ? 'pending invitation' : 'active member');
      expect(await ApplicationAccess.countDocuments()).toBe(0);
    },
  );
  test('rejects malformed email through the real service without persisting', async () => {
    const res = await invite({ targetUser: { targetUserId: targetId, email: 'bad-email' } });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Invalid email format: bad-email');
    expect(await ApplicationAccess.countDocuments()).toBe(0);
  });
  test('does not persist if Sentry invitation verification cannot find the new member', async () => {
    const scope = search(api(), [])
      .get(`${org}/teams/`)
      .reply(200, [])
      .post(members, { email, orgRole: 'member', teamRoles: [], sendInvite: true })
      .reply(201, member);
    search(scope, []);
    const res = await invite();
    expect(res.status).toBe(500);
    expect(res.body.message).toContain('Invitation verification failed');
    expect(await ApplicationAccess.countDocuments()).toBe(0);
  });
  test('compensates a verified invitation when model persistence fails', async () => {
    acceptInvitation();
    acceptRemoval();
    jest
      .spyOn(ApplicationAccess.prototype, 'save')
      .mockRejectedValueOnce(new Error('injected write failure'));
    const res = await invite();
    expect(res.status).toBe(500);
    expect(res.body.message).toBe(
      'Database update failed after successful Sentry invitation: injected write failure',
    );
    expect(await ApplicationAccess.countDocuments()).toBe(0);
  });
  test('preserves the original DB failure if compensation is rejected', async () => {
    acceptInvitation();
    api().get(members).query({ query: email }).reply(403, { detail: 'Forbidden' });
    jest
      .spyOn(ApplicationAccess.prototype, 'save')
      .mockRejectedValueOnce(new Error('injected write failure'));
    const res = await invite();
    expect(res.status).toBe(500);
    expect(res.body.message).toContain('injected write failure');
    expect(console.error).toHaveBeenCalledWith(
      'Failed to rollback Sentry invitation:',
      expect.any(String),
    );
    expect(await ApplicationAccess.countDocuments()).toBe(0);
  });
});

describe('Sentry controller revocation with real HTTP serialization and persistence', () => {
  test('removes every team and organization membership using stored email then persists revocation', async () => {
    const record = await seedAccess();
    acceptRemoval();
    const res = await remove({
      targetUser: { targetUserId: targetId, email: 'untrusted@example.test' },
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      message: `Complete revocation (undid invite): Successfully removed user from organization and 2 teams: ${email}`,
      data: { userEmail: email, memberId: '42', teamsRemoved: 2, totalTeams: 2, userId: targetId },
    });
    expect(await savedSentry()).toMatchObject({
      status: 'revoked',
      credentials: email,
      revokedOn: expect.any(Date),
    });
    const saved = await ApplicationAccess.findById(record._id).lean();
    expect(saved.apps.find((entry) => entry.app === 'github')).toEqual(record.toObject().apps[1]);
  });
  test('treats an already-removed team as idempotent and completes organization removal', async () => {
    await seedAccess();
    let scope = prepareRemoval([teamList[0]]).delete(`${members}42/teams/backend/`).reply(404);
    scope = scope.delete(`${members}42/`).reply(204);
    search(scope, []);
    const res = await remove();
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ teamsRemoved: 1, totalTeams: 1 });
    expect((await savedSentry()).status).toBe('revoked');
  });
  test('leaves internal access invited and stops before organization removal if a team removal fails', async () => {
    await seedAccess();
    prepareRemoval([teamList[0]])
      .delete(`${members}42/teams/backend/`)
      .reply(403, { detail: 'Forbidden' });
    const res = await remove();
    expect(res.status).toBe(500);
    expect(res.body.message).toContain('Failed to remove from teams');
    expect(await savedSentry()).toMatchObject({ status: 'invited', revokedOn: null });
  });
  test('does not revoke the DB record when organization removal is forbidden', async () => {
    await seedAccess();
    prepareRemoval([]).delete(`${members}42/`).reply(403, { detail: 'Forbidden' });
    const res = await remove();
    expect(res.status).toBe(403);
    expect(await savedSentry()).toMatchObject({ status: 'invited', revokedOn: null });
  });
  test('does not revoke the DB record when removal verification still finds the member', async () => {
    await seedAccess();
    const scope = prepareRemoval([]).delete(`${members}42/`).reply(204);
    search(scope, [member]);
    const res = await remove();
    expect(res.status).toBe(500);
    expect(res.body.message).toContain('Removal verification failed');
    expect(await savedSentry()).toMatchObject({ status: 'invited', revokedOn: null });
  });
  test('reports DB write failure after verified external removal and retains persisted state', async () => {
    await seedAccess();
    acceptRemoval([]);
    jest
      .spyOn(ApplicationAccess.prototype, 'save')
      .mockRejectedValueOnce(new Error('injected revoke failure'));
    const res = await remove();
    expect(res.status).toBe(500);
    expect(res.body.message).toBe('Database update failed: injected revoke failure');
    expect(await savedSentry()).toMatchObject({ status: 'invited', revokedOn: null });
  });
  test('does not contact Sentry if no stored credentials exist', async () => {
    const res = await remove();
    expect(res.status).toBe(500);
    expect(res.body.message).toContain('Sentry access not found');
  });
});

describe('Sentry controller details with real service mapping', () => {
  test('looks up stored email and returns essential fields plus joined team names', async () => {
    await seedAccess();
    search(api(), [{ ...member, pending: false, extra: 'omit' }])
      .get(`${members}42/`)
      .reply(200, { teams: ['backend', 'frontend'] });
    const res = await details({
      targetUser: { targetUserId: targetId, email: 'untrusted@example.test' },
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      message: 'Sentry user details retrieved successfully',
      data: {
        Email: email,
        Name: 'Test User',
        'User Status': 'active',
        'Organization Role': 'member',
        Teams: '#backend, #frontend',
      },
    });
  });
  test('returns service defaults and no-teams fallback when member detail lookup is unavailable', async () => {
    await seedAccess();
    search(api(), [{ id: '42', email, pending: true }])
      .get(`${members}42/`)
      .reply(503, { detail: 'Unavailable' });
    const res = await details();
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      Email: email,
      Name: 'Not set',
      'User Status': 'pending',
      'Organization Role': 'member',
      Teams: 'No teams assigned',
    });
  });
  test.each(['revoked', 'failed'])(
    'blocks Sentry detail lookups for persisted %s access',
    async (status) => {
      await seedAccess(status);
      const res = await details();
      expect(res.status).toBe(403);
      expect(res.body.message).toContain(`Cannot view details for ${status}`);
    },
  );
  test('returns 404 when no internal app entry exists', async () => {
    expect((await details()).status).toBe(404);
  });
  test('forwards the real service not-found response for a missing Sentry member', async () => {
    await seedAccess();
    search(api(), []);
    const res = await details();
    expect(res.status).toBe(404);
    expect(res.body.message).toContain('not found in Sentry organization');
  });
});

describe('Sentry controller real database-backed permissions', () => {
  test.each(['invite', 'remove', 'user-details'])(
    'denies %s without manageHGNAccessSetup permission',
    async (endpoint) => {
      await Role.updateOne({ roleName: 'Test Admin' }, { $set: { permissions: [] } });
      const req =
        endpoint === 'remove'
          ? request(app).delete(`/sentry/${endpoint}`)
          : request(app).post(`/sentry/${endpoint}`);
      const res = await req.send(input());
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ message: 'Unauthorized request' });
      expect(await ApplicationAccess.countDocuments()).toBe(0);
    },
  );
  test('honors removal of the caller role default permission', async () => {
    await UserProfile.collection.updateOne(
      { _id: requestorId },
      { $set: { 'permissions.removedDefaultPermissions': ['manageHGNAccessSetup'] } },
    );
    expect((await invite()).status).toBe(403);
    expect(await ApplicationAccess.countDocuments()).toBe(0);
  });
  test('allows a separately granted individual permission when the role has none', async () => {
    await Role.updateOne({ roleName: 'Test Admin' }, { $set: { permissions: [] } });
    await UserProfile.collection.updateOne(
      { _id: requestorId },
      { $set: { 'permissions.frontPermissions': ['manageHGNAccessSetup'] } },
    );
    acceptInvitation([]);
    expect((await invite()).status).toBe(201);
    expect((await savedSentry()).status).toBe('invited');
  });
  test('resolves a string caller ID using the real user model', async () => {
    acceptInvitation([]);
    expect((await invite({ requestor: requestorId.toString() })).status).toBe(201);
    expect((await savedSentry()).status).toBe('invited');
  });
});
