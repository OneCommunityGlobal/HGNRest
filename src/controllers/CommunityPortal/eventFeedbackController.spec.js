jest.mock('../../models/communityportal/eventFeedback');
jest.mock('../../models/event');
jest.mock('../../models/registration');
jest.mock('../../models/userProfile');
jest.mock('../../startup/logger', () => ({ logInfo: jest.fn() }));

const EventFeedback = require('../../models/communityportal/eventFeedback');
const Event = require('../../models/event');
const Registration = require('../../models/registration');
const UserProfile = require('../../models/userProfile');
const createController = require('./eventFeedbackController');

const EVENT_ID = '507f1f77bcf86cd799439011';
const USER_ID = '507f1f77bcf86cd799439012';

const createResponse = () => {
  const response = {};
  response.status = jest.fn().mockReturnValue(response);
  response.json = jest.fn().mockReturnValue(response);
  response.send = jest.fn().mockReturnValue(response);
  return response;
};

const validRequest = (overrides) => ({
  body: {
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    rating: 5,
    comments: '',
    eventId: EVENT_ID,
    ...overrides,
  },
  user: { requestorId: USER_ID, role: 'Participant' },
});

describe('event feedback controller', () => {
  const controller = createController();

  beforeEach(() => {
    jest.clearAllMocks();
    Event.findById.mockResolvedValue({
      _id: EVENT_ID,
      resources: [{ userID: USER_ID }],
    });
    UserProfile.findById.mockResolvedValue({
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
    });
    Registration.findOne.mockResolvedValue(null);
    EventFeedback.findOne.mockResolvedValue(null);
    EventFeedback.findOneAndUpdate.mockResolvedValue({
      value: { _id: 'new-feedback' },
      lastErrorObject: { updatedExisting: false },
    });
  });

  it('saves positive feedback without comments against the selected event', async () => {
    const req = validRequest();
    const res = createResponse();

    await controller.submitEventFeedbackResponse(req, res);

    expect(res.status).toHaveBeenCalledWith(201);
    expect(EventFeedback.findOneAndUpdate).toHaveBeenCalledWith(
      {
        eventId: expect.objectContaining({ _bsontype: 'ObjectID' }),
        createdBy: USER_ID,
      },
      {
        $set: expect.objectContaining({
          eventId: expect.objectContaining({ _bsontype: 'ObjectID' }),
          rating: 5,
          comments: '',
          createdBy: USER_ID,
          name: 'Ada Lovelace',
          email: 'ada@example.com',
        }),
      },
      expect.objectContaining({ new: true, upsert: true, rawResult: true }),
    );
  });

  it.each([1, 2, 3])('rejects a %i-star submission without comments', async (rating) => {
    const res = createResponse();

    await controller.submitEventFeedbackResponse(validRequest({ rating }), res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ fields: { comments: expect.any(String) } }),
    );
    expect(EventFeedback.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('accepts low ratings when a comment is supplied', async () => {
    const res = createResponse();

    await controller.submitEventFeedbackResponse(
      validRequest({ rating: 1, comments: 'Too loud' }),
      res,
    );

    expect(res.status).toHaveBeenCalledWith(201);
  });

  it('rejects missing or invalid event IDs', async () => {
    const res = createResponse();

    await controller.submitEventFeedbackResponse(validRequest({ eventId: 'not-an-event' }), res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(EventFeedback).not.toHaveBeenCalled();
  });

  it('rejects a well-formed event ID when the event does not exist', async () => {
    Event.findById.mockResolvedValue(null);
    const res = createResponse();

    await controller.submitEventFeedbackResponse(validRequest(), res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(EventFeedback).not.toHaveBeenCalled();
  });

  it('rejects an authenticated user who is not registered for the event', async () => {
    Event.findById.mockResolvedValue({ _id: EVENT_ID, resources: [] });
    const res = createResponse();

    await controller.submitEventFeedbackResponse(validRequest(), res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(EventFeedback).not.toHaveBeenCalled();
    expect(Registration.findOne).toHaveBeenCalledWith({
      eventId: expect.objectContaining({ _bsontype: 'ObjectID' }),
      userId: expect.objectContaining({ _bsontype: 'ObjectID' }),
      status: { $in: ['confirmed', 'pending'] },
    });
  });

  it('rejects an email identity mismatch even for a registered participant', async () => {
    Event.findById.mockResolvedValue({ _id: EVENT_ID, resources: [] });
    Registration.findOne.mockResolvedValue({ _id: 'registration-1' });
    const res = createResponse();

    await controller.submitEventFeedbackResponse(
      validRequest({ name: 'Impersonated Name', email: 'other@example.com' }),
      res,
    );

    expect(res.status).toHaveBeenCalledWith(403);
    expect(EventFeedback).not.toHaveBeenCalled();
  });

  it('accepts a participant whose eligibility comes from a confirmed registration', async () => {
    Event.findById.mockResolvedValue({ _id: EVENT_ID, resources: [] });
    Registration.findOne.mockResolvedValue({ _id: 'registration-1', status: 'confirmed' });
    const res = createResponse();

    await controller.submitEventFeedbackResponse(validRequest(), res);

    expect(res.status).toHaveBeenCalledWith(201);
    expect(EventFeedback.findOneAndUpdate).toHaveBeenCalled();
  });

  it('updates existing feedback for the same participant and event instead of duplicating it', async () => {
    EventFeedback.findOneAndUpdate.mockResolvedValue({
      value: { _id: 'existing-feedback' },
      lastErrorObject: { updatedExisting: true },
    });
    const res = createResponse();

    await controller.submitEventFeedbackResponse(validRequest(), res);

    expect(EventFeedback.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(EventFeedback).not.toHaveBeenCalledWith(expect.anything());
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('returns only the authenticated participant feedback for an eligible event', async () => {
    const feedback = { eventId: EVENT_ID, createdBy: USER_ID, rating: 5 };
    EventFeedback.findOne.mockResolvedValue(feedback);
    const res = createResponse();

    await controller.getEventFeedbackResponse(
      { params: { eventId: EVENT_ID }, user: { requestorId: USER_ID } },
      res,
    );

    expect(EventFeedback.findOne).toHaveBeenCalledWith({
      eventId: expect.objectContaining({ _bsontype: 'ObjectID' }),
      createdBy: USER_ID,
    });
    expect(res.json).toHaveBeenCalledWith({ feedback });
  });

  it('rejects unauthenticated submissions', async () => {
    const res = createResponse();
    const req = validRequest();
    delete req.user;

    await controller.submitEventFeedbackResponse(req, res);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(EventFeedback).not.toHaveBeenCalled();
  });

  it('returns a failure instead of treating a save error as success', async () => {
    EventFeedback.findOneAndUpdate.mockRejectedValue(new Error('DB down'));
    const res = createResponse();

    await controller.submitEventFeedbackResponse(validRequest(), res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      error: 'Failed to create eventFeedbackResponse: DB down',
    });
  });

  it('uses an atomic upsert for repeated submissions', async () => {
    const res = createResponse();

    await controller.submitEventFeedbackResponse(validRequest(), res);

    expect(EventFeedback.findOneAndUpdate).toHaveBeenCalledWith(
      expect.any(Object),
      expect.any(Object),
      expect.objectContaining({ upsert: true, rawResult: true }),
    );
  });

  it('retries a duplicate-key race as an update', async () => {
    EventFeedback.findOneAndUpdate
      .mockRejectedValueOnce({ code: 11000 })
      .mockResolvedValueOnce({ _id: 'existing-feedback' });
    const res = createResponse();

    await controller.submitEventFeedbackResponse(validRequest(), res);

    expect(EventFeedback.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(res.status).toHaveBeenCalledWith(200);
  });
});
