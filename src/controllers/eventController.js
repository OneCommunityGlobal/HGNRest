const mongoose = require('mongoose');
const Event = require('../models/event');
const User = require('../models/userProfile');
const {
  getRequestor,
  canManageEvent,
  canManageEventResource,
} = require('../utilities/communityEventAuthorization');

const updateEventStatus = (event) => {
  if (event.currentAttendees === 0) return 'New';
  if (event.currentAttendees <= event.attendeesThreshold) return 'Need attendees';
  if (event.currentAttendees >= event.maxAttendees) return 'Full';
  if (event.currentAttendees >= event.attendeesThreshold) return 'Filling Fast';
  return event.status;
};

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
  event.status = updateEventStatus(event);

  const eventObj = event.toObject();
  const waitlist = Array.isArray(event.waitlist) ? event.waitlist : [];

  eventObj.waitlistCount = waitlist.length;
  eventObj.waitlistEnabled = event.currentAttendees >= event.maxAttendees;

  if (userId) {
    const index = waitlist.findIndex((entry) => entry.userId?.toString() === userId.toString());

    eventObj.userWaitlistPosition = index !== -1 ? index + 1 : null;
  }

  return eventObj;
}

const getEvents = async function (req, res) {
  try {
    const { page, limit, type, location, sortBy, sortOrder = 'asc' } = req.query;

    validateQuery({ type, location, sortBy });

    const safeQuery = buildSafeQuery(location, type);
    const totalEvents = await Event.countDocuments(safeQuery);
    const { pageNumber, limitNumber, skip } = getPagination(page, limit, totalEvents);

    const events = await Event.find(safeQuery)
      .populate('resources.userID')
      .sort(sortBy ? { [sortBy]: sortOrder === 'desc' ? -1 : 1 } : {})
      .skip(skip)
      .limit(limitNumber);

    const formattedEvents = events.map((event) => formatEvent(event, safeQuery.userId));

    res.json({
      events: formattedEvents,
      pagination: {
        total: totalEvents,
        totalPages: Math.ceil(totalEvents / limitNumber),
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

  try {
    const event = await Event.findById(id).populate('resources.userID');
    if (!event) {
      return res.status(404).json({ error: 'Event not found' });
    }
    event.status = updateEventStatus(event);

    res.json(event);
  } catch (error) {
    res.status(500).json({
      error: 'Failed to fetch event',
      details: error.message,
    });
  }
};

const autoPromoteFromWaitlist = (event) => {
  const promotedUsers = [];

  while (event.currentAttendees < event.maxAttendees && event.waitlist.length > 0) {
    const nextEntry = event.waitlist.shift();
    if (nextEntry?.userId) {
      event.currentAttendees += 1;
      promotedUsers.push(nextEntry.userId);
    }
  }

  return promotedUsers;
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

// Fields an event manager may change through PUT /events/:id. Ownership (createdBy),
// registrations (`resources`), attendee counts, the waitlist and managed resources (their own
// routes) are never taken from this body.
const EDITABLE_EVENT_FIELDS = [
  'title',
  'type',
  'location',
  'startTime',
  'endTime',
  'date',
  'description',
  'organizer',
  'organizerLogo',
  'coverImage',
  'maxAttendees',
  'isActive',
];

// Managed-resource fields: event managers may set all of them (including the assignment);
// the assigned Resource Manager may only update the item's state, not rename or reassign it.
const MANAGER_RESOURCE_FIELDS = ['name', 'type', 'quantity', 'status', 'notes', 'managedBy'];
const ASSIGNEE_RESOURCE_FIELDS = ['quantity', 'status', 'notes'];

const pickFields = (source, fields) =>
  fields.reduce((picked, field) => {
    if (source && Object.prototype.hasOwnProperty.call(source, field)) {
      picked[field] = source[field];
    }
    return picked;
  }, {});

// Fields a client may set when creating an event. Ownership (createdBy), attendee counts, the
// waitlist, registrations and managed resources are server-controlled.
const CREATABLE_EVENT_FIELDS = [...EDITABLE_EVENT_FIELDS, 'status'];

const createEvent = async (req, res) => {
  try {
    const requestor = getRequestor(req);
    const eventData = pickFields(req.body, CREATABLE_EVENT_FIELDS);
    const newEvent = new Event({ ...eventData, createdBy: requestor?.requestorId });
    const savedEvent = await newEvent.save();
    res.status(201).json(savedEvent);
  } catch (error) {
    res.status(500).json({
      error: 'Failed to create event',
      details: error.message,
    });
  }
};

// PUT /events/:id — the route's requireEventManager middleware has already loaded the event into
// req.communityEvent and confirmed the requestor organizes it (or manages all events).
const updateEvent = async (req, res) => {
  try {
    const event = req.communityEvent;
    const updates = pickFields(req.body, EDITABLE_EVENT_FIELDS);
    if (updates.maxAttendees !== undefined) {
      const maxAttendees = Number(updates.maxAttendees);
      const currentAttendees = event.currentAttendees || 0;
      if (Number.isFinite(maxAttendees) && maxAttendees < currentAttendees) {
        return res.status(400).json({
          error: `maxAttendees cannot be less than the ${currentAttendees} attendee(s) already registered`,
        });
      }
    }
    Object.assign(event, updates);
    const savedEvent = await event.save();
    return res.status(200).json(savedEvent);
  } catch (error) {
    if (error.name === 'ValidationError' || error.name === 'CastError') {
      return res.status(400).json({ error: 'Invalid event data', details: error.message });
    }
    return res.status(500).json({ error: 'Failed to update event', details: error.message });
  }
};

const sendResourceError = (res, error, action) => {
  if (error.name === 'ValidationError' || error.name === 'CastError') {
    return res.status(400).json({ error: 'Invalid resource data', details: error.message });
  }
  return res.status(500).json({ error: `Failed to ${action} resource`, details: error.message });
};

const isValidAssignee = (value) =>
  value === null || value === '' || mongoose.Types.ObjectId.isValid(value);

// POST /events/:id/managed-resources — guarded by requireEventManager('id').
const addManagedResource = async (req, res) => {
  try {
    const fields = pickFields(req.body, MANAGER_RESOURCE_FIELDS);
    if (!fields.name || typeof fields.name !== 'string' || !fields.name.trim()) {
      return res.status(400).json({ error: 'name is required' });
    }
    if (fields.managedBy !== undefined && !isValidAssignee(fields.managedBy)) {
      return res.status(400).json({ error: 'managedBy must be a user id' });
    }
    if (fields.managedBy === '') fields.managedBy = null;
    const event = req.communityEvent;
    event.managedResources.push(fields);
    await event.save();
    return res.status(201).json(event.managedResources[event.managedResources.length - 1]);
  } catch (error) {
    return sendResourceError(res, error, 'add');
  }
};

// PUT /events/:id/managed-resources/:resourceId — event managers (any field), or the Resource
// Manager the item is assigned to (state fields only). Everyone else gets 403, including
// Resource Managers of other items or other events.
const updateManagedResource = async (req, res) => {
  try {
    const { id, resourceId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id) || !mongoose.Types.ObjectId.isValid(resourceId)) {
      return res.status(400).json({ error: 'Invalid event or resource id' });
    }
    const event = await Event.findById(id);
    if (!event) {
      return res.status(404).json({ error: 'Event not found' });
    }
    const resource = event.managedResources.id(resourceId);
    if (!resource) {
      return res.status(404).json({ error: 'Resource not found on this event' });
    }
    const requestor = getRequestor(req);
    let allowedFields = null;
    if (await canManageEvent(requestor, event)) {
      allowedFields = MANAGER_RESOURCE_FIELDS;
    } else if (await canManageEventResource(requestor, event, resource)) {
      allowedFields = ASSIGNEE_RESOURCE_FIELDS;
    }
    if (!allowedFields) {
      return res.status(403).json({ error: 'You can only manage resources assigned to you' });
    }
    const updates = pickFields(req.body, allowedFields);
    if (updates.managedBy !== undefined && !isValidAssignee(updates.managedBy)) {
      return res.status(400).json({ error: 'managedBy must be a user id' });
    }
    if (updates.managedBy === '') updates.managedBy = null;
    Object.assign(resource, updates);
    await event.save();
    return res.status(200).json(resource);
  } catch (error) {
    return sendResourceError(res, error, 'update');
  }
};

// DELETE /events/:id/managed-resources/:resourceId — guarded by requireEventManager('id').
const removeManagedResource = async (req, res) => {
  try {
    const { resourceId } = req.params;
    const event = req.communityEvent;
    const resource = mongoose.Types.ObjectId.isValid(resourceId)
      ? event.managedResources.id(resourceId)
      : null;
    if (!resource) {
      return res.status(404).json({ error: 'Resource not found on this event' });
    }
    event.managedResources.pull(resource._id);
    await event.save();
    return res.status(200).json({ message: 'Resource removed' });
  } catch (error) {
    return sendResourceError(res, error, 'remove');
  }
};

const registerForEvent = async (req, res) => {
  const { id } = req.params;
  const { name, userId, profilePic, location } = req.body;

  if (!name || !userId) {
    return res.status(400).json({ error: 'name and userID are required' });
  }

  try {
    const event = await Event.findById(id);
    if (!event) {
      return res.status(404).json({ error: 'Event not found' });
    }
    if (!event.isActive) {
      return res.status(400).json({ error: 'Event is no longer active' });
    }
    if (event.currentAttendees >= event.maxAttendees) {
      return res.status(400).json({ error: 'Event is full' });
    }

    const alreadyRegistered = event.resources.some((r) => r.userID?.toString() === userId);
    if (alreadyRegistered) {
      return res.status(409).json({ error: 'User is already registered for this event' });
    }

    const newAttendees = event.currentAttendees + 1;
    const newStatus = updateEventStatus({ ...event.toObject(), currentAttendees: newAttendees });

    const updatedEvent = await Event.findByIdAndUpdate(
      id,
      {
        $push: { resources: { name, userID: userId, profilePic, location } },
        $inc: { currentAttendees: 1 },
        $set: { status: newStatus },
      },
      { new: true },
    );
    res.status(200).json(updatedEvent);
  } catch (error) {
    res.status(500).json({ error: 'Failed to register for event', details: error.message });
  }
};

const unregisterFromEvent = async (req, res) => {
  const { id, userId } = req.params;

  try {
    const event = await Event.findById(id);
    if (!event) {
      return res.status(404).json({ error: 'Event not found' });
    }

    const registrantIndex = event.resources.findIndex((r) => r.userID?.toString() === userId);
    if (registrantIndex === -1) {
      return res.status(404).json({ error: 'User is not registered for this event' });
    }

    event.resources.splice(registrantIndex, 1);
    event.currentAttendees -= 1;
    event.status = updateEventStatus(event);

    const updatedEvent = await event.save();
    res.status(200).json(updatedEvent);
  } catch (error) {
    res.status(500).json({ error: 'Failed to unregister from event', details: error.message });
  }
};

const joinWaitlist = async (req, res) => {
  try {
    const { eventId } = req.params;
    const { userId } = req.body;

    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      return res.status(400).json({ error: 'Invalid userId' });
    }

    const event = await Event.findById(eventId);

    if (!event) return res.status(404).json({ error: 'Event not found' });

    const alreadyJoined = event.waitlist.some(
      (entry) => entry.userId?.toString() === userId.toString(),
    );

    if (alreadyJoined) {
      return res.status(400).json({ message: 'Already in waitlist' });
    }

    const position = event.waitlist.length + 1;

    event.waitlist.push({ userId: new mongoose.Types.ObjectId(userId) });

    await event.save({ validateBeforeSave: false });

    res.json({
      message: 'Added to waitlist',
      position,
    });
  } catch (error) {
    res.status(500).json({
      error: 'Failed to join waitlist',
      details: error.message,
    });
  }
};

const sendWaitlistNotification = async (user, event) => {
  // TODO: Integrate with real notification service (email/queue)
};

const leaveEvent = async (req, res) => {
  try {
    const { eventId } = req.params;

    const event = await Event.findById(eventId);

    if (!event) return res.status(404).json({ error: 'Event not found' });

    if (event.currentAttendees === 0) {
      return res.status(400).json({ error: 'No attendees to remove' });
    }
    event.currentAttendees -= 1;

    const promotedUsers = autoPromoteFromWaitlist(event);
    event.markModified('waitlist');
    await event.save({ validateBeforeSave: false });

    for (const userId of promotedUsers) {
      try {
        const user = await User.findById(userId);
        await sendWaitlistNotification(user, event);
      } catch (err) {
        console.error('Notification error:', err);
      }
    }

    res.json({
      message: 'Left event successfully',
      promotedCount: promotedUsers.length,
    });
  } catch (error) {
    res.status(500).json({
      error: 'Failed to leave event',
      details: error.message,
    });
  }
};

const leaveWaitlist = async (req, res) => {
  try {
    const { eventId } = req.params;
    const { userId } = req.body;

    const event = await Event.findById(eventId);

    if (!event) return res.status(404).json({ error: 'Event not found' });

    const isInWaitlist = event.waitlist.some((entry) => entry.userId.toString() === userId);

    if (!isInWaitlist) {
      return res.status(400).json({ error: 'User not in waitlist' });
    }

    event.waitlist = event.waitlist.filter((entry) => entry.userId.toString() !== userId);

    await event.save({ validateBeforeSave: false });

    res.json({ message: 'Removed from waitlist' });
  } catch (error) {
    res.status(500).json({
      error: 'Failed to leave waitlist',
      details: error.message,
    });
  }
};

module.exports = {
  getEvents,
  getEventById,
  getEventLocations,
  getEventTypes,
  createEvent,
  updateEvent,
  addManagedResource,
  updateManagedResource,
  removeManagedResource,
  registerForEvent,
  unregisterFromEvent,
  joinWaitlist,
  leaveEvent,
  leaveWaitlist,
};
