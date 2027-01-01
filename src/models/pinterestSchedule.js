const mongoose = require('mongoose');

const { Schema } = mongoose;

const pinterestSchedule = new Schema({
  status: {
    type: String,
    enum: ['pending', 'processing', 'failed', 'published'],
    default: 'pending',
  },
  attempts: { type: Number, default: 0 },
  processingStartedAt: Date,
  retryAt: Date,
  lastError: String,
  boardName: String,
  pinTag: String,
  postData: { type: String, required: true },
  scheduledTime: { type: Date, required: true },
});

module.exports = mongoose.model('pinterestSchedule', pinterestSchedule);
