const Event = require('../models/event');
const {
  isObjectId,
  attendeeCount,
  eventStatus,
  waitlistPosition,
  isRegistered,
  register,
  cancelRegistration,
  addToWaitlist,
  removeFromWaitlist,
} = require('../services/eventRegistrationService');

const VALID_TYPES = new Set(['Workshop', 'Meeting', 'Webinar', 'Social Gathering']);
const VALID_LOCATIONS = new Set(['Virtual', 'In person', 'TBD']);
const VALID_SORT_FIELDS = new Set(['date', 'title', 'type', 'location', 'currentAttendees']);

function validateQuery({ type, location, sortBy }) {
  if (type && !VALID_TYPES.has(type)) {
    throw new Error('Invalid Type of Event.');
  }

  if (location && !VALID_LOCATIONS.has(location)) {
    throw new Error('Invalid Location for the Event.');
  }

  if (sortBy && !VALID_SORT_FIELDS.has(sortBy)) {
    throw new Error('Invalid Sort Field.');
  }
}

function buildSafeQuery(location, type) {
  const query = { isActive: true };

  if (location === 'Virtual') {
    query.location = 'Virtual';
  } else if (location === 'In person') {
    query.location = 'In person';
  } else if (location === 'TBD') {
    query.location = 'TBD';
  }

  if (type === 'Workshop') {
    query.type = 'Workshop';
  } else if (type === 'Meeting') {
    query.type = 'Meeting';
  } else if (type === 'Webinar') {
    query.type = 'Webinar';
  } else if (type === 'Social Gathering') {
    query.type = 'Social Gathering';
  }

  return query;
}

function getPagination(page, limit, total) {
  if (!page || !limit) {
    return {
      pageNumber: 1,
      limitNumber: total,
      skip: 0,
    };
  }

  const pageNumber = Math.max(1, Number(page));
  const limitNumber = Math.max(1, Number(limit));

  return {
    pageNumber,
    limitNumber,
    skip: (pageNumber - 1) * limitNumber,
  };
}

function formatEvent(event, userId) {
  const eventObj = event.toObject();
  const currentAttendees = attendeeCount(eventObj);
  const availableSeats = Math.max(0, event.maxAttendees - currentAttendees);
  return {
    ...eventObj,
    currentAttendees,
    status: eventStatus({ ...eventObj, currentAttendees }),
    availableSeats,
    isRegistered: isRegistered(eventObj, userId),
    waitlistCount: event.waitlist.length,
    waitlistEnabled: event.isActive && availableSeats === 0,
    userWaitlistPosition: waitlistPosition(eventObj, userId),
  };
}

const getEvents = async function (req, res) {
  try {
    const { page, limit, type, location, sortBy, sortOrder = 'asc' } = req.query;

    validateQuery({ type, location, sortBy });

    const safeQuery = buildSafeQuery(location, type);
    const totalEvents = await Event.countDocuments(safeQuery);
    const { pageNumber, limitNumber, skip } = getPagination(page, limit, totalEvents);

    const events = await Event.find(safeQuery)
      .populate('resources.userID', 'firstName lastName profilePic')
      .sort(sortBy ? { [sortBy]: sortOrder === 'desc' ? -1 : 1 } : {})
      .skip(skip)
      .limit(limitNumber);

    const formattedEvents = events.map((event) => formatEvent(event, req.communityPortalUserId));

    res.set('Cache-Control', 'private, no-store').json({
      events: formattedEvents,
      pagination: {
        total: totalEvents,
        totalPages: limitNumber ? Math.ceil(totalEvents / limitNumber) : 0,
        currentPage: pageNumber,
        limit: limitNumber,
      },
    });
  } catch (error) {
    if (error.message.startsWith('Invalid')) {
      return res.status(400).send(error.message);
    }

    res.status(500).json({
      error: 'Failed to fetch events',
      details: error.message,
    });
  }
};

const getEventById = async (req, res) => {
  const { id } = req.params;
  if (!isObjectId(id)) return res.status(400).json({ error: 'Invalid event ID' });

  try {
    const event = await Event.findById(id).populate(
      'resources.userID',
      'firstName lastName profilePic',
    );
    if (!event) {
      return res.status(404).json({ error: 'Event not found' });
    }
    res
      .set('Cache-Control', 'private, no-store')
      .json(formatEvent(event, req.communityPortalUserId));
  } catch (error) {
    res.status(500).json({
      error: 'Failed to fetch event',
      details: error.message,
    });
  }
};

const getEventLocations = async (req, res) => {
  try {
    const locations = await Event.distinct('location', { isActive: true });
    res.json({ locations: locations.sort() });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch locations', details: error.message });
  }
};

const getEventTypes = async (req, res) => {
  try {
    const types = await Event.distinct('type', { isActive: true });
    res.json({ types: types.sort() });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch event types', details: error.message });
  }
};

const createEvent = async (req, res) => {
  try {
    const newEvent = new Event(req.body);
    const savedEvent = await newEvent.save();
    res.status(201).json(savedEvent);
  } catch (error) {
    res.status(500).json({
      error: 'Failed to create event',
      details: error.message,
    });
  }
};

const handleRegistrationChange = (action, failureMessage, onSuccess) => async (req, res) => {
  const eventId = req.params.id ?? req.params.eventId;
  const userId = req.communityPortalUserId;
  try {
    const { event, promotedCount } = await action(eventId, userId, req.body);
    const formatted = formatEvent(event, userId);
    return res.json(onSuccess ? onSuccess(formatted, promotedCount) : formatted);
  } catch (error) {
    if (error.status) {
      const key = error.useMessage ? 'message' : 'error';
      return res.status(error.status).json({ [key]: error.message });
    }
    return res.status(500).json({ error: failureMessage });
  }
};

const registerForEvent = handleRegistrationChange(register, 'Failed to register for event');
const unregisterFromEvent = handleRegistrationChange(
  cancelRegistration,
  'Failed to unregister from event',
);
const leaveEvent = handleRegistrationChange(
  cancelRegistration,
  'Failed to leave event',
  (event, promotedCount) => ({ message: 'Left event successfully', promotedCount, event }),
);
const joinWaitlist = handleRegistrationChange(
  addToWaitlist,
  'Failed to join waitlist',
  (event) => ({ message: 'Added to waitlist', position: event.userWaitlistPosition, event }),
);
const leaveWaitlist = handleRegistrationChange(
  removeFromWaitlist,
  'Failed to leave waitlist',
  (event) => ({ message: 'Removed from waitlist', event }),
);

module.exports = {
  getEvents,
  getEventById,
  getEventLocations,
  getEventTypes,
  createEvent,
  registerForEvent,
  unregisterFromEvent,
  joinWaitlist,
  leaveEvent,
  leaveWaitlist,
};
