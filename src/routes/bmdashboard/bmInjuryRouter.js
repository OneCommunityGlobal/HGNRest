const express = require('express');

const routes = function (injurySeverity) {
  const InjuryRouter = express.Router();
  const controller = require('../../controllers/bmdashboard/bmInjuryController')(injurySeverity);

  // '/injuries' is already handled by injuryCategoryRouter (worker-category injuries),
  // so the injury severity log needs its own path
  InjuryRouter.route('/injuries/log').post(controller.postInjury);
  InjuryRouter.route('/injuries/severity-by-project').get(controller.getInjuries);

  return InjuryRouter;
};
module.exports = routes;
