const mongoose = require('mongoose');

const bidSchema = new mongoose.Schema({
  user_id: {
    type: String,
    required: true,
  },
  property_id: {
    type: String,
    required: true,
  },
  bid_amount: {
    type: Number,
    required: true,
  },
  start_date: {
    type: String,
    required: true,
  },
  // not required: /api/lb/bids creates bids without an end date
  end_date: {
    type: String,
  },
});

module.exports = mongoose.model('bidoverview_Bid', bidSchema, 'bidoverview_Bids');
