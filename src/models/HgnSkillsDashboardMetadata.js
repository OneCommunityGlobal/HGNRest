const mongoose = require('mongoose');
const { CALL_DAYS, CALL_SLOTS } = require('../utilities/hgnAvailability');

const { Schema } = mongoose;

const hgnSkillsDashboardMetadataSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'userProfile',
      required: true,
      unique: true,
    },
    teamRole: {
      type: String,
      enum: ['Manager', 'Assistant Manager', 'Volunteer'],
    },
    teamNotes: {
      type: String,
      default: '',
      trim: true,
    },
    // Assigned standup call: one fixed one-hour slot, always Pacific Time.
    callTime: {
      type: new Schema(
        {
          day: { type: String, enum: CALL_DAYS, required: true },
          slot: { type: String, enum: CALL_SLOTS, required: true },
        },
        { _id: false },
      ),
      default: undefined,
    },
  },
  { timestamps: true },
);

module.exports = mongoose.model(
  'HgnSkillsDashboardMetadata',
  hgnSkillsDashboardMetadataSchema,
  'hgn_skills_dashboard_metadata',
);
