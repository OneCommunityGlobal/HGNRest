const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  _id: String,
  text: { type: String, trim: true, required: true, maxlength: 2000 },
});
module.exports = mongoose.model('pinterestGuidance', schema);
