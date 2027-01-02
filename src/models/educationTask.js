const mongoose = require('mongoose');

const educationTaskSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    lessonPlanId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LessonPlan',
      required: true,
    },
    // Embedded LessonPlan.subTasks._id; absent for legacy and atom assignments.
    subTaskId: {
      type: mongoose.Schema.Types.ObjectId,
    },
    studentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },

    assignedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'userProfile',
    },
    title: {
      type: String,
    },
    assignedDate: {
      type: Date,
    },
    dueDate: {
      type: Date,
    },
    submission: {
      type: String,
    },

    atomIds: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Atom',
      },
    ],
    type: {
      type: String,
      required: true,
      enum: ['read', 'write', 'practice', 'quiz', 'project'],
    },
    status: {
      type: String,
      required: true,
      enum: ['assigned', 'in_progress', 'completed', 'graded'],
      default: 'assigned',
    },
    submissionStatus: {
      type: String,
      enum: ['Unsubmitted', 'Submitted', 'Grade Updated', 'Grade Posted'],
      default: 'Unsubmitted',
    },
    assignedAt: {
      type: Date,
      default: Date.now,
    },
    dueAt: {
      type: Date,
    },
    completedAt: {
      type: Date,
    },
    uploadUrls: [
      {
        type: String,
        trim: true,
      },
    ],
    // Metadata for each submission, so the student can see previous uploads after a refresh.
    // uploadUrls is kept in sync for existing consumers.
    uploads: [
      {
        kind: { type: String, enum: ['file', 'link'], required: true },
        url: { type: String, required: true, trim: true },
        name: { type: String, trim: true },
        size: { type: Number, min: 0 },
        mimeType: { type: String, trim: true },
        comment: { type: String, trim: true },
        uploadedAt: { type: Date, default: Date.now },
      },
    ],
    grade: {
      type: String,
      default: 'pending',
    },
    marks: {
      type: Number,
      min: 0,
    },
    maxMarks: {
      type: Number,
      min: 0,
    },
    gradeType: {
      type: String,
      enum: ['letter', 'numeric'],
      default: 'letter',
    },
    gradeScale: {
      type: Map,
      of: Number,
    },
    educatorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'userProfile',
    },
    gradeUpdatedAt: {
      type: Date,
    },
    gradePostedAt: {
      type: Date,
    },
    feedback: {
      type: String,
      trim: true,
    },
    suggestedTotalHours: {
      type: Number,
      default: 0,
      min: 0,
    },
    loggedHours: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  {
    timestamps: true,
  },
);
educationTaskSchema.index({ status: 1 });
educationTaskSchema.index({ studentId: 1 });
educationTaskSchema.index({ lessonPlanId: 1 });
educationTaskSchema.index({ completedAt: -1 });

// Only identified subtask assignments participate; legacy/atom records are untouched.
educationTaskSchema.index(
  { lessonPlanId: 1, studentId: 1, subTaskId: 1 },
  { unique: true, partialFilterExpression: { subTaskId: { $type: 'objectId' } } },
);

module.exports = mongoose.model('EducationTask', educationTaskSchema);
