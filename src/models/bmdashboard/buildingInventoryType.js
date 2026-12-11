const mongoose = require('mongoose');

const { Schema } = mongoose;
//---------------------------
// BASE INVENTORY TYPE SCHEMA
//---------------------------

// all schemas will inherit these properties
// all documents will live in buildingInventoryTypes collection

const invTypeBaseSchema = new Schema({
  name: { type: String, required: true },
  description: { type: String, required: true, maxLength: 150 },
  imageUrl: String,
  createdBy: { type: mongoose.SchemaTypes.ObjectId, ref: 'userProfile' },
});

const invTypeBase = mongoose.model('invTypeBase', invTypeBaseSchema, 'buildingInventoryTypes');

//---------------------------
// MATERIAL TYPE
//---------------------------

// ex: sand, stone, brick, lumber

const materialType = invTypeBase.discriminator(
  'material_type',
  new mongoose.Schema({
    category: { type: String, enum: ['Material'] },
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
