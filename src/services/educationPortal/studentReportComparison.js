const StudentGroup = require('../../models/studentGroup');
const StudentGroupMember = require('../../models/studentGroupMember');
const UserProfile = require('../../models/userProfile');
const EducationTask = require('../../models/educationTask');
const { DEFAULT_LETTER_PERCENT } = require('./insightsService');

const round = (value) => Number(value.toFixed(2));
const mean = (values) => {
  const valid = values.filter(Number.isFinite);
  return valid.length ? valid.reduce((sum, value) => sum + value, 0) / valid.length : null;
};

function scorePercent({ marks, maxMarks, grade, gradeScale }) {
  if (Number.isFinite(marks) && Number.isFinite(maxMarks) && maxMarks > 0) {
    return Math.min(100, Math.max(0, (marks / maxMarks) * 100));
  }
  const key = String(grade ?? '')
    .trim()
    .toUpperCase();
  if (!key || key === 'PENDING') return null;
  const score = gradeScale?.[key] ?? DEFAULT_LETTER_PERCENT[key] ?? Number(key);
  return Number.isFinite(score) && score >= 0 && score <= 100 ? score : null;
}

function summarize(tasks, lessons, normalizeStatus) {
  const hours = tasks
    .map((task) => task.loggedHours)
    .filter((value) => value >= 0 && Number.isFinite(value));
  const engaged = tasks.filter((task) =>
    ['in_progress', 'submitted', 'changes_requested', 'completed', 'graded'].includes(
      normalizeStatus(task.status),
    ),
  );
  const themes = new Map();
  lessons.forEach(({ theme, totalTasks, completedTasks }) => {
    const name = theme?.trim() || 'Unthemed';
    const counts = themes.get(name) || { total: 0, completed: 0 };
    counts.total += totalTasks;
    counts.completed += completedTasks;
    themes.set(name, counts);
  });
  return {
    metrics: {
      averageScore: mean(tasks.map(scorePercent)),
      lessonsCompleted: lessons.length
        ? lessons.filter((lesson) => lesson.completedTasks === lesson.totalTasks).length
        : null,
      engagementRate: tasks.length ? (engaged.length / tasks.length) * 100 : null,
      timeSpent: hours.length ? hours.reduce((sum, value) => sum + value, 0) : null,
    },
    themes: new Map(
      Array.from(themes, ([name, counts]) => [name, (counts.completed / counts.total) * 100]),
    ),
  };
}

async function getClassmates(studentId, requestor) {
  if (!requestor?.requestorId) return { groups: [], ids: [] };
  const scope = {};
  if (['Educator', 'Manager'].includes(requestor.role)) {
    scope.educator_id = requestor.requestorId;
  } else if (!['Administrator', 'Owner'].includes(requestor.role)) {
    return { groups: [], ids: [] };
  }
  const groupIds = await StudentGroupMember.distinct('group_id', { student_id: studentId });
  if (!groupIds.length) return { groups: [], ids: [] };
  const groups = await StudentGroup.find({ _id: { $in: groupIds }, ...scope })
    .select('name')
    .lean();
  if (!groups.length) return { groups, ids: [] };
  const members = await StudentGroupMember.distinct('student_id', {
    group_id: { $in: groups.map((group) => group._id) },
    student_id: { $ne: studentId },
  });
  const ids = members.length ? await UserProfile.distinct('_id', { _id: { $in: members } }) : [];
  return { groups, ids };
}

async function buildComparison({
  studentId,
  requestor,
  tasks,
  lessons,
  dateFilter,
  getLessons,
  normalizeStatus,
}) {
  const student = summarize(tasks, lessons, normalizeStatus);
  const { groups, ids } = await getClassmates(studentId, requestor);
  const classResults = [];
  if (ids.length) {
    const peerTasks = await EducationTask.find({ studentId: { $in: ids }, ...dateFilter })
      .select('studentId lessonPlanId status grade gradeScale marks maxMarks loggedHours')
      .populate('lessonPlanId', 'theme')
      .lean();
    const byStudent = new Map();
    peerTasks.forEach((task) => {
      const id = String(task.studentId);
      if (!byStudent.has(id)) byStudent.set(id, []);
      byStudent.get(id).push(task);
    });
    byStudent.forEach((records) => {
      classResults.push(summarize(records, getLessons(records), normalizeStatus));
    });
  }
  if (groups.length) classResults.push(student);

  const metrics = {};
  const classAverages = {};
  Object.entries(student.metrics).forEach(([key, value]) => {
    metrics[key] = value === null ? null : round(value);
    const average = mean(classResults.map((result) => result.metrics[key]));
    classAverages[key] = average === null ? null : round(average);
  });
  const lessonThemes = Array.from(student.themes, ([theme, value]) => {
    const average = mean(classResults.map((result) => result.themes.get(theme)));
    return {
      theme,
      completionPercentage: Math.round(value),
      classAverage: average === null ? null : Math.round(average),
    };
  });
  return { metrics, classAverages, lessonThemes, classNames: groups.map((group) => group.name) };
}

module.exports = buildComparison;
