const mongoose = require('mongoose');

const { Schema } = mongoose;

const Role = new Schema({
  roleName: { type: String, required: true, unique: true },
  permissions: [String],
  profileNotesDeletionDefaultInitialized: { type: Boolean, select: false },
  profileNotesDefaultsInitialized: { type: Boolean, select: false },
});

module.exports = mongoose.model('rolesMergedPermissions', Role, 'rolesMergedPermissions');
