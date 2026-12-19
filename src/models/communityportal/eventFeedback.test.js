const mongoose = require('mongoose');
const EventFeedback = require('./eventFeedback');

describe('EventFeedback model', () => {
  it('stores eventId as an Event ObjectId reference', () => {
    const eventIdPath = EventFeedback.schema.path('eventId');

    expect(eventIdPath.instance).toBe('ObjectID');
    expect(eventIdPath.options.ref).toBe('Event');
  });

  it('accepts a valid ObjectId event reference', () => {
    const feedback = new EventFeedback({
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      rating: 5,
      comments: '',
      eventId: new mongoose.Types.ObjectId(),
      createdBy: new mongoose.Types.ObjectId().toString(),
    });

    expect(feedback.validateSync()).toBeUndefined();
  });

  it('rejects a numeric event reference', () => {
    const feedback = new EventFeedback({
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      rating: 5,
      eventId: 42,
      createdBy: '507f1f77bcf86cd799439012',
    });

    expect(feedback.validateSync().errors.eventId).toBeDefined();
  });

  it('scopes uniqueness to ObjectId-backed event references', () => {
    expect(EventFeedback.schema.indexes()).toContainEqual([
      { eventId: 1, createdBy: 1 },
      {
        background: true,
        name: 'eventFeedback_event_participant_unique',
        unique: true,
        partialFilterExpression: { eventId: { $type: 'objectId' } },
      },
    ]);
  });
});
