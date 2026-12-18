jest.mock('../models/event', () => {
  const Event = jest.fn();
  ['find', 'findById', 'findByIdAndUpdate', 'countDocuments', 'distinct'].forEach((method) => {
    Event[method] = jest.fn();
  });
  return Event;
});
jest.mock('../models/userProfile', () => ({ findById: jest.fn() }));

const mongoose = require('mongoose');
const Event = require('../models/event');
const User = require('../models/userProfile');
const controller = require('./eventController');

const self = '507f1f77bcf86cd799439011';
const other = '507f1f77bcf86cd799439012';
const failure = new Error('database unavailable');
let res;
let event;
let query;
const req = (overrides = {}) => ({
  params: { id: 'event-id', eventId: 'event-id', userId: self },
  body: { name: 'Fixture attendee', userId: self },
  query: {},
  ...overrides,
});
const response = (status, body) => {
  if (status !== 200) expect(res.status).toHaveBeenCalledWith(status);
  expect(res.json).toHaveBeenCalledWith(body);
};

beforeEach(() => {
  jest.resetAllMocks();
  res = { status: jest.fn().mockReturnThis(), json: jest.fn(), send: jest.fn() };
  event = {
    title: 'Fixture event',
    currentAttendees: 1,
    maxAttendees: 4,
    attendeesThreshold: 3,
    status: 'New',
    isActive: true,
    resources: [{ userID: new mongoose.Types.ObjectId(other), name: 'Existing attendee' }],
    waitlist: [],
    markModified: jest.fn(),
    save: jest.fn(),
    toObject() {
      return {
        title: this.title,
        status: this.status,
        currentAttendees: this.currentAttendees,
        maxAttendees: this.maxAttendees,
        attendeesThreshold: this.attendeesThreshold,
        waitlist: this.waitlist,
      };
    },
  };
  event.save.mockResolvedValue(event);
  query = {
    populate: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockResolvedValue([event]),
  };
  Event.countDocuments.mockResolvedValue(1);
  Event.find.mockReturnValue(query);
  Event.findById.mockResolvedValue(event);
  Event.findByIdAndUpdate.mockResolvedValue({ saved: true });
  Event.mockImplementation(() => event);
});

