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

// Requests that may skip sign-in, matched on the method and the whole path (no query string).
// Every other request needs a valid token, so keep this list as short as possible.
const PUBLIC_ROUTES = [
  // Sign-in and passwords
  { methods: ['POST'], path: /^\/api\/login$/ },
  { methods: ['POST'], path: /^\/api\/forgotpassword$/ },
  { methods: ['PATCH'], path: /^\/api\/forcepassword$/ },
  // Listing and Bidding sign-up (its own accounts) and the PayPal webhook
  { methods: ['POST'], path: /^\/api\/lbdashboard\/register$/ },
  { methods: ['POST'], path: /^\/api\/lb\/myWebhooks\/?$/ },
  // Listing and Bidding admin users (requireLBAdmin checks the token and admin role itself)
  { methods: ['GET'], path: /^\/api\/lbdashboard\/admin\/users$/ },
  { methods: ['GET', 'PATCH', 'DELETE'], path: /^\/api\/lbdashboard\/admin\/users\/[^/]+$/ },
  // Production identity, server to server
  { methods: ['POST'], path: /^\/api\/production-identity\/public-verify$/ },
  { methods: ['POST'], path: /^\/api\/webhooks\/production-user-status$/ },
  // New volunteer setup page (checks the emailed one-time token itself)
  { methods: ['POST'], path: /^\/api\/ProfileInitialSetup$/ },
  { methods: ['POST'], path: /^\/api\/validateToken$/ },
  { methods: ['POST'], path: /^\/api\/timezone\/[^/]+\/?$/ },
  // Number of countries for the setup page
  { methods: ['GET'], path: /^\/api\/getTotalCountryCount$/ },
  // Public newsletter
  { methods: ['POST'], path: /^\/api\/(add|confirm|remove)-non-hgn-email-subscription$/ },
  // Public job listings, job application forms and FAQs
  { methods: ['GET'], path: /^\/api\/jobs(\/.*)?$/ },
  { methods: ['GET'], path: /^\/api\/jobforms\/[^/]+$/ },
  { methods: ['POST'], path: /^\/api\/jobforms\/[^/]+\/responses$/ },
  { methods: ['GET'], path: /^\/api\/faqs$/ },
  // Public analytics
  { methods: ['POST'], path: /^\/api\/applicant-analytics\/track-(interaction|application)$/ },
  { methods: ['GET'], path: /^\/api\/map-analytics(\/.*)?$/ },
  { methods: ['GET'], path: /^\/api\/analytics\/country-applications(\/.*)?$/ },
  { methods: ['GET'], path: /^\/api\/analytics\/roles$/ },
  { methods: ['GET'], path: /^\/applications(\/.*)?$/ },
  // Public server time for time entry dates
  { methods: ['GET'], path: /^\/api\/servertime$/ },
];

const isPublicRoute = (method, path) =>
  PUBLIC_ROUTES.some((route) => route.methods.includes(method) && route.path.test(path));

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
    if (req.originalUrl === '/') {
      res.status(200).send('This is the homepage for rest services');
      return;
    }

    if (isPublicRoute(req.method, req.path)) {
      // A public request has no signed-in user, so drop any requestor the caller sent
      if (req.body && typeof req.body === 'object') delete req.body.requestor;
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
