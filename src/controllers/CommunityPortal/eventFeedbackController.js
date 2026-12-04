const mongoose = require('mongoose');
const EventFeedback = require('../../models/communityportal/eventFeedback');
const logger = require('../../startup/logger');
const { validateEventFeedback } = require('../../utilities/eventFeedbackValidation');
const {
  getParticipantForEvent,
  getParticipantIdentity,
  isEmailForUser,
} = require('../../utilities/eventFeedbackAuthorization');

const DUPLICATE_KEY_ERROR_CODE = 11000;

const getEligibilityErrorResponse = (res, error) => {
  if (error === 'INVALID_EVENT_ID') {
    return res.status(400).json({ error: 'A valid event ID is required.' });
  }
  if (error === 'EVENT_NOT_FOUND') {
    return res.status(404).json({ error: 'Event not found.' });
  }
  if (error === 'INVALID_REQUESTOR_ID' || error === 'REQUESTOR_NOT_FOUND') {
    return res.status(401).json({ error: 'Authenticated user could not be verified.' });
  }
  if (error === 'NOT_ELIGIBLE') {
    return res
      .status(403)
      .json({ error: 'You are not eligible to submit feedback for this event.' });
  }
  return null;
};

const getParticipantContext = async (req, res, eventId, email) => {
  const requestor = req.user;
  if (!requestor?.requestorId) {
    res.status(401).json({ error: 'Authentication is required to submit feedback.' });
    return null;
  }

  const context = await getParticipantForEvent(eventId, requestor.requestorId);
  if (context.error) {
    getEligibilityErrorResponse(res, context.error);
    return null;
  }

  if (!isEmailForUser(email, context.user)) {
    res
      .status(403)
      .json({ error: 'The feedback email does not match the authenticated participant.' });
    return null;
  }

  return { ...context, requestor };
};

const upsertEventFeedback = async (feedbackData) => {
  const filter = { eventId: feedbackData.eventId, createdBy: feedbackData.createdBy };
  const update = { $set: feedbackData };
  const options = {
    new: true,
    upsert: true,
    runValidators: true,
    setDefaultsOnInsert: true,
    rawResult: true,
  };

  try {
    return {
      result: await EventFeedback.findOneAndUpdate(filter, update, options),
      responseStatus: undefined,
    };
  } catch (error) {
    if (error.code !== DUPLICATE_KEY_ERROR_CODE) throw error;

    // A concurrent request may win the unique-index insert between the
    // upsert's match and insert. Re-run as an update so the loser still
    // receives the same persisted record rather than a 500 response.
    return {
      result: await EventFeedback.findOneAndUpdate(filter, update, {
        new: true,
        runValidators: true,
      }),
      responseStatus: 200,
    };
  }
};

const eventFeedbackController = function () {
  const submitEventFeedbackResponse = async function (req, res) {
    logger.logInfo(`Event Feedback Frontend : ${JSON.stringify(req.body)}`);

    const { email, rating, comments, eventId } = req.body;
    if (!rating || !eventId) {
      return res.status(400).json({
        error: 'Rating and eventId are required',
      });
    }

    const validationErrors = validateEventFeedback({ rating, comments, eventId });
    if (Object.keys(validationErrors).length > 0) {
      return res.status(400).json({
        error: 'Feedback validation failed.',
        fields: validationErrors,
      });
    }

    try {
      const context = await getParticipantContext(req, res, eventId, email);
      if (!context) return;

      const identity = getParticipantIdentity(context.user);
      const feedbackData = {
        name: identity.name,
        email: identity.email,
        rating: Number(rating),
        comments: typeof comments === 'string' ? comments.trim() : comments,
        eventId: new mongoose.Types.ObjectId(eventId),
        createdBy: context.requestor.requestorId,
      };

      const { result: eventFeedbackResult, responseStatus: retryStatus } =
        await upsertEventFeedback(feedbackData);
      const eventFeedbackResponse = eventFeedbackResult.value || eventFeedbackResult;
      const responseStatus =
        retryStatus ?? (eventFeedbackResult.lastErrorObject?.updatedExisting ? 200 : 201);

      res.status(responseStatus).json(eventFeedbackResponse);
    } catch (err) {
      if (err.name === 'ValidationError' || err.name === 'CastError') {
        return res.status(400).json({ error: `Invalid event feedback: ${err.message}` });
      }
      res.status(500).json({ error: `Failed to create eventFeedbackResponse: ${err.message}` });
    }
  };

  const getEventFeedbackResponse = async function (req, res) {
    const { eventId } = req.params;
    try {
      const context = await getParticipantContext(req, res, eventId);
      if (!context) return;

      const feedback = await EventFeedback.findOne({
        eventId: new mongoose.Types.ObjectId(eventId),
        createdBy: context.requestor.requestorId,
      });

      return res.status(200).json({ feedback: feedback || null });
    } catch (err) {
      return res.status(500).json({ error: `Failed to retrieve event feedback: ${err.message}` });
    }
  };

  return { submitEventFeedbackResponse, getEventFeedbackResponse };
};
module.exports = eventFeedbackController;
