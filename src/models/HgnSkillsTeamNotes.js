const mongoose = require('mongoose');
const { TEAM_NOTES_MAX_LENGTH } = require('../utilities/hgnAvailability');

const { Schema } = mongoose;

const hgnSkillsTeamNotesSchema = new Schema(
  {
    teamCode: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    teamNotes: {
      type: String,
      default: '',
      trim: true,
      maxlength: TEAM_NOTES_MAX_LENGTH,
    },
  },
  { timestamps: true },
);

module.exports = mongoose.model(
  'HgnSkillsTeamNotes',
  hgnSkillsTeamNotesSchema,
  'hgn_skills_team_notes',
);
