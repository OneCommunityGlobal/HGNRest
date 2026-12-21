/* eslint-disable import/order */
/* eslint-disable no-console */
/* eslint-disable no-plusplus */
const express = require('express');

const router = express.Router();
const educatorController = require('../controllers/educatorController');

const controller = educatorController();

const LessonPlan = require('../models/lessonPlan');
const EducationTask = require('../models/educationTask');
const UserProfile = require('../models/userProfile');
const LessonPlanLog = require('../models/lessonPlanLog');
const AtomTaskTemplate = require('../models/atomTaskTemplate');
const Atom = require('../models/atom');
const Progress = require('../models/progress');

const lessonPlanController = require('../controllers/lessonPlanController');
const { LESSON_PLAN_ROLES, canOnlyUseOwnLessonPlans } = require('../constants/lessonPlanRoles');

const lessonPlans = lessonPlanController();
// Global JWT middleware supplies requestor; the controller enforces roles and ownership.
router.post('/lesson-plans', lessonPlans.createLessonPlan);
router.patch('/lesson-plans/:id', lessonPlans.updateLessonPlan);

// A concurrent upsert can lose the unique-index race. Only accept that outcome
// after verifying the exact assignment exists; other database failures still fail.
const subTaskTypes = new Map([
  ['Write-only', 'write'],
  ['Read-only', 'read'],
  // Preserve the dashboard's previous missing-type fallback; keep the lesson-plan label unchanged.
  ['Offline entry', 'read'],
]);
const DUPLICATE_KEY_CODE = 11000;
const upsertAssignments = async (operations) => {
  try {
    return await EducationTask.bulkWrite(operations, { ordered: false });
  } catch (error) {
    const failures = error.writeErrors;
    if (
      !failures?.length ||
      !error.result ||
      error.result.getWriteConcernError?.() ||
      failures.some((failure) => failure.code !== DUPLICATE_KEY_CODE)
    )
      throw error;
    const existing = await Promise.all(
      failures.map((failure) => {
        const operation = operations[failure.index];
        return operation ? EducationTask.exists(operation.updateOne.filter) : false;
      }),
    );
    if (existing.some((found) => !found)) throw error;
    return error.result;
  }
};

const isObjectIdString = (value) => typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);

// Resolve raw references before population can hide dangling prerequisite IDs.
const uniqueReferenceIds = (references) => {
  if (!Array.isArray(references) || references.some((id) => !/^[a-f\d]{24}$/i.test(String(id)))) {
    throw new Error('Lesson plan contains an invalid prerequisite reference.');
  }
  return [...new Set(references.map((id) => String(id).toLowerCase()))];
};

const findReferencedDocuments = async (Model, ids) => {
  const documents = await Model.find({ _id: { $in: ids } });
  const foundIds = new Set(documents.map((document) => String(document._id).toLowerCase()));
  if (ids.some((id) => !foundIds.has(id))) {
    throw new Error('Lesson plan contains a missing prerequisite reference.');
  }
  return documents;
};

const getPlanPrerequisites = async (lessonPlan) => {
  const templateIds = uniqueReferenceIds(
    lessonPlan.atomTasks === undefined ? [] : lessonPlan.atomTasks,
  );
  if (!templateIds.length) return [];
  const templates = await findReferencedDocuments(AtomTaskTemplate, templateIds);
  const atomIds = uniqueReferenceIds(templates.map((template) => template.atomId));
  const atoms = await findReferencedDocuments(Atom, atomIds);
  const prerequisiteIds = uniqueReferenceIds(
    atoms.flatMap((atom) =>
      uniqueReferenceIds(atom.prerequisites === undefined ? [] : atom.prerequisites),
    ),
  );
  if (prerequisiteIds.length) await findReferencedDocuments(Atom, prerequisiteIds);
  return prerequisiteIds;
};

/**
 * @route   POST /api/educator/assign-tasks
 * @desc    Assigns all tasks from a lesson plan to eligible students.
 * @access  Private (Protected by authentication middleware)
 */
