const express = require('express');
const controller = require('../controllers/interactWithGPTController');
const { interactWithGPTLimiter } = require('../middleware/interactWithGPTRateLimit');

const createInteractWithGPTRouter = (limiter = interactWithGPTLimiter) => {
  const router = express.Router();
  router.post('/interactWithGPT', limiter, controller.interactWithGPT);
  return router;
};

module.exports = createInteractWithGPTRouter();
module.exports.createInteractWithGPTRouter = createInteractWithGPTRouter;
