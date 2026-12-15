const express = require('express');

const routes = function () {
  const controller = require('../../controllers/educationPortal/insightsController')();
  const insightsRouter = express.Router();

  /**
   * @route   GET /api/educator/insights
   * @desc    Key Insights widget data (summary cards, top students, life strategy impact)
   * @access  Educator, Manager, Administrator, Owner
   */
  insightsRouter.route('/').get(controller.getInsights);

  return insightsRouter;
};

module.exports = routes;
