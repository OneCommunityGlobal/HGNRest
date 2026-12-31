const moment = require('moment-timezone');
const EducationTask = require('../../models/educationTask');

const TIME_ZONE = 'America/Los_Angeles';
const LETTER_POINTS = { A: 4, B: 3, C: 2, D: 1, F: 0 };
const MAX_GRADE_POINTS = 4;
const DAYS_PER_WEEK = 7;

function parseBoundary(value, endOfDay = false) {
  if (value === undefined) return null;
  const date =
    typeof value === 'string' ? moment.tz(value, moment.ISO_8601, true, TIME_ZONE) : null;
  if (!date?.isValid()) {
    const error = new Error('Invalid report date');
    error.status = 400;
    throw error;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return date;
  return endOfDay ? date.endOf('day') : date.startOf('day');
}

function getReportRange({ startDate, endDate }, now = new Date()) {
  const start = parseBoundary(startDate);
  const end = parseBoundary(endDate, true) || moment(now).tz(TIME_ZONE);
  if (start && start.isAfter(end)) {
    const error = new Error('Start date must be on or before end date');
    error.status = 400;
    throw error;
  }
  return { start, end };
}

function eventDate(value) {
  // MongoDB stores these fields as dates. Skip absent or malformed legacy values.
  return value instanceof Date && Number.isFinite(value.getTime()) ? value : null;
}

function normalizedScore(task) {
  const { marks, maxMarks, grade, gradeType, submissionStatus } = task;
  const reviewed = ['Grade Updated', 'Grade Posted'].includes(submissionStatus);
  if (Number.isFinite(marks) && Number.isFinite(maxMarks) && maxMarks > 0) {
    // A reviewed zero-mark submission can still have a legacy 'pending' letter grade.
    if ((!grade || grade === 'pending') && !(reviewed && marks === 0)) return null;
    return marks >= 0 && marks <= maxMarks ? (marks / maxMarks) * 100 : null;
  }
  if (gradeType === 'numeric' && /^\d+(?:\.\d+)?$/.test(String(grade).trim())) {
    const score = Number(grade);
    return score <= 100 ? score : null;
  }
  return Object.prototype.hasOwnProperty.call(LETTER_POINTS, grade)
    ? (LETTER_POINTS[grade] / MAX_GRADE_POINTS) * 100
    : null;
}

function collectTaskEvents(events, task) {
  // Identified lesson subtasks have a unique student/lesson/subtask assignment.
  // Legacy and atom assignments only have their own record ID as reliable identity.
  const key = task.subTaskId
    ? `${task.studentId}/${task.lessonPlanId}/${task.subTaskId}`
    : String(task._id);
  const entry = events.get(key) || {};
  const completed = ['completed', 'graded'].includes(task.status) && eventDate(task.completedAt);
  if (completed && (!entry.completed || completed < entry.completed)) entry.completed = completed;

  const graded = eventDate(task.gradeUpdatedAt) || eventDate(task.gradePostedAt);
  if (
    graded &&
    (!entry.graded ||
      graded > entry.graded ||
      (graded.getTime() === entry.graded.getTime() && String(task._id) > entry.gradeRecordId))
  ) {
    entry.graded = graded;
    entry.gradeRecordId = String(task._id);
    entry.score = normalizedScore(task);
  }
  events.set(key, entry);
}

function buildWeeklyProgress(events, { start, end }) {
  const weeks = new Map();
  const getWeek = (date) => {
    if (!date || (start && date < start.toDate()) || date > end.toDate()) return null;
    // HGN reporting weeks start on Sunday in Pacific time, including DST transitions.
    const key = moment(date).tz(TIME_ZONE).day(0).format('YYYY-MM-DD');
    if (!weeks.has(key)) weeks.set(key, { completedTasks: 0, scoreTotal: 0, scoreCount: 0 });
    return weeks.get(key);
  };

  events.forEach(({ completed, graded, score }) => {
    const completionWeek = getWeek(completed);
    if (completionWeek) completionWeek.completedTasks += 1;
    const gradeWeek = Number.isFinite(score) ? getWeek(graded) : null;
    if (gradeWeek) {
      gradeWeek.scoreTotal += score;
      gradeWeek.scoreCount += 1;
    }
  });

  if (!start && !weeks.size) return [];
  const firstWeek = start
    ? start.clone().day(0)
    : moment.tz([...weeks.keys()].sort()[0], TIME_ZONE);

  const result = [];
  for (const week = firstWeek; week.isSameOrBefore(end, 'day'); week.add(1, 'week')) {
    const weekStart = week.format('YYYY-MM-DD');
    const values = weeks.get(weekStart);
    result.push({
      weekStart,
      weekEnd: week
        .clone()
        .add(DAYS_PER_WEEK - 1, 'days')
        .format('YYYY-MM-DD'),
      completedTasks: values?.completedTasks || 0,
      averageScore: values?.scoreCount
        ? Math.round((values.scoreTotal / values.scoreCount) * 100) / 100
        : null,
    });
  }
  return result;
}

async function getProgressOverTime(studentIds, range) {
  const events = new Map();
  if (studentIds.length) {
    // Read only relevant fields in a single scoped cursor; deduplicate across the entire history
    // before applying date filters so duplicate assignments cannot move between weeks.
    const cursor = EducationTask.find({
      studentId: { $in: studentIds },
      $or: [
        { status: { $in: ['completed', 'graded'] }, completedAt: { $ne: null } },
        { gradeUpdatedAt: { $ne: null } },
        { gradePostedAt: { $ne: null } },
      ],
    })
      .select(
        'studentId lessonPlanId subTaskId status completedAt gradeUpdatedAt gradePostedAt grade marks maxMarks gradeType submissionStatus',
      )
      .lean()
      .cursor();
    await cursor.eachAsync((task) => collectTaskEvents(events, task));
  }
  return buildWeeklyProgress(events, range);
}

module.exports = { getReportRange, getProgressOverTime };
