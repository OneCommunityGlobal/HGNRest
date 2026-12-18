const mongoose = require('mongoose');

const { Schema } = mongoose;

const MAX_COMMENT_LENGTH = 5000;

const EventCommentSchema = new Schema(
  {
    eventId: { type: Schema.Types.ObjectId, ref: 'Event', required: true },
    authorId: { type: Schema.Types.ObjectId, ref: 'userProfile', required: true },
    // null for top-level comments; replies point at a top-level comment of the same event
    parentId: { type: Schema.Types.ObjectId, ref: 'EventComment', default: null },
    text: { type: String, trim: true, maxlength: MAX_COMMENT_LENGTH, default: '' },
    visibility: { type: String, enum: ['Public', 'Private'], default: 'Public' },
    // Sent by the client and reused on retry so a repeated POST cannot create a duplicate
    clientRequestId: { type: String, trim: true },
    isDeleted: { type: Boolean, default: false },
    editedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

EventCommentSchema.index({ eventId: 1, parentId: 1, createdAt: -1, _id: -1 });
EventCommentSchema.index(
  { authorId: 1, clientRequestId: 1 },
  { unique: true, partialFilterExpression: { clientRequestId: { $type: 'string' } } },
);

const EventComment = mongoose.model('EventComment', EventCommentSchema, 'eventComments');

module.exports = EventComment;
module.exports.MAX_COMMENT_LENGTH = MAX_COMMENT_LENGTH;
