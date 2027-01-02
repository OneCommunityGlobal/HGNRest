const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const StudentTask = require('../models/bmdashboard/studentTask');
const StudentAtom = require('../models/studentAtom');
const EducationTask = require('../models/educationTask');
const UserProfile = require('../models/userProfile');
const Task = require('../models/task');
const LessonPlan = require('../models/lessonPlan');
// Registered here so populate() works regardless of which router loaded first
require('../models/atom');
require('../models/subject');
const { uploadFileToAzureBlobStorage } = require('../utilities/AzureBlobImages');
const config = require('../config');
const localFiles = require('../utilities/localTaskFiles');

// Roles allowed to manage student task assignments
const STUDENT_TASK_ALLOWED_ROLES = new Set([
  'Administrator',
  'Owner',
  'Educator',
  'Program Manager',
]);
const STUDENT_TASK_STATUSES = new Set(['incomplete', 'in_progress', 'completed', 'graded']);

const hasStudentTaskAccess = (requestor) =>
  !!requestor?.role && STUDENT_TASK_ALLOWED_ROLES.has(requestor.role);

/**
 * Record atom progress when a student task is completed. StudentTask.taskId is a Task id,
 * so resolve the Task's atomId first; tasks without a linked atom have no atom progress.
 */
const markLinkedAtomCompleted = async (studentTask, requestor, completedAt) => {
  const linkedTask = await Task.findById(studentTask.taskId).select('atomId').lean();
  if (!linkedTask?.atomId) return null;

  return StudentAtom.findOneAndUpdate(
    { studentId: studentTask.studentId, atomId: linkedTask.atomId },
    {
      $set: { status: 'completed', completedAt },
      // assignedBy is required: on first insert, attribute it to the user completing the task
      $setOnInsert: { assignedBy: requestor?.requestorId },
    },
    { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
  );
};

const validateUploadFile = (file) => {
  const MAX_SIZE = 10 * 1024 * 1024;
  if (file.size > MAX_SIZE) {
    return 'File size exceeds 10 MB limit';
  }
  const allowedMimeTypes = [
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document', // DOCX
    'text/plain',
    'image/jpeg',
    'image/png',
    'image/gif',
  ];
  if (!allowedMimeTypes.includes(file.mimetype)) {
    return 'Invalid file type. Only PDF, DOCX, TXT, and images are allowed.';
  }
  return null;
};

const toUploadResponse = (upload) => {
  const plain = typeof upload?.toObject === 'function' ? upload.toObject() : upload;
  return {
    id: plain._id ? String(plain._id) : plain.url,
    kind: plain.kind,
    url: plain.url,
    name: plain.name || plain.url,
    size: plain.size ?? null,
    mimeType: plain.mimeType || null,
    comment: plain.comment || '',
    uploadedAt: plain.uploadedAt || null,
  };
};

// Submissions saved before `uploads` existed only have a URL. Blob names look like
// tasks/<taskId>/<studentId>/<originalname>-<epochMs>, so recover the name and time from it.
const legacyUrlToUpload = (url) => {
  let lastSegment = url;
  let isBlob = false;
  try {
    const parsed = new URL(url);
    isBlob = parsed.pathname.includes('/tasks/');
    lastSegment = decodeURIComponent(parsed.pathname.split('/').pop() || url);
  } catch {
    // keep the raw value
  }

  if (!isBlob) {
    return {
      id: url,
      kind: 'link',
      url,
      name: url,
      size: null,
      mimeType: null,
      comment: '',
      uploadedAt: null,
    };
  }

  const match = lastSegment.match(/^(.*)-(\d{13})$/);
  return {
    id: url,
    kind: 'file',
    url,
    name: match ? match[1] : lastSegment,
    size: null,
    mimeType: null,
    comment: '',
    uploadedAt: match ? new Date(Number(match[2])) : null,
  };
};

const studentTaskController = function () {
  // Utility function to calculate deadline
  const calculateDeadline = (assignmentDate, offsetDays = 7) => {
    const deadline = new Date(assignmentDate);
    deadline.setDate(deadline.getDate() + offsetDays);
    return deadline;
  };

  // Create a new student task
  const createStudentTask = async (req, res) => {
    try {
      const { requestor } = req.body;
      if (!hasStudentTaskAccess(requestor)) {
        return res.status(403).json({
          error: 'Access restricted to admin, owner, educator, or program manager roles.',
        });
      }

      const {
        studentId,
        taskId,
        lessonPlanId,
        subject,
        colorLevel,
        activityGroup,
        teachingStrategy,
        lifeStrategy,
        isAutoAssigned,
        deadlineOffsetDays = 7,
      } = req.body;

      if (!studentId || !taskId || !lessonPlanId) {
        return res.status(400).json({
          error: 'studentId, taskId, and lessonPlanId are required',
        });
      }

      const objectIdFields = {
        studentId,
        taskId,
        lessonPlanId,
        ...(subject && { subject }),
        ...(activityGroup && { activityGroup }),
        ...(teachingStrategy && { teachingStrategy }),
        ...(lifeStrategy && { lifeStrategy }),
      };
      const invalidField = Object.keys(objectIdFields).find(
        (field) => !mongoose.Types.ObjectId.isValid(objectIdFields[field]),
      );
      if (invalidField) {
        return res.status(400).json({ error: `${invalidField} is not a valid id` });
      }

      if (!Number.isFinite(Number(deadlineOffsetDays))) {
        return res.status(400).json({ error: 'deadlineOffsetDays must be a number' });
      }

      const [student, task, lessonPlan] = await Promise.all([
        UserProfile.findById(studentId).select('_id'),
        Task.findById(taskId).select('_id'),
        LessonPlan.findById(lessonPlanId).select('_id'),
      ]);
      if (!student) return res.status(404).json({ error: 'studentId does not exist' });
      if (!task) return res.status(404).json({ error: 'taskId does not exist' });
      if (!lessonPlan) return res.status(404).json({ error: 'lessonPlanId does not exist' });

      const existingAssignment = await StudentTask.findOne({ studentId, taskId });
      if (existingAssignment) {
        return res.status(409).json({ error: 'This task is already assigned to this student' });
      }

      const assignment = new StudentTask({
        studentId,
        taskId,
        lessonPlanId,
        subject,
        colorLevel,
        activityGroup,
        teachingStrategy,
        lifeStrategy,
        isAutoAssigned,
        status: 'incomplete',
        assignment_timestamp: new Date(),
        deadline: calculateDeadline(new Date(), Number(deadlineOffsetDays)),
      });

      await assignment.save();

      res.status(201).json({
        message: 'Task assigned successfully',
        assignment,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  };

  // Get all student tasks
  const getAllStudentTasks = async (req, res) => {
    try {
      if (!hasStudentTaskAccess(req.body.requestor)) {
        return res.status(403).json({
          error: 'Access restricted to admin, owner, educator, or program manager roles.',
        });
      }

      const tasks = await StudentTask.find();
      res.json(tasks);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  };

  // Get tasks for a specific student
  const getTasksByStudent = async (req, res) => {
    try {
      if (!hasStudentTaskAccess(req.body.requestor)) {
        return res.status(403).json({
          error: 'Access restricted to admin, owner, educator, or program manager roles.',
        });
      }

      const { studentId } = req.params;
      if (!mongoose.Types.ObjectId.isValid(studentId)) {
        return res.status(400).json({ error: 'studentId is not a valid id' });
      }

      const tasks = await StudentTask.find({ studentId });
      res.json(tasks);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  };

  // Update task status
  const updateStudentTask = async (req, res) => {
    try {
      if (!hasStudentTaskAccess(req.body.requestor)) {
        return res.status(403).json({
          error: 'Access restricted to admin, owner, educator, or program manager roles.',
        });
      }

      const { id } = req.params;
      const { status } = req.body;

      if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({ error: 'id is not a valid id' });
      }
      if (!STUDENT_TASK_STATUSES.has(status)) {
        return res.status(400).json({
          error: `status must be one of: ${[...STUDENT_TASK_STATUSES].join(', ')}`,
        });
      }

      const isCompleted = status === 'completed';
      const now = new Date();

      // completedAt is only meaningful for completed tasks; clear it on any other status
      const task = await StudentTask.findByIdAndUpdate(
        id,
        { status, updatedAt: now, completedAt: isCompleted ? now : null },
        { new: true, runValidators: true },
      );

      if (!task) return res.status(404).json({ message: 'Task not found' });

      if (isCompleted) {
        await markLinkedAtomCompleted(task, req.body.requestor, now);
      }

      res.json({ message: 'Task updated successfully', task });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  };

  const groupTasks = (tasks) => {
    const grouped = {};

    tasks.forEach((task) => {
      // Add null checks to prevent undefined grouping
      const subjectKey = task.subject?.name || 'Unknown Subject';
      const colorKey = task.color_level || 'unknown';
      const activityKey = task.activity_group || 'Unassigned';

      if (!grouped[subjectKey]) {
        grouped[subjectKey] = {
          subject: task.subject,
          colorLevels: {},
        };
      }

      if (!grouped[subjectKey].colorLevels[colorKey]) {
        grouped[subjectKey].colorLevels[colorKey] = {
          color_level: colorKey,
          difficulty_level: task.difficulty_level,
          activityGroups: {},
        };
      }

      if (!grouped[subjectKey].colorLevels[colorKey].activityGroups[activityKey]) {
        grouped[subjectKey].colorLevels[colorKey].activityGroups[activityKey] = {
          activity_group: activityKey,
          tasks: [],
        };
      }

      grouped[subjectKey].colorLevels[colorKey].activityGroups[activityKey].tasks.push(task);
    });

    return grouped;
  };

  const calculateProgress = (tasks) => {
    const totalTasks = tasks.length;
    if (totalTasks === 0) {
      return {
        totalTasks: 0,
        completedTasks: 0,
        progressPercent: 0,
        statusBreakdown: {},
      };
    }

    const statusCounts = {};
    let completedTasks = 0;

    tasks.forEach((task) => {
      const { status } = task;
      statusCounts[status] = (statusCounts[status] || 0) + 1;

      if (status === 'completed' || status === 'graded') {
        completedTasks += 1;
      }
    });

    return {
      totalTasks,
      completedTasks,
      progressPercent: Math.round((completedTasks / totalTasks) * 100),
      statusBreakdown: statusCounts,
    };
  };

  const getStudentTasks = async (req, res) => {
    try {
      const studentId = req.user?.requestorId;

      if (!studentId) {
        return res.status(400).json({ error: 'Student ID is required' });
      }

      // Using EducationTask model with aggregation adapted for educationTask schema
      const studentTasks = await EducationTask.aggregate([
        {
          $match: {
            studentId: mongoose.Types.ObjectId(studentId),
          },
        },
        {
          $lookup: {
            from: 'lessonplans',
            localField: 'lessonPlanId',
            foreignField: '_id',
            as: 'lessonPlan',
          },
        },
        {
          $unwind: '$lessonPlan',
        },
        {
          $lookup: {
            from: 'atoms',
            localField: 'atomIds',
            foreignField: '_id',
            as: 'atoms',
          },
        },
        {
          $addFields: {
            // Get the first atom for grouping purposes (to avoid task duplication)
            firstAtom: { $arrayElemAt: ['$atoms', 0] },
            // Get all subjects from all atoms
            allSubjects: {
              $map: {
                input: '$atoms',
                as: 'atom',
                in: '$$atom.subjectId',
              },
            },
          },
        },
        {
          $lookup: {
            from: 'subjects',
            localField: 'firstAtom.subjectId',
            foreignField: '_id',
            as: 'subject',
          },
        },
        {
          $unwind: {
            path: '$subject',
            preserveNullAndEmptyArrays: true,
          },
        },
        {
          $addFields: {
            // Use first atom for difficulty grouping to avoid duplication
            color_level: {
              $cond: {
                if: { $ne: ['$firstAtom.difficulty', null] },
                then: '$firstAtom.difficulty',
                else: '$firstAtom.color_level',
              },
            },
            difficulty_level: {
              $cond: {
                if: { $ne: ['$firstAtom.difficulty', null] },
                then: '$firstAtom.difficulty',
                else: '$firstAtom.color_level',
              },
            },
            activity_group: { $ifNull: ['$lessonPlan.activityGroup', 'Unassigned'] },
          },
        },
        {
          $project: {
            _id: 1,
            name: 1,
            studentId: 1,
            lessonPlanId: 1,
            atomIds: 1,
            type: 1,
            status: 1,
            assignedAt: 1,
            dueAt: 1,
            completedAt: 1,
            uploadUrls: 1,
            grade: 1,
            feedback: 1,
            suggestedTotalHours: { $ifNull: ['$suggestedTotalHours', 0] },
            loggedHours: { $ifNull: ['$loggedHours', 0] },
            lessonPlan: {
              _id: '$lessonPlan._id',
              title: '$lessonPlan.title',
              theme: '$lessonPlan.theme',
            },
            subject: {
              _id: '$subject._id',
              name: '$subject.name',
              description: '$subject.description',
              color: '$subject.color',
            },
            color_level: 1,
            difficulty_level: 1,
            atom: {
              _id: { $ifNull: ['$firstAtom._id', null] },
              name: { $ifNull: ['$firstAtom.name', 'Unknown Atom'] },
              difficulty: {
                $cond: {
                  if: { $ne: ['$firstAtom.difficulty', null] },
                  then: '$firstAtom.difficulty',
                  else: '$firstAtom.color_level',
                },
              },
            },
            activity_group: 1,
          },
        },
        {
          $sort: {
            dueAt: 1,
            'subject.name': 1,
            'atom.difficulty': 1,
          },
        },
      ]);

      const groupedTasks = groupTasks(studentTasks);
      const progressStats = calculateProgress(studentTasks);

      return res.status(200).json({
        tasks: groupedTasks,
        progress: progressStats,
        totalTasks: studentTasks.length,
      });
    } catch (error) {
      console.error('Error fetching student tasks:', error);
      return res.status(500).json({
        error: 'Internal server error',
      });
    }
  };

  /**
   * GET /student/tasks/:taskId
   * Returns one of the requestor's tasks with its lesson plan, atoms and sibling tasks.
   */
  const getStudentTaskById = async (req, res) => {
    try {
      const { taskId } = req.params;
      const studentId = req.user?.requestorId;

      if (!studentId || !mongoose.Types.ObjectId.isValid(studentId)) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      if (!mongoose.Types.ObjectId.isValid(taskId)) {
        return res.status(400).json({ error: 'Invalid Task ID' });
      }

      const ownerId = mongoose.Types.ObjectId(studentId);
      const task = await EducationTask.findOne({
        _id: mongoose.Types.ObjectId(taskId),
        studentId: ownerId,
      })
        .populate('lessonPlanId', 'title theme description')
        .populate({
          path: 'atomIds',
          select: 'name description difficulty subjectId',
          populate: { path: 'subjectId', select: 'name' },
        })
        .lean();

      if (!task) {
        return res.status(404).json({ error: 'Task not found' });
      }

      const { lessonPlanId: lessonPlan, atomIds: atoms, ...fields } = task;
      const lessonPlanTasks = lessonPlan
        ? await EducationTask.find({ lessonPlanId: lessonPlan._id, studentId: ownerId })
            .select('name type status dueAt')
            .sort({ dueAt: 1 })
            .lean()
        : [];

      return res.status(200).json({
        task: { ...fields, lessonPlan, atoms: atoms || [] },
        lessonPlanTasks,
      });
    } catch (error) {
      console.error('Error fetching student task:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  };

  const isValidURL = (url) => {
    try {
      // eslint-disable-next-line no-new
      new URL(url); // throws if invalid
      return true;
    } catch (err) {
      return false;
    }
  };

  /**
   * GET /student/tasks/:taskId/uploads
   * Returns the authenticated student's saved submissions for a task, newest first.
   */
  const getTaskUploads = async (req, res) => {
    try {
      const { taskId } = req.params;
      const studentId = req.body?.requestor?.requestorId || req.user?.requestorId;

      if (!studentId) {
        return res.status(401).json({ error: 'Unauthorized' });
      }
      if (!mongoose.Types.ObjectId.isValid(taskId)) {
        return res.status(400).json({ error: 'Invalid task ID' });
      }

      const task = await EducationTask.findOne({
        _id: mongoose.Types.ObjectId(taskId),
        studentId: mongoose.Types.ObjectId(studentId),
      })
        .select('uploads uploadUrls')
        .lean();

      if (!task) {
        return res.status(404).json({ error: 'Task not found' });
      }

      const uploads = (task.uploads || []).map(toUploadResponse);
      const knownUrls = new Set(uploads.map((u) => u.url));
      const legacy = (task.uploadUrls || [])
        .filter((url) => url && !knownUrls.has(url))
        .map(legacyUrlToUpload);

      const all = [...legacy, ...uploads].sort(
        (a, b) => new Date(b.uploadedAt || 0) - new Date(a.uploadedAt || 0),
      );

      return res.status(200).json({ taskId, uploads: all });
    } catch (error) {
      console.error('Error fetching task uploads:', error);
      return res.status(500).json({ error: 'Failed to load uploaded documents' });
    }
  };

  const downloadLocalFile = async (req, res) => {
    const { taskId, fileId } = req.params;
    if (!localFiles.enabled() || !mongoose.Types.ObjectId.isValid(taskId)) return res.sendStatus(404);
    let studentId;
    try {
      studentId = jwt.verify(req.header(config.REQUEST_AUTHKEY), config.JWT_SECRET).userid;
    } catch {
      return res.sendStatus(401);
    }
    if (!studentId) return res.sendStatus(401);
    try {
      const task = await EducationTask.findOne({
        _id: taskId,
        studentId,
        uploads: { $elemMatch: { kind: 'file', url: `local-task:${fileId}` } },
      }).select('_id').lean();
      if (!task) return res.sendStatus(404);
      const data = await localFiles.read(fileId);
      if (!data) return res.sendStatus(404);
      return res.set('Cache-Control', 'no-store').attachment().send(data);
    } catch {
      return res.sendStatus(500);
    }
  };

  const uploadFile = async (req, res) => {
    let localFile;
    try {
      const { taskId } = req.params;

      // Multer override the requestor id in the body, so I have to parse it again from the header
      const authToken = req.header(config.REQUEST_AUTHKEY);
      let payload = '';
      let studentId = '';
      try {
        payload = jwt.verify(authToken, config.JWT_SECRET);
        studentId = payload.userid;
      } catch (error) {
        res.status(401).json({ error: 'Invalid token' });
        return;
      }
      if (!taskId) {
        return res.status(400).json({ error: 'Task ID are required' });
      }
      if (!studentId) {
        return res.status(400).json({ error: 'Student ID are required' });
      }
      const task = await EducationTask.findOne({
        _id: mongoose.Types.ObjectId(taskId),
        studentId: mongoose.Types.ObjectId(studentId),
      });

      if (!task) {
        return res.status(404).json({ error: 'Task not found' });
      }
      if (task.type !== 'write' || !['assigned', 'in_progress'].includes(task.status)) {
        return res.status(400).json({ error: 'Only active write tasks support uploads' });
      }
      if (!Number.isFinite(task.suggestedTotalHours) || task.suggestedTotalHours < 0) {
        return res.status(400).json({ error: 'Task suggested hours are missing or invalid' });
      }
      let uploadedUrl = null;
      let uploadMeta = null;
      if (req.file) {
        const { file } = req;
        const fileError = validateUploadFile(file);
        if (fileError) return res.status(400).json({ error: fileError });

        const blobName = `tasks/${taskId}/${studentId}/${file.originalname}-${Date.now()}`;
        if (localFiles.useLocalStorage()) {
          localFile = await localFiles.write(file.buffer);
          uploadedUrl = localFile.url;
        } else {
          uploadedUrl = await uploadFileToAzureBlobStorage(file, blobName);
        }
        uploadMeta = {
          kind: 'file',
          name: file.originalname,
          size: file.size,
          mimeType: file.mimetype,
        };
      } else if (req.body.url) {
        if (!isValidURL(req.body.url)) {
          return res.status(400).json({ error: 'Please enter a valid url' });
        }
        uploadedUrl = req.body.url;
        uploadMeta = { kind: 'link', name: req.body.url };
      } else {
        return res.status(400).json({ error: 'A File or a link is required.' });
      }

      if (!uploadedUrl) {
        throw new Error('Upload did not return a file URL');
      }

      const comment = typeof req.body.comment === 'string' ? req.body.comment.trim() : '';
      const upload = {
        ...uploadMeta,
        url: uploadedUrl,
        ...(comment ? { comment } : {}),
        uploadedAt: new Date(),
      };

      task.status = 'completed';
      task.completedAt = Date.now();
      task.uploadUrls.push(uploadedUrl);
      if (!Array.isArray(task.uploads)) task.uploads = [];
      task.uploads.push(upload);
      await task.save();
      localFile = null;

      return res.json({
        upload: toUploadResponse(task.uploads[task.uploads.length - 1]),
        message: 'File uploaded successfully!',
        url: uploadedUrl,
        status: task.status,
        loggedHours: task.loggedHours,
        suggestedTotalHours: task.suggestedTotalHours,
        completedAt: task.completedAt,
        uploadUrls: task.uploadUrls,
      });
    } catch (error) {
      if (localFile) await localFile.remove().catch(console.error);
      console.error(error);
      res.status(500).json({ error: 'Internal Server Error. Upload failed' });
    }
  };

  /**
   * POST /student/tasks/:taskId/log-hours
   * Increments loggedHours for a task, capped at suggestedTotalHours.
   * Returns updated loggedHours and a canMarkDone eligibility flag.
   */
  const logHours = async (req, res) => {
    try {
      const { taskId } = req.params;
      const studentId = req.user?.requestorId;

      if (!studentId) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      if (!taskId || !mongoose.Types.ObjectId.isValid(taskId)) {
        return res.status(400).json({ error: 'Invalid Task ID' });
      }
      if (!studentId || !mongoose.Types.ObjectId.isValid(studentId)) {
        return res.status(400).json({ error: 'Invalid Student ID' });
      }

      const { hours } = req.body;
      if (!Number.isFinite(hours) || hours <= 0) {
        return res.status(400).json({ error: 'hours must be a positive number' });
      }

      const task = await EducationTask.findOne({
        _id: mongoose.Types.ObjectId(taskId),
        studentId: mongoose.Types.ObjectId(studentId),
      });

      if (!task) {
        return res.status(404).json({ error: 'Task not found or does not belong to you' });
      }

      if (!['read', 'write'].includes(task.type)) {
        return res.status(400).json({ error: 'Only read and write tasks support hours logging' });
      }
      if (!['assigned', 'in_progress'].includes(task.status)) {
        return res.status(400).json({ error: 'Cannot log hours for a task with this status' });
      }

      // Calculate from the stored value atomically and recheck eligibility at write time.
      const totalHours = { $add: [{ $ifNull: ['$loggedHours', 0] }, hours] };
      const suggestedHours = { $ifNull: ['$suggestedTotalHours', 0] };
      const updated = await EducationTask.findOneAndUpdate(
        {
          _id: mongoose.Types.ObjectId(taskId),
          studentId: mongoose.Types.ObjectId(studentId),
          type: task.type,
          status: { $in: ['assigned', 'in_progress'] },
        },
        [
          {
            $set: {
              loggedHours: {
                $cond: [
                  { $gt: [suggestedHours, 0] },
                  { $min: [totalHours, suggestedHours] },
                  totalHours,
                ],
              },
              status: 'in_progress',
            },
          },
        ],
        { new: true },
      );

      if (!updated) {
        return res
          .status(409)
          .json({ error: 'Task changed and is no longer eligible for logging' });
      }

      const canMarkDone =
        updated.type === 'read' &&
        updated.suggestedTotalHours > 0 &&
        updated.loggedHours >= updated.suggestedTotalHours;

      return res.status(200).json({
        message: 'Hours logged successfully',
        loggedHours: updated.loggedHours,
        suggestedTotalHours: updated.suggestedTotalHours,
        status: updated.status,
        canMarkDone,
      });
    } catch (error) {
      console.error('Error logging hours:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  };

  return {
    createStudentTask,
    getAllStudentTasks,
    getTasksByStudent,
    updateStudentTask,
    getStudentTasks,
    getStudentTaskById,
    uploadFile,
    getTaskUploads,
    downloadLocalFile,
    logHours,
  };
};

module.exports = studentTaskController;
