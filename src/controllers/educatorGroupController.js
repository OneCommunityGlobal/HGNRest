const mongoose = require('mongoose');
const StudentGroup = require('../models/studentGroup');
const StudentGroupMember = require('../models/studentGroupMember');
const UserProfile = require('../models/userProfile');
const EducationTask = require('../models/educationTask');
const {
  buildClassPerformance,
  taskPerformancePipeline,
} = require('../services/educationPortal/classPerformanceService');

/**
 * Get all students (for educator selection UI)
 */
exports.getAllStudents = async (req, res) => {
  try {
    const students = await UserProfile.find({ role: 'student' })
      .select('_id firstName lastName')
      .sort({ firstName: 1 });

    res.status(200).json(students);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
};

/**
 * Create a new student group
 */
exports.createGroup = async (req, res) => {
  try {
    const currentUser = req.body.requestor;
    if (!currentUser?.requestorId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    const allowedRoles = ['Educator', 'Manager', 'Administrator', 'Owner'];
    if (!allowedRoles.includes(currentUser.role)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const { name, description, studentIds = [] } = req.body;
    if (!name) return res.status(400).json({ error: 'Group name is required' });

    const group = await StudentGroup.create({
      educator_id: currentUser.requestorId,
      name,
      description,
    });

    // Filter out invalid IDs and convert to ObjectId
    const members = studentIds.filter(Boolean).map((studentId) => ({
      group_id: group._id,
      student_id: mongoose.Types.ObjectId(studentId),
    }));

    if (members.length > 0) {
      // Use ordered: false to continue inserting even if duplicates exist
      await StudentGroupMember.insertMany(members, { ordered: false });
    }

    res.status(201).json(group);
  } catch (err) {
    console.error('CREATE GROUP ERROR:', err);
    res.status(400).json({ error: err.message });
  }
};
/**
 * Get all groups for logged-in educator
 */
exports.getGroups = async (req, res) => {
  try {
    const currentUser = req.body.requestor;
    if (!currentUser?.requestorId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const educatorId = new mongoose.Types.ObjectId(currentUser.requestorId);
    const groups = await StudentGroup.find({
      educator_id: educatorId,
    }).sort({ createdAt: -1 });

    res.status(200).json(groups);
  } catch (err) {
    console.error('GET GROUPS ERROR:', err);
    res.status(500).json({ error: err.message });
  }
};

async function getOwnedMembers(req, res) {
  const currentUser = req.body.requestor;
  const { groupId } = req.params;

  if (!currentUser?.requestorId) {
    res.status(401).json({ error: 'Unauthorized' });
    return null;
  }

  if (!mongoose.Types.ObjectId.isValid(groupId)) {
    res.status(400).json({ error: 'Invalid group ID' });
    return null;
  }

  const validGroupId = new mongoose.Types.ObjectId(groupId);
  const educatorId = new mongoose.Types.ObjectId(currentUser.requestorId);

  const group = await StudentGroup.findOne({
    _id: validGroupId,
    educator_id: educatorId,
  });

  if (!group) {
    res.status(403).json({ error: 'Unauthorized access to group' });
    return null;
  }

  return StudentGroupMember.find({
    group_id: validGroupId,
  }).populate('student_id', 'firstName lastName');
}

exports.getGroupMembers = async (req, res) => {
  try {
    const members = await getOwnedMembers(req, res);
    if (members) res.status(200).json(members);
  } catch (err) {
    console.error('GET GROUP MEMBERS ERROR:', err);
    res.status(400).json({ error: err.message });
  }
};

exports.getGroupPerformance = async (req, res) => {
  try {
    const members = await getOwnedMembers(req, res);
    if (!members) return;
    const students = members.map((member) => member.student_id).filter((student) => student?._id);
    const rows = students.length
      ? await EducationTask.aggregate(
          taskPerformancePipeline(students.map((student) => student._id)),
        )
      : [];
    res.status(200).json(buildClassPerformance(students, rows));
  } catch (err) {
    res.status(500).json({ error: 'Failed to load class performance' });
  }
};

/**
 * Add multiple students to a group safely
 */
exports.addMembers = async (req, res) => {
  try {
    const currentUser = req.body.requestor;
    const { groupId } = req.params;
    const { studentIds = [] } = req.body;

    if (!currentUser?.requestorId) return res.status(401).json({ error: 'Unauthorized' });
    if (!studentIds.length) return res.status(400).json({ error: 'No students provided' });

    if (!mongoose.Types.ObjectId.isValid(groupId)) {
      return res.status(400).json({ error: 'Invalid group ID' });
    }

    const validGroupId = new mongoose.Types.ObjectId(groupId);
    const educatorId = new mongoose.Types.ObjectId(currentUser.requestorId);

    // Find the group and verify ownership
    const group = await StudentGroup.findOne({
      _id: validGroupId,
      educator_id: educatorId,
    });
    if (!group) return res.status(403).json({ error: 'Unauthorized access to group' });

    // Filter valid ObjectIds
    const validIds = studentIds.filter((id) => mongoose.Types.ObjectId.isValid(id));
    if (!validIds.length) return res.status(400).json({ error: 'No valid student IDs provided' });

    // Get existing members of the group
    const existingMembers = await StudentGroupMember.find({ group_id: validGroupId }).select(
      'student_id',
    );
    const existingIds = new Set(existingMembers.map((m) => m.student_id.toString()));

    // Filter out students already in the group
    const newMembers = validIds
      .filter((id) => !existingIds.has(id))
      .map((id) => ({
        group_id: validGroupId,
        student_id: mongoose.Types.ObjectId(id),
      }));

    if (!newMembers.length) {
      return res.status(400).json({ error: 'All students are already in the group' });
    }

    // Insert only the new students
    await StudentGroupMember.insertMany(newMembers);

    res.status(201).json({ added: newMembers.length });
  } catch (err) {
    console.error('ADD MEMBERS ERROR:', err);
    res.status(400).json({ error: err.message });
  }
};

/**
 * Remove multiple students from a group safely
 */
exports.removeMembers = async (req, res) => {
  try {
    const currentUser = req.body.requestor;
    const { groupId } = req.params;
    const { studentIds = [] } = req.body;

    if (!currentUser?.requestorId) return res.status(401).json({ error: 'Unauthorized' });
    if (!studentIds.length)
      return res.status(400).json({ error: 'No students provided for removal' });

    if (!mongoose.Types.ObjectId.isValid(groupId)) {
      return res.status(400).json({ error: 'Invalid group ID' });
    }

    const validGroupId = new mongoose.Types.ObjectId(groupId);
    const educatorId = new mongoose.Types.ObjectId(currentUser.requestorId);

    const group = await StudentGroup.findOne({
      _id: validGroupId,
      educator_id: educatorId,
    });
    if (!group) return res.status(403).json({ error: 'Unauthorized access to group' });

    const objectIds = studentIds
      .filter((id) => mongoose.Types.ObjectId.isValid(id))
      .map((id) => mongoose.Types.ObjectId(id));

    const result = await StudentGroupMember.deleteMany({
      group_id: validGroupId,
      student_id: { $in: objectIds },
    });

    res.status(200).json({ removed: result.deletedCount });
  } catch (err) {
    console.error('REMOVE MEMBERS ERROR:', err);
    res.status(400).json({ error: err.message });
  }
};
/**
 * Update group details
 */
exports.updateGroup = async (req, res) => {
  try {
    const currentUser = req.body.requestor;
    const { groupId } = req.params;
    const { name, description } = req.body;

    if (!currentUser?.requestorId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    if (!mongoose.Types.ObjectId.isValid(groupId)) {
      return res.status(400).json({ error: 'Invalid group ID' });
    }

    const validGroupId = new mongoose.Types.ObjectId(groupId);

    const group = await StudentGroup.findOne({ _id: validGroupId });

    if (!group) {
      return res.status(404).json({ error: 'Group not found' });
    }

    if (group.educator_id.toString() !== currentUser.requestorId) {
      return res.status(403).json({ error: 'Unauthorized access to group' });
    }

    const updated = await StudentGroup.findOneAndUpdate(
      { _id: validGroupId },
      { name, description },
      { new: true },
    );

    res.status(200).json(updated);
  } catch (err) {
    console.error('UPDATE GROUP ERROR:', err);
    res.status(400).json({ error: err.message });
  }
};

/**
 * Delete a group and its members
 */
exports.deleteGroup = async (req, res) => {
  try {
    const currentUser = req.body.requestor;
    const { groupId } = req.params;

    if (!currentUser?.requestorId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    if (!mongoose.Types.ObjectId.isValid(groupId)) {
      return res.status(400).json({ error: 'Invalid group ID' });
    }

    const validGroupId = new mongoose.Types.ObjectId(groupId);

    const group = await StudentGroup.findOne({ _id: validGroupId });

    if (!group) {
      return res.status(404).json({ error: 'Group not found' });
    }

    if (group.educator_id.toString() !== currentUser.requestorId) {
      return res.status(403).json({ error: 'Unauthorized access to group' });
    }

    await StudentGroupMember.deleteMany({ group_id: validGroupId });
    await StudentGroup.deleteOne({ _id: validGroupId });

    res.status(204).send();
  } catch (err) {
    console.error('DELETE GROUP ERROR:', err);
    res.status(400).json({ error: err.message });
  }
};
