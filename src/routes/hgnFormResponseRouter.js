const express = require('express');
const controller = require('../controllers/hgnFormResponseController')();
const questionnaireController = require('../controllers/questionnaireController')();
const skillsDashboardController = require('../controllers/hgnSkillsDashboardController')();

const hgnFormResponseRouter = express.Router();
// Questionnaire submission and response management
hgnFormResponseRouter
  .route('/')
  .post(controller.submitFormResponse)
  .get(controller.getAllFormResponses);

// Questionnaire access
hgnFormResponseRouter.route('/access').get(controller.getAccess);

// Ranked questionnaire responses
hgnFormResponseRouter.route('/ranked').get(controller.getRankedResponses);

// Questionnaire completion status
hgnFormResponseRouter
  .route('/questionnaire/status')
  .get(questionnaireController.getQuestionnaireStatus);

// HGN Skills Summary Admin Dashboard
hgnFormResponseRouter.route('/skills-summary').get(skillsDashboardController.getSkillsSummary);

hgnFormResponseRouter
  .route('/skills-summary/:userId')
  .patch(skillsDashboardController.updateSkillsSummary);

module.exports = hgnFormResponseRouter;
