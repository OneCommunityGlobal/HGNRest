// Per-user fixed-window rate limiter for POST /api/interactWithGPT.
// Reuses the in-memory limiter from jobApplicationRateLimit.js, so the same caveats apply:
// counters are per process and reset on restart.

const { createRateLimiter } = require('./jobApplicationRateLimit');

const MS_PER_HOUR = 3600000;
const GPT_WINDOW_MS = MS_PER_HOUR;
const GPT_MAX_PER_WINDOW = 10;
const GPT_LIMIT_MESSAGE = 'Too many draft requests. Please try again later.';

// Key on the user identity set by the JWT auth middleware, never on client-supplied fields.
const getRequestorKey = (req) => {
  const requestorId = req?.body?.requestor?.requestorId;
  return requestorId ? String(requestorId) : '';
};

const createInteractWithGPTLimiter = (options = {}) =>
  createRateLimiter({
    windowMs: GPT_WINDOW_MS,
    max: GPT_MAX_PER_WINDOW,
    keyFn: getRequestorKey,
    message: GPT_LIMIT_MESSAGE,
    ...options,
  });

module.exports = {
  createInteractWithGPTLimiter,
  interactWithGPTLimiter: createInteractWithGPTLimiter(),
  getRequestorKey,
  GPT_WINDOW_MS,
  GPT_MAX_PER_WINDOW,
  GPT_LIMIT_MESSAGE,
};
