jest.mock('../../controllers/lbdashboard/webhookController', () => () => ({
  webhookTest: (req, res) => res.status(200).json({ reached: 'webhook' }),
}));
jest.mock('../../models/lbdashboard/bids', () => ({ Bids: {} }));
// Any request that needs a token gets 401 here
jest.mock('../../utilities/jwtVerificationLogic', () =>
  jest.fn((authHeader, res) => res.status(401).send('Unauthorized')),
);

const express = require('express');
const request = require('supertest');
const jwtVerificationLogic = require('../../utilities/jwtVerificationLogic');
const middleware = require('../middleware');

const app = express();
middleware(app);
app.all('*', (req, res) => res.status(200).json({ requestor: req.body?.requestor ?? null }));

// One server on 127.0.0.1 for the whole file, so no request can reach another program's port
let server;
beforeAll((done) => {
  server = app.listen(0, '127.0.0.1', done);
});
afterAll((done) => {
  server.close(done);
});

const call = (method, path, body) => request(server)[method](path).send(body);

describe('login check: public routes', () => {
  it.each([
    ['post', '/api/login'],
    ['post', '/api/forgotpassword'],
    ['patch', '/api/forcepassword'],
    ['post', '/api/lbdashboard/register'],
    // Listing and Bidding admin users (requireLBAdmin checks these itself)
    ['get', '/api/lbdashboard/admin/users'],
    ['get', '/api/lbdashboard/admin/users?page=2&search=ann'],
    ['get', '/api/lbdashboard/admin/users/0123456789abcdef01234567'],
    ['patch', '/api/lbdashboard/admin/users/0123456789abcdef01234567'],
    ['delete', '/api/lbdashboard/admin/users/0123456789abcdef01234567'],
    ['post', '/api/production-identity/public-verify'],
    ['post', '/api/webhooks/production-user-status'],
    ['post', '/api/ProfileInitialSetup'],
    ['post', '/api/validateToken'],
    ['get', '/api/getTotalCountryCount'],
    ['post', '/api/timezone/New%20York'],
    ['post', '/api/timezone/New%20York/'],
    ['post', '/api/add-non-hgn-email-subscription'],
    ['post', '/api/confirm-non-hgn-email-subscription'],
    ['post', '/api/remove-non-hgn-email-subscription'],
    ['get', '/api/jobs'],
    ['get', '/api/jobs/123?page=2'],
    ['get', '/api/jobforms/all'],
    ['get', '/api/jobforms/form-1'],
    ['post', '/api/jobforms/form-1/responses'],
    ['get', '/api/faqs'],
    ['post', '/api/applicant-analytics/track-interaction'],
    ['post', '/api/applicant-analytics/track-application'],
    ['get', '/api/map-analytics/countries'],
    ['get', '/api/analytics/country-applications'],
    ['get', '/api/analytics/roles'],
    ['get', '/applications/summary'],
    ['get', '/api/servertime'],
  ])('%s %s skips the login check', async (method, path) => {
    expect((await call(method, path)).status).toBe(200);
  });

  it('lets the PayPal webhook reach its handler', async () => {
    const res = await request(server).post('/api/lb/myWebhooks').set('Paypal-Auth-Algo', 'SHA256');
    expect(res.body).toEqual({ reached: 'webhook' });
  });

  it('drops a requestor the caller sent on a public route', async () => {
    const res = await call('post', '/api/login', {
      requestor: { requestorId: 'x', role: 'Owner' },
    });
    expect(res.body.requestor).toBeNull();
  });

  it('still answers the homepage', async () => {
    expect((await call('get', '/')).text).toBe('This is the homepage for rest services');
  });
});

describe('login check: everything else needs a login', () => {
  it.each([
    ['get', '/api/userProfile'],
    ['post', '/api/userProfile?next=/api/timezone/x'],
    ['get', '/api/timezone/New%20York'],
    ['post', '/api/getTimeZoneAPIKeyByToken'],
    ['post', '/api/bluesky/post'],
    ['get', '/api/jobsadmin'],
    ['get', '/api/jobforms/form-1/responses'],
    ['get', '/api/faqs/search'],
    ['put', '/api/add-non-hgn-email-subscription'],
    ['get', '/api/analytics/roles-extra'],
    // Info texts, mouseover text and the permission change log
    ['post', '/api/informations'],
    ['put', '/api/informations/info-1'],
    ['delete', '/api/informations/info-1'],
    ['post', '/api/mouseoverText'],
    ['put', '/api/mouseoverText/text-1'],
    ['get', '/api/permissionChangeLogs/user-1'],
    // Listing and Bidding admin: other methods, lookalike and deeper paths, no /api
    ['post', '/api/lbdashboard/admin/users'],
    ['delete', '/api/lbdashboard/admin/users'],
    ['put', '/api/lbdashboard/admin/users/0123456789abcdef01234567'],
    ['get', '/api/lbdashboard/admin'],
    ['get', '/api/lbdashboard/adminx'],
    ['get', '/api/lbdashboard/adminx/users'],
    ['get', '/api/lbdashboard/admin/users/0123456789abcdef01234567/extra'],
    ['get', '/lbdashboard/admin/users'],
  ])('%s %s gets 401', async (method, path) => {
    expect((await call(method, path)).status).toBe(401);
  });

  it.each([
    ['put', '/api/informations/info-1', { requestor: { requestorId: 'x', role: 'Owner' } }],
    ['get', '/api/permissionChangeLogs/user-1', undefined],
  ])('%s %s gets the signed-in user as the requestor', async (method, path, body) => {
    const signedIn = {
      requestorId: 'user-1',
      role: 'Volunteer',
      permissions: { frontPermissions: [] },
    };
    jwtVerificationLogic.mockImplementationOnce(() => ({
      userid: signedIn.requestorId,
      role: signedIn.role,
      permissions: signedIn.permissions,
    }));
    const res = await call(method, path, body);
    expect(res.status).toBe(200);
    expect(res.body.requestor).toEqual(signedIn);
  });
});
