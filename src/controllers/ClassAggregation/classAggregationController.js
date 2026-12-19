const mongoose = require('mongoose');
const EducationTask = require('../../models/educationTask');
const UserProfile = require('../../models/userProfile');
require('../../models/lessonPlan');

const Wc = 0.7;
const Wa = 0.2;
const We = 0.1;

function computeStudentScore(profile, metrics) {
  const ps = profile?.progressSummary;
  if (!ps || !metrics) return null;

  const C = (ps.totalCompleted / ps.totalAtoms) * 100;
  const A = metrics.averageScore;
  const E = metrics.engagementRate;

  return Wc * C + Wa * A + We * E;
}

function performanceCategory(score) {
  if (score >= 85) return 'Excellent';
  if (score >= 60) return 'Satisfactory';
  return 'Needs Improvement';
}

function summarizeThemes(tasks) {
  const lessonsByStudent = new Map();
  tasks.forEach(({ studentId, lessonPlanId, status }) => {
    const theme = lessonPlanId?.theme?.trim();
    if (!theme) return;

    const student = String(studentId);
    if (!lessonsByStudent.has(student)) lessonsByStudent.set(student, new Map());
    const lessons = lessonsByStudent.get(student);
    const lessonId = String(lessonPlanId._id);
    const previous = lessons.get(lessonId);
    const finished = status === 'completed' || status === 'graded';
    // A lesson counts once and is complete when all of its assigned tasks are finished.
    lessons.set(lessonId, { theme, complete: finished && (previous?.complete ?? true) });
  });

  const lessonThemes = new Set();
  const completionByStudent = new Map();
  lessonsByStudent.forEach((lessons, student) => {
    const byTheme = new Map();
    lessons.forEach(({ theme, complete }) => {
      lessonThemes.add(theme);
      if (!byTheme.has(theme)) byTheme.set(theme, { total: 0, completed: 0 });
      const counts = byTheme.get(theme);
      counts.total += 1;
      if (complete) counts.completed += 1;
    });
    completionByStudent.set(
      student,
      Array.from(byTheme, ([theme, { completed, total }]) => ({
        theme,
        completionPercentage: (completed * 100) / total,
      })),
    );
  });

  return {
    lessonThemes: Array.from(lessonThemes).sort((a, b) => a.localeCompare(b)),
    completionByStudent,
  };
}

async function getClassPerformanceReport(groupId) {
  const { db } = mongoose.connection;
  const members = await db
    .collection('studentgroupmembers')
    .find({
      $or: [{ group_id: groupId }, { group_id: { $exists: false }, groupId }],
    })
    .toArray();
  const studentIds = Array.from(
    new Set(
      members
        .map((member) => member.student_id ?? member.studentId)
        .filter(Boolean)
        .map(String),
    ),
  ).map((id) => new mongoose.Types.ObjectId(id));

  if (!studentIds.length) return { students: [], lessonThemes: [], classPerformance: 0 };

  const [profiles, metricsRows, users, tasks] = await Promise.all([
    db
      .collection('education_student_profiles')
      .find({ _id: { $in: studentIds } })
      .toArray(),
    db
      .collection('studentMetrics')
      .find({ studentId: { $in: studentIds } })
      .toArray(),
    UserProfile.find({ _id: { $in: studentIds } })
      .select('firstName lastName')
      .lean(),
    EducationTask.find({ groupId, studentId: { $in: studentIds } })
      .select('studentId lessonPlanId status')
      .populate('lessonPlanId', 'theme')
      .lean(),
  ]);
  const profilesById = new Map(profiles.map((profile) => [String(profile._id), profile]));
  const metricsById = new Map();
  metricsRows.forEach(({ studentId, metrics }) => {
    const key = String(studentId);
    if (!metricsById.has(key)) metricsById.set(key, metrics || null);
  });
  const usersById = new Map(users.map((user) => [String(user._id), user]));
  const { lessonThemes, completionByStudent } = summarizeThemes(tasks);

  const students = studentIds.map((studentId) => {
    const id = String(studentId);
    const profile = profilesById.get(id);
    const metrics = metricsById.get(id) ?? null;
    const score = computeStudentScore(profile, metrics);
    const user = usersById.get(id);
    const studentName = [user?.firstName, user?.lastName].filter(Boolean).join(' ').trim();

    return {
      studentId,
      educator: profile?.educator,
      progressSummary: profile?.progressSummary,
      subjects: profile?.subjects,
      metrics,
      score,
      performance: performanceCategory(score),
      studentName: studentName || id,
      themeCompletion: completionByStudent.get(id) ?? [],
    };
  });

  const validScores = students.map(({ score }) => score).filter((score) => score !== null);
  const classPerformance = validScores.length
    ? validScores.reduce((sum, score) => sum + score, 0) / validScores.length
    : 0;

  return { students, lessonThemes, classPerformance };
}

module.exports = { getClassPerformanceReport, performanceCategory };
