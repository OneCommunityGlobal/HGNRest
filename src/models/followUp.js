const mongoose = require('mongoose');

const { Schema } = mongoose;

const followUpSchema = new Schema({
  followUpCheck: {
    type: Boolean,
    default: false,
  },
  followUpPercentageDeadline: {
    type: Number,
    default: 0,
  },
  acceptedPercentage: {
    type: Number,
    default: 0,
  },
  // check mark: task accepted as complete; time logged past acceptedPercentage shows a !
  markedComplete: {
    type: Boolean,
    default: false,
  },
  // progress when an admin cleared the ! with the check mark kept; null = no ! acknowledged.
  // Kept with acceptedPercentage so a later click can restore the check mark and the !.
  acknowledgedPercentage: {
    type: Number,
    default: null,
  },
  taskId: { type: mongoose.SchemaTypes.ObjectId, ref: 'task', required: true },
  userId: {
    type: mongoose.SchemaTypes.ObjectId,
    ref: 'userProfiles',
    required: true,
  },
});

module.exports = mongoose.model('followUp', followUpSchema, 'followUps');
