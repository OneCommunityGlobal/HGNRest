const mongoose = require('mongoose');
const EducationTask = require('../models/educationTask');
const LessonPlan = require('../models/lessonPlan'); // eslint-disable-line no-unused-vars
const UserProfile = require('../models/userProfile'); // eslint-disable-line no-unused-vars

/** Statuses that may be opened / progressed / commented / finalized in the review workflow. */
const REVIEWABLE_STATUSES = new Set([
  'submitted',
  'in_review',
  'changes_requested',
  'completed',
  'graded',
]);

/** Statuses that still accept draft autosave / comments (not yet finalized). */
const MUTABLE_REVIEW_STATUSES = new Set([
  'submitted',
  'in_review',
  'changes_requested',
  'completed',
]);

const SUBMIT_ACTIONS = new Set(['mark_as_graded', 'request_changes']);
const ALLOWED_GRADES = new Set(['A', 'B', 'C', 'D', 'F']);

const EDUCATOR_ROLES = new Set([
  'admin',
  'educator',
  'Educator',
  'teacher',
  'Teacher',
  'owner',
  'Owner',
  'Administrator',
  'Manager',
]);

const buildStudentName = (student) => {
  if (!student || !(student.firstName || student.lastName)) {
    return 'Unknown Student';
  }
  return `${student.firstName || ''} ${student.lastName || ''}`.trim();
};

const resolveReviewerId = (requestorId) =>
  mongoose.Types.ObjectId.isValid(requestorId)
    ? requestorId
    : new mongoose.Types.ObjectId(requestorId);

const getTotalMarks = (submission) => {
  if (submission.totalMarks > 0) return submission.totalMarks;
  if (submission.maxMarks > 0) return submission.maxMarks;
  return 100;
};

const getMarksGiven = (submission) =>
  submission.marksGiven !== undefined && submission.marksGiven !== null
    ? submission.marksGiven
    : submission.marks;

const validateMarksGiven = (marksGiven, totalMarks) => {
  if (typeof marksGiven !== 'number' || Number.isNaN(marksGiven)) {
    return { ok: false, message: 'Marks given must be a valid number' };
  }
  if (marksGiven < 0 || marksGiven > totalMarks) {
    return { ok: false, message: `Marks given must be between 0 and ${totalMarks}` };
  }
  return { ok: true };
};

const calculateGrade = (marksGiven, totalMarks) => {
  if (typeof totalMarks !== 'number' || Number.isNaN(totalMarks) || totalMarks <= 0) {
    throw new TypeError('totalMarks must be a positive number');
  }

  if (typeof marksGiven !== 'number' || Number.isNaN(marksGiven)) {
    throw new TypeError('marksGiven must be a number');
  }

  const percentage = (marksGiven / totalMarks) * 100;
  if (percentage >= 90) return 'A';
  if (percentage >= 80) return 'B';
  if (percentage >= 70) return 'C';
  if (percentage >= 60) return 'D';
  return 'F';
};

const validatePageNumber = (pageNumber) => {
  const parsed = Number.parseInt(pageNumber, 10);
  if (!Number.isInteger(parsed) || String(parsed) !== String(pageNumber).trim() || parsed < 1) {
    return { ok: false, message: 'Page number must be a positive integer' };
  }
  return { ok: true, value: parsed };
};

const ensureEducatorAccess = (req, res) => {
  const requestor = req.body?.requestor;
  if (!requestor?.requestorId) {
    res.status(401).json({ message: 'Authentication required' });
    return null;
  }
  if (!EDUCATOR_ROLES.has(requestor.role)) {
    res.status(403).json({
      message: 'Insufficient permissions. Educator, admin, teacher, or owner role required.',
      receivedRole: requestor.role,
    });
    return null;
  }
  return requestor;
};

const ensureReviewableStatus = (submission, res, { allowGraded = true } = {}) => {
  const allowed = allowGraded ? REVIEWABLE_STATUSES : MUTABLE_REVIEW_STATUSES;
  if (!allowed.has(submission.status)) {
    res.status(400).json({
      message: allowGraded
        ? 'This task has not been submitted yet'
        : 'This submission is not open for review edits',
      currentStatus: submission.status,
    });
    return false;
  }
  return true;
};

