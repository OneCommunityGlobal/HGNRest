const mongoose = require('mongoose');

const equipmentUpdateRecordFields = () => ({
  date: { type: Date, default: Date.now },
  createdBy: { type: mongoose.SchemaTypes.ObjectId, ref: 'userProfile' },
  condition: { type: String, enum: ['Good', 'Needs Repair', 'Out of Order'] },
  statusLabel: {
    type: String,
    enum: ['Working well', 'Broken/Needs repair', 'Stolen/Lost', 'End of life', 'Returned'],
  },
  lastUsedBy: String,
  lastUsedFor: String,
  replacementRequired: { type: String, enum: ['yes', 'no', ''] },
  replacementReason: String,
  description: String,
  notes: String,
});

module.exports = equipmentUpdateRecordFields;
