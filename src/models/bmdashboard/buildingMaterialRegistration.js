const mongoose = require('mongoose');

const schema = new mongoose.Schema(
  {
    actor: { type: mongoose.Schema.Types.ObjectId, ref: 'userProfile', required: true },
    key: { type: String, required: true },
    fingerprint: { type: String, required: true },
    status: { type: Number, required: true },
    result: { type: mongoose.Schema.Types.Mixed, required: true },
  },
  { timestamps: true, autoIndex: false },
);

schema.index({ actor: 1, key: 1 }, { unique: true, name: 'bm_registration_key_unique' });

module.exports = mongoose.model('buildingMaterialRegistration', schema);
