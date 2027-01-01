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
    weightage: {
      type: Number,
      min: 0,
      max: 100,
      default: 0,
    },
    status: {
      type: String,
      required: true,
      enum: [
        'assigned',
        'in_progress',
        'submitted',
        'in_review',
        'changes_requested',
        'completed',
        'graded',
      ],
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
    submittedAt: {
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
    reviewStatus: {
      type: String,
      enum: ['not_submitted', 'pending_review', 'in_review', 'changes_requested', 'graded'],
      default: 'not_submitted',
    },
    reviewStartedAt: {
      type: Date,
    },
    reviewedAt: {
      type: Date,
    },
    lastSavedAt: {
      type: Date,
    },
    totalMarks: {
      type: Number,
      default: 100,
    },
    marksGiven: {
      type: Number,
    },
    collaborativeFeedback: {
      type: String,
      trim: true,
    },
    privateNotes: {
      type: String,
      trim: true,
    },
    pageComments: [
      {
        pageNumber: {
          type: Number,
          required: true,
        },
        comment: {
          type: String,
          required: true,
        },
        isPrivate: {
          type: Boolean,
          default: false,
        },
        createdAt: {
          type: Date,
          default: Date.now,
        },
        updatedAt: {
          type: Date,
          default: Date.now,
        },
        createdBy: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'userProfile',
        },
      },
    ],
    changeRequests: [
      {
        requestedAt: {
          type: Date,
          default: Date.now,
        },
        reason: {
          type: String,
          required: true,
        },
        requestedBy: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'userProfile',
          required: true,
        },
        resolved: {
          type: Boolean,
          default: false,
        },
        resolvedAt: {
          type: Date,
        },
      },
    ],
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'userProfile',
    },
    draftSaved: {
      type: Boolean,
      default: false,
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
educationTaskSchema.index({ reviewStatus: 1 });

// Only identified subtask assignments participate; legacy/atom records are untouched.
educationTaskSchema.index(
  { lessonPlanId: 1, studentId: 1, subTaskId: 1 },
  { unique: true, partialFilterExpression: { subTaskId: { $type: 'objectId' } } },
);

module.exports = mongoose.model('EducationTask', educationTaskSchema);
