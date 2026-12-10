const mongoose = require('mongoose');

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
    callAvailabilityNotes: {
      type: String,
      default: '',
      trim: true,
    },
    callTime: {
      day: {
        type: String,
        enum: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
      },
      startTime: { type: String, default: '' },
      endTime: { type: String, default: '' },
      timezone: { type: String, default: 'PT' },
    },
  },
  { timestamps: true },
);

module.exports = mongoose.model(
  'HgnSkillsDashboardMetadata',
  hgnSkillsDashboardMetadataSchema,
  'hgn_skills_dashboard_metadata',
);