const applyMarkAsGraded = (submission, { marksGiven, grade, reviewerId, now }) => {
  if (marksGiven === undefined && !grade) {
    return { error: 'Either marks or grade must be provided to mark as graded', status: 400 };
  }

  const totalMarks = getTotalMarks(submission);
  let finalMarks = marksGiven;
  let finalGrade = grade;

  if (marksGiven !== undefined) {
    const validation = validateMarksGiven(marksGiven, totalMarks);
    if (!validation.ok) {
      return { error: validation.message, status: 400 };
    }
    // Always derive letter grade from marks when marks are provided.
    finalGrade = calculateGrade(marksGiven, totalMarks);
  } else if (grade) {
    if (!ALLOWED_GRADES.has(grade)) {
      return {
        error: `Grade must be one of: ${[...ALLOWED_GRADES].join(', ')}`,
        status: 400,
      };
    }
    finalGrade = grade;
    // Keep existing marks when only a validated grade override is sent.
    finalMarks = getMarksGiven(submission);
  }

  submission.status = 'graded';
  submission.reviewStatus = 'graded';
  if (finalMarks !== undefined && finalMarks !== null) {
    submission.marksGiven = finalMarks;
    submission.marks = finalMarks;
  }
  submission.totalMarks = totalMarks;
  submission.maxMarks = totalMarks;
  submission.grade = finalGrade;
  submission.reviewedAt = now;
  submission.reviewedBy = reviewerId;
  submission.completedAt = now;
  submission.draftSaved = false;
  if (submission.collaborativeFeedback && !submission.feedback) {
    submission.feedback = submission.collaborativeFeedback;
  }

  return null;
};

const applyRequestChanges = (submission, { collaborativeFeedback, reviewerId, now }) => {
  if (!collaborativeFeedback) {
    return { error: 'Feedback is required when requesting changes', status: 400 };
  }

  submission.status = 'changes_requested';
  submission.reviewStatus = 'changes_requested';
  // Clear prior grading when moving back to changes_requested
  submission.grade = 'pending';
  submission.marksGiven = null;
  submission.marks = null;
  submission.reviewedAt = null;
  submission.completedAt = null;

  submission.changeRequests.push({
    requestedAt: now,
    reason: collaborativeFeedback,
    requestedBy: reviewerId,
    resolved: false,
  });

  return null;
};

const maybeStartReview = (target) => {
  // Align legacy completed/submitted tasks and pending_review drafts.
  if (target.reviewStatus !== 'pending_review' && target.reviewStatus !== 'not_submitted') {
    return;
  }
  const shouldStart =
    target.reviewStatus === 'pending_review' ||
    target.status === 'completed' ||
    target.status === 'submitted';
  if (shouldStart) {
    target.reviewStatus = 'in_review';
    target.reviewStartedAt = new Date();
  }
};

