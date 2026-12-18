const Event = require('../models/event');
const User = require('../models/userProfile');

const MAX_MUTATION_ATTEMPTS = 10;
const CONFLICT = 409;

const isObjectId = (id) => typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id);
const resourceUserId = (resource) => String(resource?.userID?._id ?? resource?.userID ?? '');
const queuedUserId = (entry) => String(entry?.userId ?? '');
const isRegistered = (event, userId) =>
  event.resources.some((resource) => resourceUserId(resource) === userId);
const waitlistPosition = (event, userId) =>
  event.waitlist.findIndex((entry) => queuedUserId(entry) === userId) + 1 || null;

function removeQueueEntries(event, userId) {
  event.waitlist = event.waitlist.filter((entry) => queuedUserId(entry) !== userId);
}

// Retain count-only seats on legacy events and never report fewer seats than saved registrations.
const attendeeCount = (event) => Math.max(event.currentAttendees ?? 0, event.resources.length);

const eventStatus = (event) => {
  if (event.currentAttendees >= event.maxAttendees) return 'Full';
  if (event.currentAttendees === 0) return 'New';
  if (event.currentAttendees <= event.attendeesThreshold) return 'Need attendees';
  return 'Filling Fast';
};

function reject(status, message, useMessage = false) {
  throw Object.assign(new Error(message), { status, useMessage });
}

async function mutateEvent(eventId, change) {
  if (!isObjectId(eventId)) reject(400, 'Invalid event ID');

  // Every registration and queue mutation uses this version check. A competing write causes a
  // fresh read and revalidation before any changes to the embedded registrations can be saved.
  for (let attempt = 0; attempt < MAX_MUTATION_ATTEMPTS; attempt += 1) {
    // eslint-disable-next-line no-await-in-loop
    const event = await Event.findById(eventId);
    if (!event) reject(404, 'Event not found');
    event.currentAttendees = attendeeCount(event);
    // eslint-disable-next-line no-await-in-loop
    const promotedCount = await change(event);
    const { resources, waitlist, currentAttendees } = event.toObject();
    // eslint-disable-next-line no-await-in-loop
    const updated = await Event.findOneAndUpdate(
      { _id: event._id, __v: event.__v ?? { $exists: false } },
      {
        $set: { resources, waitlist, currentAttendees, status: eventStatus(event) },
        $inc: { __v: 1 },
      },
      { new: true },
    );
    if (updated) return { event: updated, promotedCount };
  }
  return reject(CONFLICT, 'Event availability changed. Please try again.');
}

const participantFields = 'firstName lastName profilePic';

async function getActiveParticipant(userId) {
  if (!isObjectId(userId)) reject(403, 'Invalid participant');
  const user = await User.findOne({ _id: userId, isActive: true }).select(participantFields).lean();
  if (!user) reject(403, 'Participant account is unavailable or inactive');
  return user;
}

function addRegistration(event, user, location) {
  event.resources.push({
    userID: user._id,
    name: [user.firstName, user.lastName].filter(Boolean).join(' '),
    profilePic: user.profilePic,
    location,
  });
  event.currentAttendees += 1;
}

async function register(eventId, userId, { location } = {}) {
  const user = await getActiveParticipant(userId);
  return mutateEvent(eventId, (event) => {
    if (!event.isActive) reject(400, 'Event is no longer active');
    if (isRegistered(event, userId)) reject(CONFLICT, 'User is already registered for this event');
    if (event.currentAttendees >= event.maxAttendees) reject(400, 'Event is full');
    if (waitlistPosition(event, userId)) reject(400, 'User is already on the waitlist');
    const resourceLocation = location ?? event.location;
    if (!['Virtual', 'In person', 'TBD'].includes(resourceLocation)) {
      reject(400, 'Invalid registration location');
    }
    addRegistration(event, user, resourceLocation);
  });
}

async function promoteWaitlist(event) {
  if (!event.isActive || event.currentAttendees >= event.maxAttendees || !event.waitlist.length) {
    return 0;
  }
  const queuedIds = event.waitlist.map((entry) => entry?.userId).filter(Boolean);
  const users = await User.find({ _id: { $in: queuedIds }, isActive: true })
    .select(participantFields)
    .lean();
  const eligibleUsers = new Map(users.map((user) => [String(user._id), user]));
  let promotedCount = 0;
  while (event.currentAttendees < event.maxAttendees && event.waitlist.length) {
    const userId = queuedUserId(event.waitlist.shift());
    const user = eligibleUsers.get(userId);
    if (user && !isRegistered(event, userId)) {
      addRegistration(event, user, event.location);
      removeQueueEntries(event, userId);
      promotedCount += 1;
    }
  }
  return promotedCount;
}

function cancelRegistration(eventId, userId) {
  return mutateEvent(eventId, (event) => {
    const remaining = event.resources.filter((resource) => resourceUserId(resource) !== userId);
    const removed = event.resources.length - remaining.length;
    if (!removed) reject(404, 'User is not registered for this event');

    event.resources = remaining;
    event.currentAttendees -= removed;
    removeQueueEntries(event, userId);
    return promoteWaitlist(event);
  });
}

async function addToWaitlist(eventId, userId) {
  const user = await getActiveParticipant(userId);
  return mutateEvent(eventId, (event) => {
    if (waitlistPosition(event, userId)) reject(400, 'Already in waitlist', true);
    if (!event.isActive) reject(400, 'Event is no longer active');
    if (isRegistered(event, userId)) reject(400, 'User is already registered for this event');
    if (event.currentAttendees < event.maxAttendees) reject(400, 'Event still has available seats');
    event.waitlist.push({ userId: user._id });
  });
}

function removeFromWaitlist(eventId, userId) {
  return mutateEvent(eventId, (event) => {
    if (!waitlistPosition(event, userId)) reject(400, 'User not in waitlist');
    removeQueueEntries(event, userId);
  });
}

module.exports = {
  isObjectId,
  attendeeCount,
  eventStatus,
  isRegistered,
  waitlistPosition,
  register,
  cancelRegistration,
  addToWaitlist,
  removeFromWaitlist,
};
