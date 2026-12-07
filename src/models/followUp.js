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
  // purple box: the person said the task is done; time logged after this shows a warning
  markedComplete: {
    type: Boolean,
    default: false,
  },
  taskId: { type: mongoose.SchemaTypes.ObjectId, ref: 'task', required: true },
  userId: {
    type: mongoose.SchemaTypes.ObjectId,
    ref: 'userProfiles',
    required: true,
  },
});

module.exports = mongoose.model('followUp', followUpSchema, 'followUps');
