const mongoose = require('mongoose');
const { normalizeName } = require('../../utilities/materialIdentity');

const { Schema } = mongoose;
//---------------------------
// BASE INVENTORY TYPE SCHEMA
//---------------------------

// all schemas will inherit these properties
// all documents will live in buildingInventoryTypes collection

const invTypeBaseSchema = new Schema({
  name: { type: String, required: true },
  normalizedName: { type: String, select: false },
  description: { type: String, required: true, maxLength: 150 },
  imageUrl: String,
  createdBy: { type: mongoose.SchemaTypes.ObjectId, ref: 'userProfile' },
});

// This key also has to follow the generic catalog rename endpoint.
invTypeBaseSchema.pre('validate', function setNormalizedMaterialName() {
  if (this.__t === 'material_type' && typeof this.name === 'string') {
    this.normalizedName = normalizeName(this.name);
  }
});

invTypeBaseSchema.pre('findOneAndUpdate', async function setNormalizedUpdatedName() {
  const update = this.getUpdate();
  const fields = update?.$set || update;
  if (typeof fields?.name !== 'string') return;
  if (this.model.modelName === 'invTypeBase') {
    // Generic renames also edit materials, with no category supplied by the route.
    const material = await this.model
      .findOne({ ...this.getQuery(), __t: 'material_type' })
      .select('_id')
      .session(this.getOptions().session || null)
      .lean();
    if (!material) return;
  } else if (this.model.modelName !== 'material_type') return;
  fields.normalizedName = normalizeName(fields.name);
});

invTypeBaseSchema.set('toJSON', {
  transform(_document, result) {
    // The lookup key and reference-write counter are internal to the catalog.
    delete result.normalizedName;
    delete result.materialReferenceVersion;
    return result;
  },
});

// Installed explicitly after auditing and backfilling material identities.
invTypeBaseSchema.set('autoIndex', false);
invTypeBaseSchema.index(
  { __t: 1, normalizedName: 1 },
  {
    name: 'bm_material_name_unique',
    unique: true,
    partialFilterExpression: { __t: 'material_type', normalizedName: { $type: 'string' } },
  },
);

const invTypeBase = mongoose.model('invTypeBase', invTypeBaseSchema, 'buildingInventoryTypes');

//---------------------------
// MATERIAL TYPE
//---------------------------

// ex: sand, stone, brick, lumber

const materialType = invTypeBase.discriminator(
  'material_type',
  new mongoose.Schema({
    category: { type: String, enum: ['Material'] },
    materialReferenceVersion: { type: Number, select: false },
    unit: { type: String, required: true }, // unit of measurement
    unitPrice: { type: Number, min: 0 }, // price per unit entered on Add Material
  }),
);

//---------------------------
// CONSUMABLE TYPE
//---------------------------

// ex: screws, nails, staples

const consumableType = invTypeBase.discriminator(
  'consumable_type',
  new mongoose.Schema({
    category: { type: String, enum: ['Consumable'] },
    unit: { type: String, required: true },
    size: { type: String, required: false },
  }),
);

//---------------------------
// REUSABLE TYPE
//---------------------------

// ex: gloves, brushes, hammers, screwdrivers

const reusableType = invTypeBase.discriminator(
  'reusable_type',
  new mongoose.Schema({
    category: { type: String, enum: ['Reusable'] },
  }),
);

//---------------------------
// TOOL TYPE
//---------------------------

// ex: shovels, wheelbarrows, power drills, jackhammers

const toolType = invTypeBase.discriminator(
  'tool_type',
  new mongoose.Schema({
    category: { type: String, enum: ['Tool'] },
    invoice: String,
    purchaseRental: String,
    fromDate: Date,
    toDate: Date,
    condition: String,
    phoneNumber: String,
    quantity: Number,
    currency: String,
    unitPrice: Number,
    shippingFee: Number,
    taxes: Number,
    totalPriceWithShipping: Number,
    images: String,
    link: String,
    // tool items of this type that can be checked out, and that are checked out
    available: [{ type: mongoose.SchemaTypes.ObjectId, ref: 'tool_item' }],
    using: [{ type: mongoose.SchemaTypes.ObjectId, ref: 'tool_item' }],

    // isPowered: { type: Boolean, required: true },
    // powerSource: { type: String, required: () => this.isPowered }, // required if isPowered = true (syntax?)
  }),
);

//---------------------------
// EQUIPMENT TYPE
//---------------------------

// ex: tractors, excavators

const equipmentType = invTypeBase.discriminator(
  'equipment_type',
  new mongoose.Schema({
    category: { type: String, enum: ['Equipment'] },
    fuelType: {
      type: String,
      enum: ['Diesel', 'Biodiesel', 'Gasoline', 'Natural Gas', 'Ethanol'],
      required: true,
    },
  }),
);
/* =========================
   INVENTORY TYPE HISTORY
========================= */

const invTypeHistorySchema = new Schema({
  invtypeId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'invTypeBase',
    required: true,
  },
  field: {
    type: String,
    required: true,
  },
  oldValue: {
    type: Schema.Types.Mixed,
  },
  newValue: {
    type: Schema.Types.Mixed,
  },
  editedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'userProfile',
    required: true,
  },
  editedAt: {
    type: Date,
    default: Date.now,
  },
});

const invTypeHistory = mongoose.model('invTypeHistory', invTypeHistorySchema);

module.exports = {
  invTypeBase,
  materialType,
  consumableType,
  reusableType,
  toolType,
  equipmentType,
  invTypeHistory,
};