describe('event listing and details', () => {
  test.each([
    [{}, { isActive: true }],
    [{ type: 'Workshop' }, { isActive: true, type: 'Workshop' }],
    [{ type: 'Meeting' }, { isActive: true, type: 'Meeting' }],
    [{ type: 'Webinar' }, { isActive: true, type: 'Webinar' }],
    [{ type: 'Social Gathering' }, { isActive: true, type: 'Social Gathering' }],
    [{ location: 'Virtual' }, { isActive: true, location: 'Virtual' }],
    [{ location: 'In person' }, { isActive: true, location: 'In person' }],
    [{ location: 'TBD' }, { isActive: true, location: 'TBD' }],
  ])('restricts listing to active events with filters %j', async (input, filter) => {
    await controller.getEvents(req({ query: input }), res);
    expect(Event.countDocuments).toHaveBeenCalledWith(filter);
    expect(Event.find).toHaveBeenCalledWith(filter);
    expect(query.populate).toHaveBeenCalledWith('resources.userID');
    expect(res.json.mock.calls[0][0]).toMatchObject({
      events: [{ title: 'Fixture event', waitlistCount: 0, waitlistEnabled: false }],
      pagination: { total: 1, currentPage: 1, limit: 1, totalPages: 1 },
    });
  });

  test.each([
    [{ type: { $ne: 'Workshop' } }, 'Invalid Type of Event.'],
    [{ location: 'invalid' }, 'Invalid Location for the Event.'],
    [{ sortBy: 'password' }, 'Invalid Sort Field.'],
  ])('rejects invalid query %j before accessing the database', async (input, message) => {
    await controller.getEvents(req({ query: input }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.send).toHaveBeenCalledWith(message);
    expect(Event.find).not.toHaveBeenCalled();
    expect(Event.countDocuments).not.toHaveBeenCalled();
  });

  test.each([
    [{ page: '2', limit: '2', sortBy: 'date', sortOrder: 'desc' }, 2, 2, 2, { date: -1 }],
    [{ page: '-3', limit: '-2', sortBy: 'title' }, 1, 1, 0, { title: 1 }],
    [{ page: '2' }, 1, 5, 0, {}],
  ])('applies pagination and sorting for %j', async (input, page, limit, skip, sort) => {
    Event.countDocuments.mockResolvedValue(5);
    await controller.getEvents(req({ query: input }), res);
    expect(query.sort).toHaveBeenCalledWith(sort);
    expect(query.skip).toHaveBeenCalledWith(skip);
    expect(query.limit).toHaveBeenCalledWith(limit);
    expect(res.json.mock.calls[0][0].pagination).toEqual({
      total: 5,
      currentPage: page,
      limit,
      totalPages: Math.ceil(5 / limit),
    });
  });

  test.each([
    [0, 3, 'New'],
    [3, 3, 'Need attendees'],
    [4, 3, 'Full'],
    [2, 1, 'Filling Fast'],
    [1, undefined, 'Legacy status'],
  ])('formats attendee count %s and threshold %s as %s', async (count, threshold, status) => {
    Object.assign(event, {
      currentAttendees: count,
      attendeesThreshold: threshold,
      status: 'Legacy status',
    });
    event.waitlist = [{ userId: self }, { userId: other }];
    await controller.getEvents(req(), res);
    expect(res.json.mock.calls[0][0].events[0]).toMatchObject({
      status,
      waitlistCount: 2,
      waitlistEnabled: count >= 4,
    });
  });

  test('handles a legacy document without an array waitlist', async () => {
    event.waitlist = null;
    await controller.getEvents(req(), res);
    expect(res.json.mock.calls[0][0].events[0].waitlistCount).toBe(0);
  });

  test('returns a populated event without saving a computed status', async () => {
    Event.findById.mockReturnValue({ populate: jest.fn().mockResolvedValue(event) });
    await controller.getEventById(req(), res);
    response(200, event);
    expect(event.status).toBe('Need attendees');
    expect(event.save).not.toHaveBeenCalled();
  });

  test('reports a missing event detail', async () => {
    Event.findById.mockReturnValue({ populate: jest.fn().mockResolvedValue(null) });
    await controller.getEventById(req(), res);
    response(404, { error: 'Event not found' });
  });

  test.each([
    ['getEventLocations', 'location', 'locations', ['Virtual', 'TBD', 'In person']],
    ['getEventTypes', 'type', 'types', ['Webinar', 'Meeting', 'Workshop']],
  ])('%s returns sorted distinct values for active events', async (handler, field, key, values) => {
    Event.distinct.mockResolvedValue([...values]);
    await controller[handler](req(), res);
    expect(Event.distinct).toHaveBeenCalledWith(field, { isActive: true });
    response(200, { [key]: [...values].sort() });
  });
});

describe('event creation and registration', () => {
  test('saves a new event and returns the stored result', async () => {
    await controller.createEvent(req(), res);
    expect(Event).toHaveBeenCalledWith({ name: 'Fixture attendee', userId: self });
    expect(event.save).toHaveBeenCalledTimes(1);
    response(201, event);
  });

  test.each([{ userId: self }, { name: 'Fixture attendee' }])(
    'rejects missing registration fields %j',
    async (body) => {
      await controller.registerForEvent(req({ body }), res);
      response(400, { error: 'name and userID are required' });
      expect(Event.findById).not.toHaveBeenCalled();
    },
  );

  test.each([
    [null, 404, 'Event not found'],
    [{ isActive: false }, 400, 'Event is no longer active'],
    [{ currentAttendees: 4 }, 400, 'Event is full'],
    [
      { resources: [{ userID: new mongoose.Types.ObjectId(self) }] },
      409,
      'User is already registered for this event',
    ],
  ])('rejects registration for %j without an update', async (overrides, status, error) => {
    Event.findById.mockResolvedValue(overrides === null ? null : Object.assign(event, overrides));
    await controller.registerForEvent(req(), res);
    response(status, { error });
    expect(Event.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  test('adds a registrant, increments attendance and derives the new full status', async () => {
    event.currentAttendees = 3;
    event.resources.push({ name: 'Legacy participant without ID' });
    await controller.registerForEvent(
      req({
        body: {
          name: 'Fixture attendee',
          userId: self,
          profilePic: 'fixture.png',
          location: 'Virtual',
        },
      }),
      res,
    );
    expect(Event.findByIdAndUpdate).toHaveBeenCalledWith(
      'event-id',
      {
        $push: {
          resources: {
            name: 'Fixture attendee',
            userID: self,
            profilePic: 'fixture.png',
            location: 'Virtual',
          },
        },
        $inc: { currentAttendees: 1 },
        $set: { status: 'Full' },
      },
      { new: true },
    );
    response(200, { saved: true });
  });

  test('unregisters only the matching attendee and persists count and status', async () => {
    event.resources.push({ userID: new mongoose.Types.ObjectId(self), name: 'Fixture attendee' });
    event.currentAttendees = 2;
    await controller.unregisterFromEvent(req(), res);
    expect(event.resources.map((r) => r.userID.toString())).toEqual([other]);
    expect(event.currentAttendees).toBe(1);
    expect(event.status).toBe('Need attendees');
    expect(event.save).toHaveBeenCalledTimes(1);
    response(200, event);
  });

  test('does not change an event when the attendee is absent', async () => {
    event.resources.push({ name: 'Legacy participant without ID' });
    await controller.unregisterFromEvent(req(), res);
    response(404, { error: 'User is not registered for this event' });
    expect(event.currentAttendees).toBe(1);
    expect(event.save).not.toHaveBeenCalled();
  });
});

describe('waitlist and departure', () => {
  test.each([undefined, '', 'not-an-id'])(
    'rejects invalid waitlist identity %s',
    async (userId) => {
      await controller.joinWaitlist(req({ body: { userId } }), res);
      response(400, { error: 'Invalid userId' });
      expect(Event.findById).not.toHaveBeenCalled();
    },
  );

  test('appends a waitlist member and returns their FIFO position', async () => {
    event.waitlist = [{ userId: new mongoose.Types.ObjectId(other) }, {}];
    await controller.joinWaitlist(req(), res);
    expect(event.waitlist.map((entry) => entry.userId?.toString())).toEqual([
      other,
      undefined,
      self,
    ]);
    expect(event.save).toHaveBeenCalledWith({ validateBeforeSave: false });
    response(200, { message: 'Added to waitlist', position: 3 });
  });

  test('rejects duplicate waitlist membership without saving', async () => {
    event.waitlist = [{ userId: new mongoose.Types.ObjectId(self) }];
    await controller.joinWaitlist(req(), res);
    response(400, { message: 'Already in waitlist' });
    expect(event.save).not.toHaveBeenCalled();
  });

  test('removes only the requested waitlist member and preserves FIFO order', async () => {
    event.waitlist = [self, other].map((id) => ({ userId: new mongoose.Types.ObjectId(id) }));
    await controller.leaveWaitlist(req(), res);
    expect(event.waitlist.map((entry) => entry.userId.toString())).toEqual([other]);
    expect(event.save).toHaveBeenCalledWith({ validateBeforeSave: false });
    response(200, { message: 'Removed from waitlist' });
  });

  test('does not save when the requested member is not in the waitlist', async () => {
    await controller.leaveWaitlist(req(), res);
    response(400, { error: 'User not in waitlist' });
    expect(event.save).not.toHaveBeenCalled();
  });

  test('does not decrement an empty event', async () => {
    event.currentAttendees = 0;
    await controller.leaveEvent(req(), res);
    response(400, { error: 'No attendees to remove' });
    expect(event.save).not.toHaveBeenCalled();
  });

  test('saves a departure when there is no waitlist', async () => {
    await controller.leaveEvent(req(), res);
    expect(event.currentAttendees).toBe(0);
    expect(event.markModified).toHaveBeenCalledWith('waitlist');
    response(200, { message: 'Left event successfully', promotedCount: 0 });
  });

  test('promotes FIFO entries up to capacity, skipping legacy entries with no identity', async () => {
    event.currentAttendees = 3;
    event.waitlist = [null, {}, { userId: self }, { userId: other }, { userId: 'remaining' }];
    User.findById.mockResolvedValue({ firstName: 'Fixture' });
    await controller.leaveEvent(req(), res);
    expect(event.currentAttendees).toBe(4);
    expect(event.waitlist).toEqual([{ userId: 'remaining' }]);
    expect(User.findById.mock.calls).toEqual([[self], [other]]);
    response(200, { message: 'Left event successfully', promotedCount: 2 });
  });

  test('continues after a promoted-user lookup failure without undoing the saved departure', async () => {
    event.currentAttendees = 4;
    event.waitlist = [{ userId: self }, { userId: other }];
    User.findById.mockRejectedValue(failure);
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await controller.leaveEvent(req(), res);
      expect(log).toHaveBeenCalledWith('Notification error:', failure);
      expect(event.save).toHaveBeenCalledTimes(1);
      expect(event.waitlist).toEqual([{ userId: other }]);
      response(200, { message: 'Left event successfully', promotedCount: 1 });
    } finally {
      log.mockRestore();
    }
  });
});

describe('missing events and database failures', () => {
  test.each(['unregisterFromEvent', 'joinWaitlist', 'leaveEvent', 'leaveWaitlist'])(
    '%s returns 404 before saving a missing event',
    async (handler) => {
      Event.findById.mockResolvedValue(null);
      await controller[handler](req(), res);
      response(404, { error: 'Event not found' });
      expect(event.save).not.toHaveBeenCalled();
    },
  );

  test.each([
    ['getEvents', 'Failed to fetch events'],
    ['getEventById', 'Failed to fetch event'],
    ['getEventLocations', 'Failed to fetch locations'],
    ['getEventTypes', 'Failed to fetch event types'],
    ['createEvent', 'Failed to create event'],
    ['registerForEvent', 'Failed to register for event'],
    ['unregisterFromEvent', 'Failed to unregister from event'],
    ['joinWaitlist', 'Failed to join waitlist'],
    ['leaveEvent', 'Failed to leave event'],
    ['leaveWaitlist', 'Failed to leave waitlist'],
  ])('%s returns its error contract on a database failure', async (handler, error) => {
    Event.countDocuments.mockRejectedValue(failure);
    Event.distinct.mockRejectedValue(failure);
    if (handler === 'getEventById') {
      Event.findById.mockReturnValue({ populate: jest.fn().mockRejectedValue(failure) });
    } else {
      Event.findById.mockRejectedValue(failure);
    }
    event.save.mockRejectedValue(failure);
    await controller[handler](req(), res);
    response(500, { error, details: 'database unavailable' });
  });

  test.each(['joinWaitlist', 'leaveEvent', 'leaveWaitlist', 'unregisterFromEvent'])(
    '%s reports a save failure rather than a success',
    async (handler) => {
      event.resources = [{ userID: new mongoose.Types.ObjectId(self) }];
      event.waitlist =
        handler === 'joinWaitlist' ? [] : [{ userId: new mongoose.Types.ObjectId(self) }];
      event.save.mockRejectedValue(failure);
      await controller[handler](req(), res);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json.mock.calls[0][0].details).toBe('database unavailable');
    },
  );

  test('reports a registration update failure', async () => {
    Event.findByIdAndUpdate.mockRejectedValue(failure);
    await controller.registerForEvent(req(), res);
    response(500, { error: 'Failed to register for event', details: 'database unavailable' });
  });

  test('reports a listing query failure after counting', async () => {
    query.limit.mockRejectedValue(failure);
    await controller.getEvents(req(), res);
    response(500, { error: 'Failed to fetch events', details: 'database unavailable' });
  });
});
