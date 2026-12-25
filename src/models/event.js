const mongoose = require('mongoose');
const moment = require('moment-timezone');
const User = require('./userProfile');

const { Schema } = mongoose;

const EventSchema = new Schema(
  {
    title: { type: String, required: true },
    type: {
      type: String,
      enum: ['Workshop', 'Meeting', 'Webinar', 'Social Gathering'],
      required: true,
    },
    location: {
      type: String,
      enum: ['Virtual', 'In person', 'TBD'],
      required: true,
    },
    startTime: {
      type: String,
      required: true,
      default: () => moment().tz('America/Los_Angeles').format(),
    },
    endTime: {
      type: String,
      required: true,
      default: () => moment().tz('America/Los_Angeles').add(1, 'hour').format(),
    },
    date: {
      type: Date,
      required: true,
      default: moment().tz('America/Los_Angeles').endOf('week').format(),
    },
    status: {
      type: String,
      enum: ['New', 'Need attendees', 'Filling Fast', 'Full'],
      default: 'New',
    },
    description: { type: String, required: true },
    organizer: { type: String },
    // Account that created the event (Phase 3 ownership). Set by the server, never by the client.
    createdBy: { type: mongoose.SchemaTypes.ObjectId, ref: User, index: true },
    organizerLogo: { type: String },
    resources: [
      {
        name: { type: String, required: true },
        userID: { type: mongoose.SchemaTypes.ObjectId, ref: User },
        profilePic: { type: String },
        location: { type: String, enum: ['Virtual', 'In person', 'TBD'], default: 'TBD' },
      },
    ],
    // Equipment, rooms, supplies, etc. the event needs (Phase 3). Note `resources` above holds
    // registrations; these are separate. Each item can be assigned to one Resource Manager.
    managedResources: [
      {
        name: { type: String, required: true, trim: true },
        type: { type: String, trim: true },
        quantity: { type: Number, min: 0, default: 1 },
        status: {
          type: String,
          enum: ['needed', 'reserved', 'available', 'in_use', 'unavailable'],
          default: 'needed',
        },
        notes: { type: String, trim: true },
        // Resource Manager assigned to this item. Only they, the event's organizer and
        // Owners/Administrators may update it.
        managedBy: { type: mongoose.SchemaTypes.ObjectId, ref: User },
      },
    ],
    coverImage: { type: String },
    maxAttendees: { type: Number, required: true },
    currentAttendees: { type: Number, default: 0 },

    // WAITLIST FEATURE
    waitlist: [
      {
        userId: { type: mongoose.SchemaTypes.ObjectId, ref: User },
        joinedAt: { type: Date, default: Date.now },
      },
    ],

    attendeesThreshold: { type: Number },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);

EventSchema.pre('save', function (next) {
  this.attendeesThreshold = Math.floor(this.maxAttendees * 0.75);
  next();
});

const Event = mongoose.model('Event', EventSchema);
module.exports = Event;
