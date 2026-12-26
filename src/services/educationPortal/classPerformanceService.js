const { DONE_STATUSES, SCORE_EXPR } = require('./insightsService');

function taskPerformancePipeline(studentIds, now = new Date()) {
  const dueDate = { $ifNull: ['$dueAt', '$dueDate'] };
  return [
    // Older tasks can store studentId as a string.
    { $match: { studentId: { $in: [...studentIds, ...studentIds.map(String)] } } },
    {
      $project: {
        studentId: { $toString: '$studentId' },
        score: SCORE_EXPR,
        status: { $toLower: { $trim: { input: { $ifNull: ['$status', ''] } } } },
        submissionStatus: 1,
        due: { $convert: { input: dueDate, to: 'date', onError: null, onNull: null } },
      },
    },
    {
      $group: {
        _id: '$studentId',
        total: { $sum: 1 },
        completed: { $sum: { $cond: [{ $in: ['$status', DONE_STATUSES] }, 1, 0] } },
        overdue: {
          $sum: {
            $cond: [
              {
                $and: [
                  { $ne: ['$due', null] },
                  { $lt: ['$due', now] },
                  { $not: [{ $in: ['$status', [...DONE_STATUSES, 'submitted']] }] },
                  {
                    $not: [
                      {
                        $in: ['$submissionStatus', ['Submitted', 'Grade Updated', 'Grade Posted']],
                      },
                    ],
                  },
                ],
              },
              1,
              0,
            ],
          },
        },
        lowestScore: { $min: '$score' },
        scoreSum: { $sum: '$score' },
        scored: { $sum: { $cond: [{ $ne: ['$score', null] }, 1, 0] } },
      },
    },
  ];
}

function buildClassPerformance(students, rows) {
  const profiles = new Map(students.map((student) => [String(student._id), student]));
  const results = [];
  let total = 0;
  let completed = 0;
  let scoreSum = 0;
  let scored = 0;
  rows.forEach((row) => {
    const student = profiles.get(row._id);
    if (!student || !row.total) return;
    total += row.total;
    completed += row.completed;
    scoreSum += row.scoreSum;
    scored += row.scored;
    results.push({
      id: row._id,
      name:
        [student.firstName, student.lastName].filter(Boolean).join(' ').trim() || 'Unnamed student',
      completionRate: (row.completed / row.total) * 100,
      overdue: row.overdue,
      lowestScore: row.lowestScore,
    });
  });
  return {
    students: results,
    metrics: {
      classAverage: scored ? Math.round(scoreSum / scored) : null,
      completionRate: total ? Math.round((completed / total) * 100) : null,
    },
  };
}

module.exports = { taskPerformancePipeline, buildClassPerformance };
