const mongoose = require('mongoose');

const { Schema } = mongoose;

// One record per week. _id is the Sunday that starts the week, so two servers
// can't both add it. sentAt stays empty until the email is sent.
const weeklyConstructionSummaryRun = new Schema({
  _id: { type: String, required: true },
  startedAt: { type: Date, required: true },
  sentAt: { type: Date },
});

module.exports = mongoose.model('weeklyConstructionSummaryRun', weeklyConstructionSummaryRun);
