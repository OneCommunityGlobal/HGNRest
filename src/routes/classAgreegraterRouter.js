const express = require('express');
const mongoose = require('mongoose');
const StudentGroup = require('../models/studentGroup');
const {
  getClassPerformanceReport,
  performanceCategory,
} = require('../controllers/ClassAggregation/classAggregationController');

const router = express.Router();
const reportRoles = new Set(['educator', 'manager', 'administrator', 'admin', 'owner']);

router.get('/class/:classId', async (req, res) => {
  const { classId } = req.params;
  const { requestorId, role } = req.user ?? {};
  if (!requestorId) return res.status(401).json({ error: 'Unauthorized' });
  if (typeof role !== 'string' || !reportRoles.has(role.toLowerCase())) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  if (!mongoose.Types.ObjectId.isValid(classId)) {
    return res.status(400).json({ error: 'Invalid class ID' });
  }

  try {
    const group = await StudentGroup.findById(classId).select('name educator_id').lean();
    if (!group) return res.status(404).json({ error: 'Class not found' });
    if (String(group.educator_id) !== requestorId) {
      return res.status(403).json({ error: 'Unauthorized access to group' });
    }

    const { students, lessonThemes, classPerformance } = await getClassPerformanceReport(group._id);
    return res.json({
      classId,
      className: group.name,
      totalStudents: students.length,
      classPerformance,
      performanceCategory: performanceCategory(classPerformance),
      students,
      lessonThemes,
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
