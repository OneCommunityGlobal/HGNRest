const mongoose = require('mongoose');

const marketplaceVisitSchema = new mongoose.Schema({
  visitorId: {
    type: String,
    required: true,
    index: true,
  },
  visitedAt: {
    type: Date,
    default: Date.now,
    index: true,
  },
});

module.exports = mongoose.model('LBMarketplaceVisit', marketplaceVisitSchema);