router.post('/assign-tasks', async (req, res) => {
  const { lessonPlanId, assignmentDate, isAutoAssigned } = req.body;
  // Global JWT middleware supplies this identity, matching lesson-plan save authorization.
  const { requestor } = req.body;
  if (
    !requestor ||
    typeof requestor.requestorId !== 'string' ||
    !/^[a-f\d]{24}$/i.test(requestor.requestorId) ||
    !requestor.role
  ) {
    return res.status(401).json({ message: 'Authentication required' });
  }
  if (!['Educator', 'Administrator', 'Owner'].includes(requestor.role)) {
    return res.status(403).json({ message: 'Educator or administrator access required' });
  }

  if (!lessonPlanId) {
    return res.status(400).json({ message: 'Request is missing lesson_plan_id.' });
  }

  try {
    const lessonPlan = await LessonPlan.findById(lessonPlanId);

    // Educators can assign only their own plans; administrators and owners retain access.
    if (
      lessonPlan &&
      requestor.role === 'Educator' &&
      String(lessonPlan.createdBy) !== requestor.requestorId
    ) {
      return res.status(403).json({ message: 'You may only assign your own lesson plans' });
    }

    if (!lessonPlan?.subTasks?.length) {
      return res
        .status(404)
        .json({ message: 'Lesson plan not found or it has no sub-tasks to assign.' });
    }

    if (lessonPlan.subTasks.some((subTask) => !subTaskTypes.has(subTask.type))) {
      return res.status(400).json({
        message: 'Lesson plan contains a subtask type without a supported assignment mapping.',
      });
    }

    const eligibleStudents = await UserProfile.find({
      'educationProfiles.student.cohortId': { $exists: true, $type: 'objectId' },
      isActive: true,
      role: { $nin: ['Administrator', 'Owner', 'Manager'] },
    });

    if (!eligibleStudents || eligibleStudents.length === 0) {
      return res.status(404).json({ message: 'No eligible students found to assign tasks to.' });
    }

    // Plan-level prerequisites apply to all subtasks; no subtask-to-atom relationship is assumed.
    const prerequisiteIds = await getPlanPrerequisites(lessonPlan);
    const prerequisiteResults = await Promise.all(
      eligibleStudents.map(async (student) => {
        if (!prerequisiteIds.length) return true;
        const completedProgress = await Progress.find({
          studentId: student._id,
          atomId: { $in: prerequisiteIds },
          status: 'completed',
        });
        const completedIds = new Set(
          completedProgress.map((progress) => String(progress.atomId).toLowerCase()),
        );
        return prerequisiteIds.every((id) => completedIds.has(id));
      }),
    );

    let assignedStudentCount = 0;
    let assignedCount = 0;
    let skippedCount = 0;
    const tasksToCreate = [];

    const assignerId = requestor.requestorId;

    eligibleStudents.forEach((student, index) => {
      const meetsPrerequisites = prerequisiteResults[index];

      if (meetsPrerequisites) {
        if (lessonPlan.subTasks && lessonPlan.subTasks.length > 0) {
          lessonPlan.subTasks.forEach((subTask) => {
            tasksToCreate.push({
              studentId: student._id,
              lessonPlanId,
              subTaskId: subTask._id,
              name: subTask.name,
              type: subTaskTypes.get(subTask.type),
              assignedAt: assignmentDate,
              dueAt: subTask.dueDate,
              title: subTask.name,
              assignedDate: assignmentDate,
              dueDate: subTask.dueDate,
              status: 'assigned',
              assignedBy: assignerId,
            });
          });
        } else {
          skippedCount++;
        }
      } else {
        skippedCount++;
      }
    });

    if (tasksToCreate.length > 0) {
      // Reject missing identity rather than inserting unprotected legacy-style records.
      if (tasksToCreate.some((task) => !/^[a-f\d]{24}$/i.test(String(task.subTaskId)))) {
        throw new Error('Lesson plan contains a subtask without a valid ID.');
      }
      const now = new Date();
      const operations = tasksToCreate.map((task) => ({
        updateOne: {
          filter: {
            lessonPlanId: task.lessonPlanId,
            studentId: task.studentId,
            subTaskId: task.subTaskId,
          },
          // Disable automatic updatedAt writes: repeat requests must not change existing tasks.
          update: { $setOnInsert: { ...task, createdAt: now, updatedAt: now } },
          upsert: true,
          timestamps: false,
          setDefaultsOnInsert: true,
        },
      }));
      const result = await upsertAssignments(operations);
      const inserted = result.getUpsertedIds();
      assignedCount = inserted.length;
      assignedStudentCount = new Set(
        inserted.map(({ index }) => String(tasksToCreate[index].studentId)),
      ).size;
    }

    await LessonPlanLog.create({
      lessonPlanId,
      editorId: assignerId,
      action: isAutoAssigned ? 'Auto-Assigned (On Save)' : 'Manual Assignment',
      details: `Assigned to ${assignedStudentCount} students. Skipped ${skippedCount}.`,
    });

    res.status(200).json({
      assignedCount,
      skippedCount,
    });
  } catch (error) {
    console.error('Task assignment failed');

    const errorMessage =
      process.env.NODE_ENV === 'production'
        ? 'An internal server error occurred while assigning tasks.'
        : `An internal server error occurred: ${error.message}`;

    res.status(500).json({ message: errorMessage });
  }
});

/**
 * @route   GET /api/educator/logs/:lessonPlanId
 * @desc    Get all assignment/edit logs for a specific lesson plan
 * @access  Educators and Managers for their own plans, Administrators and Owners for any plan
 */
router.get('/logs/:lessonPlanId', async (req, res) => {
  const { requestor } = req.body;
  const { lessonPlanId } = req.params;
  if (!requestor || !isObjectIdString(requestor.requestorId) || !requestor.role) {
    return res.status(401).json({ message: 'Authentication required' });
  }
  if (!LESSON_PLAN_ROLES.includes(requestor.role)) {
    return res.status(403).json({ message: 'You do not have access to lesson plan logs' });
  }
  if (!isObjectIdString(lessonPlanId)) {
    return res.status(400).json({ message: 'Invalid lesson plan ID' });
  }
  try {
    if (canOnlyUseOwnLessonPlans(requestor.role)) {
      const lessonPlan = await LessonPlan.findById(lessonPlanId);
      if (!lessonPlan) return res.status(404).json({ message: 'Lesson plan not found' });
      if (String(lessonPlan.createdBy) !== requestor.requestorId) {
        return res
          .status(403)
          .json({ message: 'You may only view logs for your own lesson plans' });
      }
    }
    // Only names are needed to show who made each change, so editor emails are not returned.
    const logs = await LessonPlanLog.find({ lessonPlanId })
      .populate('editorId', 'firstName lastName')
      .sort({ logDateTime: -1 }); // Show newest first
    res.status(200).json(logs);
  } catch (error) {
    console.error('Lesson plan log retrieval failed', error instanceof Error ? 'Error' : 'Unknown');
    res.status(500).json({ message: 'Error fetching logs' });
  }
});

router.post('/assign-atoms', controller.assignAtoms);
router.post('/evaluation-results/publish', controller.publishEvaluationResults);

module.exports = router;
