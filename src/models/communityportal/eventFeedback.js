const mongoose = require('mongoose');

const { Schema } = mongoose;

const eventFeedbackSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    email: {
      type: String,
      required: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, 'Please use a valid email address.'],
    },
    rating: { type: Number, required: true, min: 1, max: 5 },
    comments: { type: String, trim: true },
    /**
     * NOTE: Fields `createdBy` is currently stored as String.
     *
     * TODO: When User model is available:
     *  - Change types to `mongoose.Schema.Types.ObjectId`
     *  - Add `ref: 'User'`
     *  - Update controller to validate ObjectIds before saving
     *  - Run a migration script to convert existing String IDs to ObjectIds
     *
     */

    createdBy: {
      type: String,
      required: true,
    },
    eventId: {
      type: Schema.Types.ObjectId,
      ref: 'Event',
      required: true,
    },
    attendanceId: {
      type: Number,
      required: false,
    },
  },
  { timestamps: true },
);

// Restrict the new ObjectId-backed records to one feedback document per
// participant/event while leaving legacy numeric eventId records untouched.
eventFeedbackSchema.index(
  { eventId: 1, createdBy: 1 },
  {
    name: 'eventFeedback_event_participant_unique',
    unique: true,
    partialFilterExpression: { eventId: { $type: 'objectId' } },
  },
);

module.exports = mongoose.model('EventFeedback', eventFeedbackSchema, 'eventfeedbacks');
