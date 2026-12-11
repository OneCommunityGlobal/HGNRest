const mongoose = require('mongoose');

const schema = new mongoose.Schema(
  {
    name: { type: String, required: true, maxlength: 150 },
    normalizedName: { type: String, required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'userProfile', required: true },
  },
  { timestamps: true, autoIndex: false },
);

schema.index({ normalizedName: 1 }, { unique: true, name: 'bm_supplier_name_unique' });

module.exports = mongoose.model('buildingSupplier', schema);
