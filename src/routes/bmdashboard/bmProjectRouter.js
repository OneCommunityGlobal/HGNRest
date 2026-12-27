const express = require('express');
const UserProfile = require('../../models/userProfile');
const { logException } = require('../../startup/logger');

const authorizePayRateUpdate = async (req, res, next) => {
  const userId = req.user?.requestorId;

  if (!userId) {
    return res.status(401).json({ message: 'Authentication required.' });
  }

  try {
    const user = await UserProfile.findById(userId).select('role isActive');

    if (!user || !user.isActive) {
      return res.status(403).json({
        message: 'Account is inactive or unavailable.',
      });
    }

    // Project-specific authorization is handled by the controller.
    req.user.role = user.role;

    return next();
  } catch (error) {
    logException(error, 'authorizePayRateUpdate');
    return res.status(500).json({
      message: 'Unable to verify account permissions.',
    });
  }
};
const routes = function (buildingProject) {
  const projectRouter = express.Router();
  const controller = require('../../controllers/bmdashboard/bmProjectController')(buildingProject);

  projectRouter.route('/projects').get(controller.fetchAllProjects);

  projectRouter.route('/project/:projectId').get(controller.fetchSingleProject);

  projectRouter.route('/projectsNames').get(controller.fetchProjectsNames);

  projectRouter.route('/project/:projectId/users').get(controller.fetchProjectMembers);
  projectRouter
    .route('/project/:projectId/hourly-rates')
    .get(authorizePayRateUpdate, controller.fetchProjectHourlyRates);

  projectRouter
    .route('/project/:projectId/users/:memberId/hourly-rate')
    .put(authorizePayRateUpdate, controller.updateMemberHourlyRate);

  projectRouter
    .route('/project/:projectId/tasks/labor-budget')
    .put(authorizePayRateUpdate, controller.updateTaskLaborBudget);

  return projectRouter;
};

module.exports = routes;