const educationTaskReviewController = function () {
  const getSubmissionForReview = async (req, res) => {
    try {
      if (!ensureEducatorAccess(req, res)) return undefined;

      const { submissionId } = req.params;

      if (!mongoose.Types.ObjectId.isValid(submissionId)) {
        return res.status(400).json({ message: 'Invalid submission ID' });
      }

      const submission = await EducationTask.findById(submissionId)
        .populate('studentId', 'firstName lastName email profilePic')
        .populate('lessonPlanId', 'title description')
        .populate('pageComments.createdBy', 'firstName lastName')
        .populate('reviewedBy', 'firstName lastName')
        .lean();

      if (!submission) {
        return res.status(404).json({ message: 'Submission not found' });
      }

      if (!ensureReviewableStatus(submission, res)) return undefined;

      if (!submission.studentId) {
        return res.status(404).json({ message: 'Student not found for this submission' });
      }

      let { reviewStatus } = submission;
      let { reviewStartedAt } = submission;

      // Legacy completed tasks may still have not_submitted / pending_review.
      const shouldStartReview =
        reviewStatus === 'pending_review' ||
        reviewStatus === 'not_submitted' ||
        (submission.status === 'completed' &&
          (!reviewStatus || reviewStatus === 'not_submitted' || reviewStatus === 'pending_review'));

      if (shouldStartReview) {
        reviewStatus = 'in_review';
        reviewStartedAt = new Date();
        await EducationTask.findByIdAndUpdate(submissionId, {
          reviewStatus,
          reviewStartedAt,
        });
      }

      const totalMarks = getTotalMarks(submission);
      const marksGiven = getMarksGiven(submission);

      const response = {
        _id: submission._id,
        student: {
          id: submission.studentId._id,
          name: buildStudentName(submission.studentId),
          email: submission.studentId.email,
          profilePic: submission.studentId.profilePic,
        },
        assignment: {
          name: submission.name || 'Untitled Assignment',
          type: submission.type,
          weightage: submission.weightage || 0,
          course: submission.lessonPlanId?.title || 'Unknown Course',
          description: submission.lessonPlanId?.description || '',
        },
        submission: {
          uploadedFiles: submission.uploadUrls || [],
          submittedAt: submission.submittedAt || submission.completedAt,
          dueAt: submission.dueAt,
          isLate:
            (submission.submittedAt || submission.completedAt) && submission.dueAt
              ? new Date(submission.submittedAt || submission.completedAt) >
                new Date(submission.dueAt)
              : false,
        },
        status: submission.status,
        reviewStatus,
        grading: {
          totalMarks,
          marksGiven: marksGiven ?? null,
          grade: submission.grade === 'pending' ? null : submission.grade,
        },
        feedback: {
          collaborative: submission.collaborativeFeedback || submission.feedback || '',
          privateNotes: submission.privateNotes || '',
          pageComments: submission.pageComments || [],
        },
        changeRequests: submission.changeRequests || [],
        review: {
          startedAt: reviewStartedAt,
          reviewedAt: submission.reviewedAt,
          reviewedBy: submission.reviewedBy
            ? {
                id: submission.reviewedBy._id,
                name: buildStudentName(submission.reviewedBy),
              }
            : null,
          lastSavedAt: submission.lastSavedAt,
          draftSaved: submission.draftSaved,
        },
      };

      return res.status(200).json(response);
    } catch (error) {
      console.error('Error fetching submission for review:', error);
      return res.status(500).json({
        message: 'Failed to fetch submission',
        error: error.message,
      });
    }
  };

  const saveReviewProgress = async (req, res) => {
    try {
      if (!ensureEducatorAccess(req, res)) return undefined;

      const { submissionId } = req.params;
      const { collaborativeFeedback, privateNotes, marksGiven } = req.body;

      if (!mongoose.Types.ObjectId.isValid(submissionId)) {
        return res.status(400).json({ message: 'Invalid submission ID' });
      }

      // pageComments must go through dedicated comment routes (ownership-checked).
      if (req.body.pageComments !== undefined) {
        return res.status(400).json({
          message: 'pageComments cannot be updated via progress; use the comments endpoints',
        });
      }

      const existing = await EducationTask.findById(submissionId);
      if (!existing) {
        return res.status(404).json({ message: 'Submission not found' });
      }

      if (!ensureReviewableStatus(existing, res, { allowGraded: false })) return undefined;

      const updates = {
        lastSavedAt: new Date(),
        draftSaved: true,
      };

      if (collaborativeFeedback !== undefined) {
        updates.collaborativeFeedback = collaborativeFeedback;
        updates.feedback = collaborativeFeedback;
      }
      if (privateNotes !== undefined) {
        updates.privateNotes = privateNotes;
      }

      if (marksGiven !== undefined) {
        const validation = validateMarksGiven(marksGiven, getTotalMarks(existing));
        if (!validation.ok) {
          return res.status(400).json({ message: validation.message });
        }
        updates.marksGiven = marksGiven;
        updates.marks = marksGiven;
        // Keep letter grade in sync while still drafting.
        updates.grade = calculateGrade(marksGiven, getTotalMarks(existing));
      }

      const mutableStatuses = [...MUTABLE_REVIEW_STATUSES];

      // Atomic lifecycle guard: reject stale drafts that race a final submit.
      if (
        existing.reviewStatus === 'pending_review' ||
        existing.reviewStatus === 'not_submitted' ||
        !existing.reviewStatus
      ) {
        updates.reviewStatus = 'in_review';
        updates.reviewStartedAt = new Date();
      }

      const updated = await EducationTask.findOneAndUpdate(
        {
          _id: submissionId,
          status: { $in: mutableStatuses },
          reviewStatus: { $nin: ['graded'] },
        },
        { $set: updates },
        { new: true },
      );

      if (!updated) {
        return res.status(409).json({
          message:
            'Cannot save progress: review has already been finalized or is no longer editable',
        });
      }

      return res.status(200).json({
        message: 'Progress saved successfully',
        savedAt: updates.lastSavedAt,
      });
    } catch (error) {
      console.error('Error saving progress:', error);
      return res.status(500).json({
        message: 'Failed to save progress',
        error: error.message,
      });
    }
  };

  const addPageComment = async (req, res) => {
    try {
      if (!ensureEducatorAccess(req, res)) return undefined;

      const { submissionId } = req.params;
      const { pageNumber, comment, isPrivate } = req.body;

      if (!mongoose.Types.ObjectId.isValid(submissionId)) {
        return res.status(400).json({ message: 'Invalid submission ID' });
      }

      if (comment === undefined || comment === null || String(comment).trim() === '') {
        return res.status(400).json({
          message: 'Page number and comment are required',
        });
      }

      const pageValidation = validatePageNumber(pageNumber);
      if (!pageValidation.ok) {
        return res.status(400).json({ message: pageValidation.message });
      }

      const submission = await EducationTask.findById(submissionId);

      if (!submission) {
        return res.status(404).json({ message: 'Submission not found' });
      }

      if (!ensureReviewableStatus(submission, res, { allowGraded: false })) return undefined;

      const newComment = {
        pageNumber: pageValidation.value,
        comment: String(comment).trim(),
        isPrivate: isPrivate || false,
        createdBy: req.body.requestor.requestorId,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      submission.pageComments.push(newComment);
      submission.lastSavedAt = new Date();
      submission.draftSaved = true;
      maybeStartReview(submission);

      await submission.save();
      await submission.populate('pageComments.createdBy', 'firstName lastName');

      const addedComment = submission.pageComments[submission.pageComments.length - 1];

      return res.status(201).json({
        message: 'Comment added successfully',
        comment: addedComment,
      });
    } catch (error) {
      console.error('Error adding page comment:', error);
      return res.status(500).json({
        message: 'Failed to add comment',
        error: error.message,
      });
    }
  };

  const updatePageComment = async (req, res) => {
    try {
      if (!ensureEducatorAccess(req, res)) return undefined;

      const { submissionId, commentId } = req.params;
      const { comment, isPrivate } = req.body;

      if (
        !mongoose.Types.ObjectId.isValid(submissionId) ||
        !mongoose.Types.ObjectId.isValid(commentId)
      ) {
        return res.status(400).json({ message: 'Invalid IDs' });
      }

      const submission = await EducationTask.findById(submissionId);

      if (!submission) {
        return res.status(404).json({ message: 'Submission not found' });
      }

      if (!ensureReviewableStatus(submission, res, { allowGraded: false })) return undefined;

      const commentToUpdate = submission.pageComments.id(commentId);

      if (!commentToUpdate) {
        return res.status(404).json({ message: 'Comment not found' });
      }

      if (
        !commentToUpdate.createdBy ||
        commentToUpdate.createdBy.toString() !== req.body.requestor.requestorId.toString()
      ) {
        return res.status(403).json({ message: 'Unauthorized to update this comment' });
      }

      if (comment !== undefined) {
        if (typeof comment !== 'string' || comment.trim() === '') {
          return res.status(400).json({ message: 'Comment cannot be empty' });
        }
        commentToUpdate.comment = comment.trim();
      }
      if (isPrivate !== undefined) commentToUpdate.isPrivate = isPrivate;
      commentToUpdate.updatedAt = new Date();
      submission.lastSavedAt = new Date();

      await submission.save();

      return res.status(200).json({
        message: 'Comment updated successfully',
        comment: commentToUpdate,
      });
    } catch (error) {
      console.error('Error updating page comment:', error);
      return res.status(500).json({
        message: 'Failed to update comment',
        error: error.message,
      });
    }
  };

  const deletePageComment = async (req, res) => {
    try {
      if (!ensureEducatorAccess(req, res)) return undefined;

      const { submissionId, commentId } = req.params;

      if (
        !mongoose.Types.ObjectId.isValid(submissionId) ||
        !mongoose.Types.ObjectId.isValid(commentId)
      ) {
        return res.status(400).json({ message: 'Invalid IDs' });
      }

      const submission = await EducationTask.findById(submissionId);

      if (!submission) {
        return res.status(404).json({ message: 'Submission not found' });
      }

      if (!ensureReviewableStatus(submission, res, { allowGraded: false })) return undefined;

      const commentToDelete = submission.pageComments.id(commentId);
      if (!commentToDelete) {
        return res.status(404).json({ message: 'Comment not found' });
      }

      if (
        !commentToDelete.createdBy ||
        commentToDelete.createdBy.toString() !== req.body.requestor.requestorId.toString()
      ) {
        return res.status(403).json({ message: 'Unauthorized to delete this comment' });
      }

      submission.pageComments.pull(commentId);
      submission.lastSavedAt = new Date();

      await submission.save();

      return res.status(200).json({
        message: 'Comment deleted successfully',
      });
    } catch (error) {
      console.error('Error deleting page comment:', error);
      return res.status(500).json({
        message: 'Failed to delete comment',
        error: error.message,
      });
    }
  };

  const submitFinalReview = async (req, res) => {
    try {
      const requestor = ensureEducatorAccess(req, res);
      if (!requestor) return undefined;

      const { submissionId } = req.params;
      const { action, collaborativeFeedback, privateNotes, marksGiven, grade } = req.body;

      if (!mongoose.Types.ObjectId.isValid(submissionId)) {
        return res.status(400).json({ message: 'Invalid submission ID' });
      }

      if (!action || !SUBMIT_ACTIONS.has(action)) {
        return res.status(400).json({
          message: 'Action must be either "mark_as_graded" or "request_changes"',
        });
      }

      const submission = await EducationTask.findById(submissionId);

      if (!submission) {
        return res.status(404).json({ message: 'Submission not found' });
      }

      // Allow re-grading / requesting changes on already-graded items, but not on never-submitted.
      if (!ensureReviewableStatus(submission, res)) return undefined;

      const now = new Date();
      const reviewerId = resolveReviewerId(requestor.requestorId);
      const actionResult =
        action === 'mark_as_graded'
          ? applyMarkAsGraded(submission, { marksGiven, grade, reviewerId, now })
          : applyRequestChanges(submission, { collaborativeFeedback, reviewerId, now });

      if (actionResult) {
        return res.status(actionResult.status).json({ message: actionResult.error });
      }

      if (collaborativeFeedback) {
        submission.collaborativeFeedback = collaborativeFeedback;
        submission.feedback = collaborativeFeedback;
      }
      if (privateNotes) submission.privateNotes = privateNotes;
      submission.lastSavedAt = now;

      await submission.save();

      const populatedSubmission = await EducationTask.findById(submission._id)
        .populate('studentId', 'firstName lastName email')
        .populate('lessonPlanId', 'title')
        .lean();

      return res.status(200).json({
        message:
          action === 'mark_as_graded'
            ? 'Submission graded successfully'
            : 'Changes requested successfully',
        submission: {
          _id: submission._id,
          status: submission.status,
          reviewStatus: submission.reviewStatus,
          grade: submission.grade,
          marksGiven: submission.marksGiven ?? null,
          studentName: buildStudentName(populatedSubmission?.studentId),
          assignmentName: submission.name || populatedSubmission?.lessonPlanId?.title || 'Untitled',
        },
      });
    } catch (error) {
      console.error('Error submitting final review:', error);
      return res.status(500).json({
        message: 'Failed to submit review',
        error: error.message,
      });
    }
  };

  return {
    getSubmissionForReview,
    saveReviewProgress,
    addPageComment,
    updatePageComment,
    deletePageComment,
    submitFinalReview,
  };
};

module.exports = educationTaskReviewController;
