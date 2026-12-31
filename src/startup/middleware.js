/* eslint-disable complexity */
/* eslint-disable no-magic-numbers */

const express = require('express');
const webhookController = require('../controllers/lbdashboard/webhookController'); // your new controller
const { Bids } = require('../models/lbdashboard/bids'); // or wherever you're getting Bids

const { webhookTest } = webhookController(Bids);

const jwtVerificationLogic = require('../utilities/jwtVerificationLogic');

const paypalAuthMiddleware = (req, res, next) => {
  const authHeader = req.header('Paypal-Auth-Algo');
  if (!authHeader) {
    return res.status(501).json({ error: 'Missing PayPal-Auth-Algo header' });
  }
  next();
};

/* Socket.IO middleware
function socketMiddleware(socket, next) {
  const { token } = socket.handshake.auth;

  if (token === 'secret123') {
    return next();
  }
  return next(new Error('Invalid token'));
}
*/
module.exports = function (app) {
  // Increase request size limit for image uploads
  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ limit: '50mb', extended: true }));

  app.all('*', (req, res, next) => {
    const openPaths = ['/api/lb/myWebhooks'];

    if (req.originalUrl === '/') {
      res.status(200).send('This is the homepage for rest services');
      return;
    }

    if (
      (req.originalUrl === '/api/login' || req.originalUrl === '/api/forgotpassword') &&
      req.method === 'POST'
    ) {
      next();
      return;
    }
    if (req.originalUrl === '/api/lbdashboard/register' && req.method === 'POST') {
      next();
      return;
    }
    // Skip the global HGN JWT check here ONLY because every route under /api/lbdashboard/admin
    // must be guarded by requireLBAdmin (mounted with router.use('/admin', requireLBAdmin) in
    // routes/lbdashboard/lbdashboardRoutes.js), which verifies the token and admin role itself.
    // Never mount an /api/lbdashboard/admin route outside that router.
    if (req.path.startsWith('/api/lbdashboard/admin')) {
      next();
      return;
    }
    if (req.originalUrl === '/api/production-identity/public-verify' && req.method === 'POST') {
      next();
      return;
    }
    if (req.originalUrl === '/api/webhooks/production-user-status' && req.method === 'POST') {
      next();
      return;
    }
    if (req.originalUrl === '/api/forcepassword' && req.method === 'PATCH') {
      next();
      return;
    }
    if (
      ((req.originalUrl === '/api/ProfileInitialSetup' ||
        req.originalUrl === '/api/validateToken' ||
        req.originalUrl === '/api/getTimeZoneAPIKeyByToken') &&
        req.method === 'POST') ||
      (req.originalUrl === '/api/getTotalCountryCount' && req.method === 'GET') ||
      (req.originalUrl.includes('/api/timezone') && req.method === 'POST')
    ) {
      next();
      return;
    }
    if (
      req.originalUrl === '/api/add-non-hgn-email-subscription' ||
      req.originalUrl === '/api/confirm-non-hgn-email-subscription' ||
      (req.originalUrl === '/api/remove-non-hgn-email-subscription' && req.method === 'POST')
    ) {
      next();
      return;
    }
    if (req.originalUrl.startsWith('/api/jobs') && req.method === 'GET') {
      next();
      return;
    }

    // Normalize for auth decisions — Express route matching is case-insensitive,
    // so exclusions must not rely on exact lowercase path strings alone.
    const pathOnly = req.originalUrl.split('?')[0];
    const normalizedPath = pathOnly.toLowerCase();

    // Public job-application apply flow (no login):
    // Allow-list only the anonymous schema/list endpoints. CRM paths under
    // /api/jobforms/applications(+ /summary /:id) always require JWT.
    // - GET /api/jobforms/all
    // - GET /api/jobforms/:formId  (single form schema; not "applications")
    // - POST /api/jobforms/:formId/responses
    if (
      req.method === 'GET' &&
      (normalizedPath === '/api/jobforms/all' ||
        (/^\/api\/jobforms\/[^/]+$/.test(normalizedPath) &&
          normalizedPath !== '/api/jobforms/applications'))
    ) {
      next();
      return;
    }

    if (/^\/api\/jobforms\/[^/]+\/responses$/.test(normalizedPath) && req.method === 'POST') {
      next();
      return;
    }

    // Public FAQ list: the job listing page at /collaboration is reachable without
    // signing in, and its FAQ section reads from here. Matched exactly so the
    // search, history and unanswered FAQ routes stay behind authentication.
    if (req.path === '/api/faqs' && req.method === 'GET') {
      next();
      return;
    }

    if (req.originalUrl.startsWith('/api/bluesky')) {
      next();
      return;
    }

    // Public analytics tracking endpoints (no auth required)
    if (
      (req.originalUrl === '/api/applicant-analytics/track-interaction' ||
        req.originalUrl === '/api/applicant-analytics/track-application') &&
      req.method === 'POST'
    ) {
      next();
      return;
    }

    // Public map analytics endpoints (no auth required for GET requests)
    if (req.originalUrl.startsWith('/api/map-analytics') && req.method === 'GET') {
      next();
      return;
    }

    // Public country analytics endpoints (no auth required for GET requests)
    if (req.originalUrl.startsWith('/api/analytics/country-applications') && req.method === 'GET') {
      next();
      return;
    }

    // Public roles endpoint (no auth required for GET requests)
    if (req.originalUrl === '/api/analytics/roles' && req.method === 'GET') {
      next();
      return;
    }

    // Public applications analytics endpoints (no auth required for GET requests)
    if (req.originalUrl.startsWith('/applications') && req.method === 'GET') {
      next();
      return;
    }

    // Skip auth check for PayPal webhook route

    if (openPaths.includes(req.path)) {
      return next(); // Allow PayPal requests through
    }

    // Public server time endpoint
    if (req.originalUrl === '/api/servertime' && req.method === 'GET') {
      next();
      return;
    }

    //  HEADER EXTRACTION
    const authHeader = req.header('Authorization');
    const payload = jwtVerificationLogic(authHeader, res);

    // FIX: If payload is a response object (meaning logic already sent a 401), STOP HERE.
    if (res.headersSent) return;

    //  ATTACH DATA & CONTINUE
    // Now we know payload is the valid decoded token
    const requestor = {
      requestorId: payload.userid,
      role: payload.role,
      permissions: payload.permissions,
    };

    req.user = requestor;

    // Always attach requestor so GET handlers (e.g. viewing applications) can authorize
    if (!req.body) {
      req.body = {};
    }
    req.body.requestor = requestor;

    return next();
  });

  // PROTECTED ROUTES
  app.post('/api/lb/myWebhooks/', paypalAuthMiddleware, webhookTest);
};
