const harvestingController = require('../harvestingController');

const createRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.send = jest.fn().mockReturnValue(res);
  return res;
};

const validBody = {
  name: 'Tomato harvest',
  related_to: 'Garden',
  type: 'garden harvesting',
  expected_date: '2026-12-20',
  yield: 50,
};

describe('harvestingController', () => {
  let HarvestingEvent;
  let saveMock;
  let controller;
  let consoleErrorSpy;

  beforeEach(() => {
    saveMock = jest.fn().mockResolvedValue();
    // Mock model: works with `new HarvestingEvent(data)` and static `find`
    HarvestingEvent = jest.fn().mockImplementation(function (data) {
      Object.assign(this, data);
      this.save = saveMock;
    });
    HarvestingEvent.find = jest.fn();
    controller = harvestingController(HarvestingEvent);
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.clearAllMocks();
    consoleErrorSpy.mockRestore();
  });

  describe('postEvent', () => {
    it('creates the event and returns 201 with it', async () => {
      const res = createRes();

      await controller.postEvent({ body: validBody }, res);

      expect(HarvestingEvent).toHaveBeenCalledWith(validBody);
      expect(saveMock).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.send).toHaveBeenCalledWith(expect.objectContaining(validBody));
    });

    it('accepts an orchard harvesting event without a yield', async () => {
      const res = createRes();
      const body = {
        name: 'Apple harvest',
        related_to: 'Orchard',
        type: 'orchard harvesting',
        expected_date: '2026-12-21',
      };

      await controller.postEvent({ body }, res);

      expect(HarvestingEvent).toHaveBeenCalledWith({ ...body, yield: undefined });
      expect(res.status).toHaveBeenCalledWith(201);
    });

    it('only passes the known fields to the model', async () => {
      const res = createRes();

      await controller.postEvent({ body: { ...validBody, extra: 'ignored' } }, res);

      expect(HarvestingEvent.mock.calls[0][0]).not.toHaveProperty('extra');
    });

    it.each(['name', 'related_to', 'type', 'expected_date'])(
      'returns 400 when %s is missing',
      async (field) => {
        const res = createRes();
        const body = { ...validBody };
        delete body[field];

        await controller.postEvent({ body }, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.send).toHaveBeenCalledWith({
          error: 'Name, related_to, type, and expected_date are required.',
        });
        expect(HarvestingEvent).not.toHaveBeenCalled();
      },
    );

    it('returns 400 for an invalid related_to value', async () => {
      const res = createRes();

      await controller.postEvent({ body: { ...validBody, related_to: 'Kitchen' } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith({
        error: 'Invalid related_to value. Must be one of: Garden, Orchard, Animals',
      });
      expect(HarvestingEvent).not.toHaveBeenCalled();
    });

    it('returns 400 for an invalid type value', async () => {
      const res = createRes();

      await controller.postEvent({ body: { ...validBody, type: 'animal harvesting' } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith({
        error: 'Invalid type value. Must be one of: garden harvesting, orchard harvesting',
      });
      expect(HarvestingEvent).not.toHaveBeenCalled();
    });

    it('returns 500 and logs the error when saving fails', async () => {
      const error = new Error('Database down');
      saveMock.mockRejectedValue(error);
      const res = createRes();

      await controller.postEvent({ body: validBody }, res);

      expect(consoleErrorSpy).toHaveBeenCalledWith('Error creating harvesting event:', error);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith({ error: 'Internal Server Error' });
    });
  });

  describe('getEvents', () => {
    const mockFind = (value) => {
      const sort = jest.fn().mockResolvedValue(value);
      HarvestingEvent.find.mockReturnValue({ sort });
      return sort;
    };

    it('returns all events sorted by expected_date when no type is given', async () => {
      const events = [{ name: 'A' }, { name: 'B' }];
      const sort = mockFind(events);
      const res = createRes();

      await controller.getEvents({ query: {} }, res);

      expect(HarvestingEvent.find).toHaveBeenCalledWith({});
      expect(sort).toHaveBeenCalledWith({ expected_date: 1 });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(events);
    });

    it.each(['garden harvesting', 'orchard harvesting'])('filters by type "%s"', async (type) => {
      mockFind([]);
      const res = createRes();

      await controller.getEvents({ query: { type } }, res);

      expect(HarvestingEvent.find).toHaveBeenCalledWith({ type });
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('returns 400 for an invalid type filter without querying', async () => {
      const res = createRes();

      await controller.getEvents({ query: { type: 'weeding' } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith({
        error: 'Invalid type filter. Must be one of: garden harvesting, orchard harvesting',
      });
      expect(HarvestingEvent.find).not.toHaveBeenCalled();
    });

    it('returns 500 and logs the error when the query fails', async () => {
      const error = new Error('Database down');
      HarvestingEvent.find.mockReturnValue({ sort: jest.fn().mockRejectedValue(error) });
      const res = createRes();

      await controller.getEvents({ query: {} }, res);

      expect(consoleErrorSpy).toHaveBeenCalledWith('Error fetching harvesting events:', error);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith({ error: 'Internal Server Error' });
    });
  });

  describe('markHarvested', () => {
    const harvestId = '507f1f77bcf86cd799439011';

    beforeEach(() => {
      HarvestingEvent.findById = jest.fn();
    });

    it('returns 400 without querying for a malformed harvesting event ID', async () => {
      const res = createRes();

      await controller.markHarvested({ params: { id: 'not-a-valid-id' } }, res);

      expect(HarvestingEvent.findById).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith({ error: 'Invalid harvesting event ID.' });
    });

    it('marks a scheduled event as harvested', async () => {
      const event = { status: 'scheduled', save: jest.fn().mockResolvedValue() };
      HarvestingEvent.findById.mockResolvedValue(event);
      const res = createRes();

      await controller.markHarvested({ params: { id: harvestId } }, res);

      expect(HarvestingEvent.findById).toHaveBeenCalledWith(harvestId);
      expect(event.status).toBe('harvested');
      expect(event.harvested_date).toBeInstanceOf(Date);
      expect(event.updated_at).toBeInstanceOf(Date);
      expect(event.save).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(event);
    });

    it('returns an already harvested event without saving it again', async () => {
      const event = {
        status: 'harvested',
        harvested_date: new Date('2026-12-20T12:00:00.000Z'),
        save: jest.fn(),
      };
      HarvestingEvent.findById.mockResolvedValue(event);
      const res = createRes();

      await controller.markHarvested({ params: { id: harvestId } }, res);

      expect(event.save).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(event);
    });

    it('returns 404 when the harvesting event does not exist', async () => {
      HarvestingEvent.findById.mockResolvedValue(null);
      const res = createRes();

      await controller.markHarvested({ params: { id: harvestId } }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.send).toHaveBeenCalledWith({ error: 'Harvesting event not found.' });
    });

    it('returns 500 when the event cannot be saved', async () => {
      const error = new Error('Database unavailable');
      const event = { status: 'scheduled', save: jest.fn().mockRejectedValue(error) };
      HarvestingEvent.findById.mockResolvedValue(event);
      const res = createRes();

      await controller.markHarvested({ params: { id: harvestId } }, res);

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'Error marking harvesting event as harvested:',
        error,
      );
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith({ error: 'Internal Server Error' });
    });
  });
});
