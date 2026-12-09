const mongoose = require('mongoose');

const { Schema } = mongoose;

const EXPENDITURE_CATEGORIES = ['Plumbing', 'Electrical', 'Structural', 'Mechanical'];

// One row per expenditure (project + date + category + cost).
// Kept in its own collection so it doesn't clash with the month-based
// `CostBreakdown` model (collection: costbreakdowns).
const expenditureCostBreakdownSchema = new Schema(
  {
    projectId: {
      type: Schema.Types.ObjectId,
      ref: 'buildingProject',
      required: true,
    },
    date: {
      type: Date,
      required: true,
    },
    category: {
      type: String,
      enum: EXPENDITURE_CATEGORIES,
      required: true,
    },
    cost: {
      type: Number,
      required: true,
      min: 0,
    },
  },
  { timestamps: true },
);

expenditureCostBreakdownSchema.index({ projectId: 1, date: 1 });

const ExpenditureCostBreakdown = mongoose.model(
  'ExpenditureCostBreakdown',
  expenditureCostBreakdownSchema,
  'expenditurecostbreakdowns',
);

module.exports = ExpenditureCostBreakdown;
module.exports.EXPENDITURE_CATEGORIES = EXPENDITURE_CATEGORIES;
