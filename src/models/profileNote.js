const mongoose = require('mongoose');

const { Schema } = mongoose;
const CLASSIFICATIONS = ['positive', 'neutral', 'negative'];
const MAX_BODY_LENGTH = 4000;

const profileNoteSchema = new Schema(
  {
    subjectId: { type: Schema.Types.ObjectId, ref: 'userProfile', required: true, immutable: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'userProfile', required: true, immutable: true },
    edits: {
      type: [
        new Schema(
          {
            actor: { type: Schema.Types.ObjectId, ref: 'userProfile', required: true },
            at: { type: Date, required: true },
          },
          { _id: false },
        ),
      ],
      select: false,
    },
    editedBy: { type: Schema.Types.ObjectId, ref: 'userProfile' },
    body: { type: String, trim: true, required: true, maxlength: MAX_BODY_LENGTH },
    classification: { type: String, enum: CLASSIFICATIONS, required: true },
    revision: { type: Number, min: 1, default: 1, required: true },
    readRevisions: { type: Map, of: Number, select: false },
    confirmedAt: { type: Date, required: true },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: Schema.Types.ObjectId, ref: 'userProfile' },
  },
  { timestamps: true },
);

profileNoteSchema.index({ subjectId: 1, deletedAt: 1, _id: -1 });

const ProfileNote = mongoose.model('profileNote', profileNoteSchema, 'profileNotes');
module.exports = { ProfileNote, CLASSIFICATIONS, MAX_BODY_LENGTH };
