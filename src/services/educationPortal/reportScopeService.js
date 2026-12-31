const mongoose = require('mongoose');
const StudentGroup = require('../../models/studentGroup');
const StudentGroupMember = require('../../models/studentGroupMember');
const UserProfile = require('../../models/userProfile');

function requireReportAccess(req, res, next) {
  const { requestorId, role } = req.user || {};
  if (!mongoose.Types.ObjectId.isValid(requestorId)) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  if (!['Educator', 'Manager', 'Administrator', 'Owner'].includes(role)) {
    return res.status(403).json({ error: 'Educator or administrator access required' });
  }
  return next();
}

async function getReportScope(requestor) {
  const unrestricted = ['Administrator', 'Owner'].includes(requestor.role);
  const groups = await StudentGroup.find(unrestricted ? {} : { educator_id: requestor.requestorId })
    .select('_id name')
    .sort({ name: 1 })
    .lean();
  const groupIds = groups.map((group) => group._id);
  const [members, directlyAssignedIds] = await Promise.all([
    // The current group model uses snake_case. The previous class report also read
    // camelCase membership records; keep those readable within the authorized groups.
    StudentGroupMember.find({
      $or: [
        { group_id: { $in: groupIds } },
        { group_id: { $exists: false }, groupId: { $in: groupIds } },
      ],
    })
      .select('group_id student_id groupId studentId')
      .lean(),
    unrestricted
      ? UserProfile.distinct('educationProfiles.teacher.assignedStudents')
      : UserProfile.findById(requestor.requestorId)
          .select('educationProfiles.teacher.assignedStudents')
          .lean()
          .then((educator) => educator?.educationProfiles?.teacher?.assignedStudents || []),
  ]);
  const memberships = members.map((member) => ({
    groupId: String(member.group_id || member.groupId),
    studentId: member.student_id || member.studentId,
  }));
  const assignedIds = [
    ...memberships.map((member) => member.studentId).filter(Boolean),
    ...directlyAssignedIds,
  ];
  const students = await UserProfile.find(
    unrestricted
      ? {
          $or: [
            { role: /^student$/i },
            { 'educationProfiles.student.cohortId': { $type: 'objectId' } },
            { _id: { $in: assignedIds } },
          ],
        }
      : { _id: { $in: assignedIds } },
  )
    .select('_id firstName lastName')
    .sort({ firstName: 1, lastName: 1 })
    .lean();

  const studentIds = new Set(students.map((student) => String(student._id)));
  const classStudents = new Map(groups.map((group) => [String(group._id), new Set()]));
  memberships.forEach(({ groupId, studentId }) => {
    if (studentIds.has(String(studentId))) classStudents.get(groupId)?.add(String(studentId));
  });

  return { groups, students, studentIds, classStudents };
}

module.exports = { requireReportAccess, getReportScope };
