const mongoose = require('mongoose');
const { maxSkuLength, skuPattern } = require('../../utilities/materialIdentity');

const { Schema } = mongoose;
const userRef = { type: Schema.Types.ObjectId, ref: 'userProfile', required: true };
const skuChange = new Schema(
  {
    from: { type: String, default: null },
    to: { type: String, required: true },
    actor: userRef,
    at: { type: Date, required: true },
  },
  { _id: false },
);

const schema = new Schema(
  {
    materialTypeId: { type: Schema.Types.ObjectId, ref: 'material_type', required: true },
    supplierId: { type: Schema.Types.ObjectId, ref: 'buildingSupplier', required: true },
    sku: { type: String, default: null, maxlength: maxSkuLength, match: skuPattern },
    version: { type: Number, default: 1, required: true },
    createdBy: userRef,
    updatedBy: userRef,
    skuHistory: [skuChange],
  },
  { timestamps: true, autoIndex: false },
);

schema.index(
  { materialTypeId: 1, supplierId: 1 },
  { unique: true, name: 'bm_material_supplier_pair_unique' },
);
schema.index(
  { sku: 1 },
  {
    unique: true,
    name: 'bm_material_sku_unique',
    partialFilterExpression: { sku: { $type: 'string' } },
  },
);

module.exports = mongoose.model('buildingMaterialSupplier', schema);
