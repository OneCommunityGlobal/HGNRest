const mongoose = require('mongoose');
const Event = require('../models/event');
const Registration = require('../models/registration');
const UserProfile = require('../models/userProfile');

const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i;

const isValidObjectIdString = (value) => typeof value === 'string' && OBJECT_ID_PATTERN.test(value);

const getParticipantForEvent = async (eventId, requestorId) => {
  if (!isValidObjectIdString(eventId)) {
    return { error: 'INVALID_EVENT_ID' };
  }

  if (!isValidObjectIdString(String(requestorId))) {
    return { error: 'INVALID_REQUESTOR_ID' };
  }

  const eventObjectId = new mongoose.Types.ObjectId(eventId);
  const requestorObjectId = new mongoose.Types.ObjectId(String(requestorId));

  const [event, user] = await Promise.all([
    Event.findById(eventObjectId),
    UserProfile.findById(requestorObjectId),
  ]);

  if (!event) return { error: 'EVENT_NOT_FOUND' };
  if (!user) return { error: 'REQUESTOR_NOT_FOUND' };

  const isEventResource = (event.resources || []).some((resource) => {
    const resourceUserId = resource.userID?._id || resource.userID;
    return resourceUserId && String(resourceUserId) === String(requestorId);
  });

  const registration = isEventResource
    ? null
    : await Registration.findOne({
        eventId: eventObjectId,
        userId: requestorObjectId,
        status: { $in: ['confirmed', 'pending'] },
      });

  if (!isEventResource && !registration) {
    return { error: 'NOT_ELIGIBLE' };
  }

  return { event, user };
};

const getParticipantIdentity = (user) => ({
  name: [user.firstName, user.lastName].filter(Boolean).join(' ').trim() || user.email,
  email: user.email,
});

const isEmailForUser = (email, user) => {
  if (email === undefined || email === null || email === '') return true;
  return String(email).trim().toLowerCase() === String(user.email).trim().toLowerCase();
};

module.exports = {
  getParticipantForEvent,
  getParticipantIdentity,
  isEmailForUser,
  isValidObjectIdString,
};
