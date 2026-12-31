const express = require('express');
const controller = require('../../controllers/CommunityPortal/eventFeedbackController')();

const eventFeedbackRouter = express.Router();

eventFeedbackRouter.route('/eventFeedback').post(controller.submitEventFeedbackResponse);
eventFeedbackRouter.route('/eventFeedback/:eventId').get(controller.getEventFeedbackResponse);

module.exports = eventFeedbackRouter;
