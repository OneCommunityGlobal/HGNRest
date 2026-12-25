const createController = require('../calendarController');

const response = () => ({ status: jest.fn().mockReturnThis(), send: jest.fn() });
const query = (extra = {}) => ({ month: '2', year: '2028', ...extra });
const eventInput = (extra = {}) => ({
  title: 'Plant seedlings',
  module: 'garden',
  event_type: 'planting',
  scheduled_date: '2028-02-10T12:00:00.000Z',
  description: 'Spring planting',
  assigned_to: 'test-user',
  related_item: 'seedling-1',
  status: 'scheduled',
  ...extra,
});

let CalendarEvent;
let ProcessingProject;
let calendarSort;
let processingSort;
let save;
let controller;

beforeEach(() => {
  save = jest.fn().mockResolvedValue(undefined);
  CalendarEvent = jest.fn().mockImplementation((data) => ({ ...data, save }));
  calendarSort = jest.fn().mockResolvedValue([]);
  processingSort = jest.fn().mockResolvedValue([]);
  CalendarEvent.find = jest.fn().mockReturnValue({ sort: calendarSort });
  CalendarEvent.findById = jest.fn().mockResolvedValue({ _id: 'event-1' });
  CalendarEvent.findByIdAndDelete = jest.fn().mockResolvedValue({ _id: 'event-1' });
  ProcessingProject = { find: jest.fn().mockReturnValue({ sort: processingSort }) };
  controller = createController(CalendarEvent, ProcessingProject);
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('Calendar event retrieval: validation and query construction', () => {
  test.each(['month', 'year'])(
    'rejects a missing %s before querying either collection',
    async (field) => {
      const params = query();
      delete params[field];
      const res = response();
      await controller.getCalendarEvents({ query: params }, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith({
        error: 'Month and year query parameters are required.',
      });
      expect(CalendarEvent.find).not.toHaveBeenCalled();
      expect(ProcessingProject.find).not.toHaveBeenCalled();
    },
  );
  test.each([{ month: '0' }, { month: '13' }, { month: 'not-a-month' }, { year: 'not-a-year' }])(
    'rejects an invalid numeric query %j without a database read',
    async (overrides) => {
      const res = response();
      await controller.getCalendarEvents({ query: query(overrides) }, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith({ error: 'Invalid month or year value.' });
      expect(CalendarEvent.find).not.toHaveBeenCalled();
      expect(ProcessingProject.find).not.toHaveBeenCalled();
    },
  );
  test.each(['unknown', 'Garden', { $ne: 'garden' }, ['garden', 'orchard']])(
    'rejects a non-whitelisted module %j before querying',
    async (module) => {
      const res = response();
      await controller.getCalendarEvents({ query: query({ module }) }, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith({
        error: 'Invalid module. Must be one of: garden, orchard, animals, kitchen',
      });
      expect(CalendarEvent.find).not.toHaveBeenCalled();
      expect(ProcessingProject.find).not.toHaveBeenCalled();
    },
  );
  test.each(['garden', 'orchard', 'animals'])(
    'queries only calendar events for module %s and requests ascending dates',
    async (module) => {
      const events = [{ _id: 'calendar-1', module }];
      calendarSort.mockResolvedValue(events);
      const res = response();
      await controller.getCalendarEvents({ query: query({ module }) }, res);
      expect(CalendarEvent.find).toHaveBeenCalledWith({
        module,
        scheduled_date: {
          $gte: new Date(2028, 1, 1),
          $lte: new Date(2028, 1, 29, 23, 59, 59, 999),
        },
      });
      expect(calendarSort).toHaveBeenCalledWith({ scheduled_date: 1 });
      expect(ProcessingProject.find).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith({ events });
    },
  );
  test('does not spread arbitrary query fields into the database filter', async () => {
    const res = response();
    await controller.getCalendarEvents(
      {
        query: query({
          module: 'garden',
          status: { $ne: 'deleted' },
          $where: 'untrusted',
          scheduled_date: { $lt: '1900-01-01' },
        }),
      },
      res,
    );
    expect(CalendarEvent.find).toHaveBeenCalledWith({
      module: 'garden',
      scheduled_date: { $gte: new Date(2028, 1, 1), $lte: new Date(2028, 1, 29, 23, 59, 59, 999) },
    });
  });
});

describe('Calendar event retrieval: result mapping and failures', () => {
  test('maps kitchen processing projects into calendar fields without querying CalendarEvent', async () => {
    const project = {
      _id: 'processing-1',
      item_name: 'Tomatoes',
      process_name: 'Canning',
      scheduled_date: new Date('2028-02-12T12:00:00Z'),
      privateValue: 'omit',
    };
    processingSort.mockResolvedValue([project]);
    const res = response();
    await controller.getCalendarEvents({ query: query({ module: 'kitchen' }) }, res);
    expect(ProcessingProject.find).toHaveBeenCalledWith({
      scheduled_date: { $gte: new Date(2028, 1, 1), $lte: new Date(2028, 1, 29, 23, 59, 59, 999) },
    });
    expect(processingSort).toHaveBeenCalledWith({ scheduled_date: 1 });
    expect(CalendarEvent.find).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith({
      events: [
        {
          _id: 'processing-1',
          title: 'Tomatoes',
          module: 'kitchen',
          event_type: 'Canning',
          scheduled_date: project.scheduled_date,
          description: '',
          assigned_to: '',
          related_item: 'Tomatoes',
          status: 'scheduled',
        },
      ],
    });
  });
  test('combines both collections, normalizes kitchen entries and sorts the combined result', async () => {
    const early = {
      _id: 'early',
      title: 'Planting',
      module: 'garden',
      scheduled_date: new Date('2028-02-01T12:00:00Z'),
    };
    const late = {
      _id: 'late',
      title: 'Pruning',
      module: 'orchard',
      scheduled_date: new Date('2028-02-20T12:00:00Z'),
    };
    calendarSort.mockResolvedValue([late, early]);
    processingSort.mockResolvedValue([
      {
        _id: 'middle',
        item_name: 'Apples',
        process_name: 'Drying',
        scheduled_date: new Date('2028-02-10T12:00:00Z'),
      },
    ]);
    const res = response();
    await controller.getCalendarEvents({ query: query() }, res);
    expect(CalendarEvent.find).toHaveBeenCalledWith({
      scheduled_date: { $gte: new Date(2028, 1, 1), $lte: new Date(2028, 1, 29, 23, 59, 59, 999) },
    });
    expect(ProcessingProject.find).toHaveBeenCalledWith(CalendarEvent.find.mock.calls[0][0]);
    expect(calendarSort).toHaveBeenCalledWith({ scheduled_date: 1 });
    expect(processingSort).toHaveBeenCalledWith({ scheduled_date: 1 });
    const { events } = res.send.mock.calls[0][0];
    expect(events.map((event) => event._id)).toEqual(['early', 'middle', 'late']);
    expect(events[0]).toBe(early);
    expect(events[1]).toEqual({
      _id: 'middle',
      title: 'Apples',
      module: 'kitchen',
      event_type: 'Drying',
      scheduled_date: new Date('2028-02-10T12:00:00Z'),
      description: '',
      assigned_to: '',
      related_item: 'Apples',
      status: 'scheduled',
    });
    expect(events[2]).toBe(late);
    expect(res.status).toHaveBeenCalledWith(200);
  });
  test('returns an empty events array when both collections are empty', async () => {
    const res = response();
    await controller.getCalendarEvents({ query: query() }, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith({ events: [] });
  });
  test.each(['calendar', 'processing'])(
    'returns a generic 500 when the %s collection read fails',
    async (collection) => {
      const error = new Error('database details should not leak');
      if (collection === 'calendar') calendarSort.mockRejectedValue(error);
      else processingSort.mockRejectedValue(error);
      const res = response();
      await controller.getCalendarEvents({ query: query() }, res);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith({ error: 'Internal Server Error' });
      expect(console.error).toHaveBeenCalledWith('Error fetching calendar events:', error);
    },
  );
});

describe('Calendar event creation', () => {
  test.each(['title', 'module', 'event_type', 'scheduled_date'])(
    'rejects missing %s without constructing or saving an event',
    async (field) => {
      const body = eventInput();
      delete body[field];
      const res = response();
      await controller.createEvent({ body }, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith({
        error: 'Title, module, event_type, and scheduled_date are required.',
      });
      expect(CalendarEvent).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
    },
  );
  test('rejects an unsupported module before writing', async () => {
    const res = response();
    await controller.createEvent({ body: eventInput({ module: 'unknown' }) }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.send).toHaveBeenCalledWith({
      error: 'Invalid module. Must be one of: garden, orchard, animals, kitchen',
    });
    expect(CalendarEvent).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });
  test.each(['garden', 'orchard', 'animals', 'kitchen'])(
    'saves an allowed %s event and copies only supported fields',
    async (module) => {
      const res = response();
      await controller.createEvent({ body: eventInput({ module, extra: 'ignored' }) }, res);
      expect(CalendarEvent).toHaveBeenCalledWith(eventInput({ module }));
      expect(save).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.send).toHaveBeenCalledWith({ ...eventInput({ module }), save });
    },
  );
  test('returns a generic 500 if saving fails rather than reporting creation success', async () => {
    const error = new Error('save rejected');
    save.mockRejectedValue(error);
    const res = response();
    await controller.createEvent({ body: eventInput() }, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.send).toHaveBeenCalledWith({ error: 'Internal Server Error' });
    expect(console.error).toHaveBeenCalledWith('Error creating calendar event:', error);
  });
});

describe('Calendar event deletion', () => {
  test('checks for the requested event before deleting that same ID', async () => {
    const res = response();
    await controller.deleteEvent({ params: { id: 'event-1' } }, res);
    expect(CalendarEvent.findById).toHaveBeenCalledWith('event-1');
    expect(CalendarEvent.findByIdAndDelete).toHaveBeenCalledWith('event-1');
    expect(CalendarEvent.findById.mock.invocationCallOrder[0]).toBeLessThan(
      CalendarEvent.findByIdAndDelete.mock.invocationCallOrder[0],
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith({ message: 'Event successfully deleted.' });
  });
  test('returns 404 without deletion if the event does not exist', async () => {
    CalendarEvent.findById.mockResolvedValue(null);
    const res = response();
    await controller.deleteEvent({ params: { id: 'missing' } }, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.send).toHaveBeenCalledWith({ error: 'Event not found.' });
    expect(CalendarEvent.findByIdAndDelete).not.toHaveBeenCalled();
  });
  test.each(['lookup', 'delete'])('returns a generic 500 on %s failure', async (stage) => {
    const error = new Error('database details should not leak');
    if (stage === 'lookup') CalendarEvent.findById.mockRejectedValue(error);
    else CalendarEvent.findByIdAndDelete.mockRejectedValue(error);
    const res = response();
    await controller.deleteEvent({ params: { id: 'event-1' } }, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.send).toHaveBeenCalledWith({ error: 'Internal Server Error' });
    expect(console.error).toHaveBeenCalledWith('Error deleting calendar event:', error);
    if (stage === 'lookup') expect(CalendarEvent.findByIdAndDelete).not.toHaveBeenCalled();
  });
});
