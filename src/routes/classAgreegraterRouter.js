// routes/classAggregationRouter.js
const express = require('express');
const mongoose = require('mongoose');

const router = express.Router();
const {
  calculateStudentScore,
  performanceCategory,
} = require('../controllers/ClassAggregation/classAggregationController');
const {
  requireReportAccess,
  getReportScope,
} = require('../services/educationPortal/reportScopeService');
const {
  getReportRange,
  getProgressOverTime,
} = require('../services/educationPortal/reportProgressService');

async function getStudentData(studentIds) {
  const { db } = mongoose.connection;
  const ids = studentIds.map((id) => new mongoose.Types.ObjectId(id));
  const [profiles, metrics] = await Promise.all([
    db
      .collection('education_student_profiles')
      .find({ _id: { $in: ids } })
      .toArray(),
    db
      .collection('studentMetrics')
      .find({ studentId: { $in: ids } })
      .toArray(),
  ]);
  return {
    profiles: new Map(profiles.map((profile) => [String(profile._id), profile])),
    metrics: new Map(metrics.map((record) => [String(record.studentId), record.metrics])),
  };
}

router.get('/overview', requireReportAccess, async (req, res) => {
  try {
    const range = getReportRange(req.query);
    const { groups, students, studentIds } = await getReportScope(req.user);
    const progressOverTime = await getProgressOverTime([...studentIds], range);
    return res.json({ classes: groups, students, progressOverTime });
  } catch (err) {
    return res
      .status(err.status || 500)
      .json({ error: err.status ? err.message : 'Internal server error' });
  }
});

// ---------------------- GET /educator/reports/class/:classId ----------------------
router.get('/class/:classId', requireReportAccess, async (req, res) => {
  try {
    const { classId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(classId))
      return res.status(400).json({ error: 'Invalid class ID' });
    const range = getReportRange(req.query);
    const scope = await getReportScope(req.user);
    const group = scope.groups.find((item) => String(item._id) === classId.toLowerCase());
    if (!group) return res.status(404).json({ error: 'Class not found in reporting scope' });

    const studentIds = [...scope.classStudents.get(String(group._id))];

    const [studentData, progressOverTime] = await Promise.all([
      getStudentData(studentIds),
      getProgressOverTime(studentIds, range),
    ]);
    const students = studentIds.map((studentId) => {
      const profile = studentData.profiles.get(studentId);
      const metrics = studentData.metrics.get(studentId) || null;
      const score = calculateStudentScore(profile, metrics);

      return {
        studentId,
        educator: profile?.educator,
        progressSummary: profile?.progressSummary,
        subjects: profile?.subjects,
        metrics,
        score,
        performance: performanceCategory(score),
      };
    });

    const validScores = students.map(({ score }) => score).filter(Number.isFinite);
    const classPerformance = validScores.length
      ? validScores.reduce((sum, score) => sum + score, 0) / validScores.length
      : 0;

    res.json({
      classId,
      className: group.name,
      totalStudents: students.length,
      classPerformance,
      performanceCategory: performanceCategory(classPerformance),
      students,
      progressOverTime,
    });
  } catch (err) {
    console.error(err);
    res
      .status(err.status || 500)
      .json({ error: err.status ? err.message : 'Internal server error' });
  }
});

module.exports = router;
