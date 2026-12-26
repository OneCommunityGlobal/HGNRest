const mongoose = require('mongoose');
const Progress = require('../models/progress');
const UserProfile = require('../models/userProfile');
const EducationTask = require('../models/educationTask');
const { getReportScope } = require('../services/educationPortal/reportScopeService');
const {
  getReportRange,
  getProgressOverTime,
} = require('../services/educationPortal/reportProgressService');
require('../models/lessonPlan');

// Statuses that always appear in the report, even with a count of 0.
const KNOWN_TASK_STATUSES = [
  'assigned',
  'in_progress',
  'submitted',
  'changes_requested',
  'completed',
  'graded',
];
const DONE_STATUSES = new Set(['completed', 'graded']);

// "Assigned", " in progress " and "changes-requested" are counted as
// "assigned", "in_progress" and "changes_requested". A missing status is "unknown".
function normalizeStatus(status) {
  if (typeof status !== 'string' || !status.trim()) return 'unknown';
  return status
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

const isDone = (task) => DONE_STATUSES.has(normalizeStatus(task.status));

const studentReportController = function () {
  // --- Helper Functions (Logic remains the same, just keeping them organized) ---

  function calculateTaskStatistics(tasks) {
    // Count every status, so the breakdown always adds up to the number of tasks.
    const byStatus = Object.fromEntries(KNOWN_TASK_STATUSES.map((status) => [status, 0]));
    tasks.forEach((task) => {
      const status = normalizeStatus(task.status);
      byStatus[status] = (byStatus[status] || 0) + 1;
    });

    const byType = {
      read: tasks.filter((t) => t.type === 'read').length,
      write: tasks.filter((t) => t.type === 'write').length,
      practice: tasks.filter((t) => t.type === 'practice').length,
      quiz: tasks.filter((t) => t.type === 'quiz').length,
      project: tasks.filter((t) => t.type === 'project').length,
    };

    const totalHoursLogged = tasks.reduce((sum, t) => sum + (t.loggedHours || 0), 0);
    return {
      byStatus,
      byType,
      totalHoursLogged,
      avgHoursPerTask: tasks.length > 0 ? totalHoursLogged / tasks.length : 0,
    };
  }

  function calculateProgressStats(progress) {
    const completed = progress.filter((p) => p.status === 'completed');
    const grades = progress
      .filter((p) => p.grade && p.grade !== 'pending')
      .map((p) => {
        const gradeMap = { A: 4, B: 3, C: 2, D: 1, F: 0 };
        return gradeMap[p.grade] || 0;
      });

    return {
      totalAttempts: progress.length,
      completedAttempts: completed.length,
      completionRate:
        progress.length > 0 ? Math.round((completed.length / progress.length) * 100) : 0,
      averageScore:
        grades.length > 0 ? (grades.reduce((a, b) => a + b, 0) / grades.length).toFixed(2) : 0,
      gradeDistribution: {
        A: progress.filter((p) => p.grade === 'A').length,
        B: progress.filter((p) => p.grade === 'B').length,
        C: progress.filter((p) => p.grade === 'C').length,
        D: progress.filter((p) => p.grade === 'D').length,
        F: progress.filter((p) => p.grade === 'F').length,
      },
    };
  }

  function calculateAverageGrade(tasks) {
    const gradedTasks = tasks.filter((t) => t.grade && t.grade !== 'pending');
    if (gradedTasks.length === 0) return 'N/A';
    const gradeMap = { A: 4, B: 3, C: 2, D: 1, F: 0 };
    const average =
      gradedTasks.reduce((sum, t) => sum + (gradeMap[t.grade] || 0), 0) / gradedTasks.length;
    const gradeScale = { 4: 'A', 3: 'B', 2: 'C', 1: 'D', 0: 'F' };
    return gradeScale[Math.round(average)] || 'N/A';
  }

  function getLessonCompletionSummary(tasks) {
    const lessonMap = {};
    tasks.forEach((task) => {
      const lessonId = task.lessonPlanId?._id;
      if (!lessonId) return;
      if (!lessonMap[lessonId]) {
        lessonMap[lessonId] = {
          lessonId,
          title: task.lessonPlanId.title,
          theme: task.lessonPlanId.theme,
          totalTasks: 0,
          completedTasks: 0,
        };
      }
      lessonMap[lessonId].totalTasks += 1;
      if (isDone(task)) {
        lessonMap[lessonId].completedTasks += 1;
      }
    });

    return Object.values(lessonMap).map((lesson) => ({
      ...lesson,
      completionPercentage:
        lesson.totalTasks > 0 ? Math.round((lesson.completedTasks / lesson.totalTasks) * 100) : 0,
    }));
  }

  function buildProgressTimeline(tasks, progress) {
    const combined = [
      ...tasks.map((t) => ({
        type: 'task',
        date: t.completedAt || t.assignedAt,
        title: t.type,
        status: normalizeStatus(t.status),
      })),
      ...progress.map((p) => ({
        type: 'progress',
        date: p.lastUpdated,
        title: p.atomId?.name || 'Progress Update',
        status: p.status,
      })),
    ];
    return combined.sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 20);
  }

  // --- Core Data Builder (The Single Source of Truth) ---

  async function buildStudentReportData(studentId, startDate, endDate) {
    const dateFilter = {};
    if (startDate && endDate) {
      dateFilter.createdAt = { $gte: new Date(startDate), $lte: new Date(endDate) };
    }

    const [tasks, progress, student] = await Promise.all([
      EducationTask.find({ studentId, ...dateFilter })
        .populate('lessonPlanId', 'title theme')
        .populate('atomIds', 'name')
        .lean(),
      Progress.find({ studentId, ...dateFilter })
        .populate('atomId', 'name')
        .lean(),
      UserProfile.findById(studentId).select('firstName lastName email grade role').lean(),
    ]);

    if (!student) return null;

    const taskStats = calculateTaskStatistics(tasks);
    const progressStats = calculateProgressStats(progress);
    const doneCount = tasks.filter(isDone).length;

    const report = {
      studentInfo: {
        id: student._id,
        firstName: student.firstName,
        lastName: student.lastName,
        email: student.email,
        grade: student.grade,
        role: student.role,
      },
      reportPeriod: {
        startDate: startDate || 'All Time',
        endDate: endDate || 'Present',
        generatedAt: new Date(),
      },
      taskPerformance: taskStats,
      progressMetrics: progressStats,
      lessonCompletionSummary: getLessonCompletionSummary(tasks),
      overallPerformanceSummary: {
        totalTasksAssigned: tasks.length,
        totalTasksCompleted: doneCount,
        averageGrade: calculateAverageGrade(tasks),
        completionPercentage: tasks.length > 0 ? Math.round((doneCount / tasks.length) * 100) : 0,
        averageAssessmentScore: progressStats.averageScore,
      },
      timeline: buildProgressTimeline(tasks, progress),
    };

    return { report, tasks, progress };
  }

  // --- Route Handlers (Now very slim) ---

  const getStudentReport = async (req, res) => {
    try {
      const { studentId } = req.params;
      const { startDate, endDate } = req.query;

      if (!mongoose.Types.ObjectId.isValid(studentId)) {
        return res.status(400).json({ error: 'Invalid Student ID' });
      }

      const range = getReportRange(req.query);
      const { studentIds } = await getReportScope(req.user);
      if (!studentIds.has(studentId.toLowerCase()))
        return res.status(404).json({ error: 'Student not found in reporting scope' });

      const data = await buildStudentReportData(studentId, startDate, endDate);
      if (!data) return res.status(404).json({ error: 'Student not found' });

      const progressOverTime = await getProgressOverTime([studentId], range);
      res.status(200).json({ ...data.report, progressOverTime });
    } catch (error) {
      res
        .status(error.status || 500)
        .json({ error: error.status ? error.message : 'Failed to generate report' });
    }
  };

  const getStudentReportExport = async (req, res) => {
    try {
      const { studentId } = req.params;
      const { startDate, endDate, format = 'json' } = req.query;

      if (!mongoose.Types.ObjectId.isValid(studentId))
        return res.status(400).json({ error: 'Invalid Student ID' });
      const { studentIds } = await getReportScope(req.user);
      if (!studentIds.has(studentId.toLowerCase()))
        return res.status(404).json({ error: 'Student not found in reporting scope' });

      const data = await buildStudentReportData(studentId, startDate, endDate);
      if (!data) return res.status(404).json({ error: 'Student not found' });

      const exportData = {
        ...data.report,
        tasks: data.tasks.map((t) => ({
          id: t._id,
          type: t.type,
          status: normalizeStatus(t.status),
          grade: t.grade,
        })),
        progress: data.progress.map((p) => ({ id: p._id, atom: p.atomId?.name, status: p.status })),
      };

      res.status(200).json({ success: true, format, data: exportData });
    } catch (error) {
      res.status(500).json({ error: 'Failed to export report' });
    }
  };

  return { getStudentReport, getStudentReportExport };
};

module.exports = studentReportController;
