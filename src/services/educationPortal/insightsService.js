/**
 * Builds the numbers for the Education Portal "Key Insights" widget.
 *
 * All counting happens inside MongoDB (aggregation pipelines below), so the
 * database returns a few small rows instead of every task. The functions that
 * shape those rows into the API response are pure, so they can be unit tested.
 */

const DAY_MS = 86400000; // 24 h
const WINDOW_DAYS = 30;
const TOP_STUDENTS_LIMIT = 5;
// Extra candidates fetched for Top Performing Students, because some student
// IDs may not have a profile any more and are dropped after the name lookup.
const TOP_STUDENT_CANDIDATES = 50;
const DONE_STATUSES = ['completed', 'graded'];

// Used only when a task has no numeric marks and no per-task gradeScale entry.
const DEFAULT_LETTER_PERCENT = { A: 95, B: 85, C: 75, D: 65, F: 50 };

const NUMERIC_TYPES = ['double', 'int', 'long', 'decimal'];

const round1 = (value) => Number(value.toFixed(1));

/* ------------------------------------------------------------------------ */
/* Aggregation expressions                                                   */
/* ------------------------------------------------------------------------ */

const isNumberExpr = (field) => ({ $in: [{ $type: field }, NUMERIC_TYPES] });

const upperGradeExpr = {
  $toUpper: { $trim: { input: { $ifNull: ['$grade', ''] } } },
};

/** Percentage score (0-100) for one task, or null when it has no usable grade. */
const SCORE_EXPR = {
  $let: {
    vars: { grade: upperGradeExpr },
    in: {
      $cond: [
        // 1. Numeric marks out of maxMarks
        {
          $and: [isNumberExpr('$marks'), isNumberExpr('$maxMarks'), { $gt: ['$maxMarks', 0] }],
        },
        {
          $min: [100, { $max: [0, { $multiply: [{ $divide: ['$marks', '$maxMarks'] }, 100] }] }],
        },
        {
          $cond: [
            { $in: ['$$grade', ['', 'PENDING']] },
            null,
            {
              $let: {
                vars: {
                  // 2. The task's own gradeScale entry for this letter
                  scaled: {
                    $arrayElemAt: [
                      {
                        $map: {
                          input: {
                            $filter: {
                              input: { $objectToArray: { $ifNull: ['$gradeScale', {}] } },
                              cond: { $eq: ['$$this.k', '$$grade'] },
                            },
                          },
                          in: '$$this.v',
                        },
                      },
                      0,
                    ],
                  },
                },
                in: {
                  $cond: [
                    {
                      $and: [
                        { $in: [{ $type: '$$scaled' }, NUMERIC_TYPES] },
                        { $gte: ['$$scaled', 0] },
                        { $lte: ['$$scaled', 100] },
                      ],
                    },
                    '$$scaled',
                    // 3. Default letter mapping
                    {
                      $switch: {
                        branches: Object.entries(DEFAULT_LETTER_PERCENT).map(([letter, pct]) => ({
                          case: { $eq: ['$$grade', letter] },
                          then: pct,
                        })),
                        default: null,
                      },
                    },
                  ],
                },
              },
            },
          ],
        },
      ],
    },
  },
};

/** 'current' (last 30 days), 'previous' (the 30 days before that), or null. */
const windowExpr = (dateExpr, now) => {
  const nowDate = new Date(now);
  const currentStart = new Date(now - WINDOW_DAYS * DAY_MS);
  const previousStart = new Date(now - 2 * WINDOW_DAYS * DAY_MS);
  return {
    $let: {
      vars: { d: dateExpr },
      in: {
        $switch: {
          branches: [
            {
              case: { $and: [{ $gt: ['$$d', currentStart] }, { $lte: ['$$d', nowDate] }] },
              then: 'current',
            },
            {
              case: { $and: [{ $gt: ['$$d', previousStart] }, { $lte: ['$$d', currentStart] }] },
              then: 'previous',
            },
          ],
          default: null,
        },
      },
    },
  };
};

const SCORE_DATE_EXPR = {
  $ifNull: [
    '$gradePostedAt',
    { $ifNull: ['$gradeUpdatedAt', { $ifNull: ['$completedAt', '$updatedAt'] }] },
  ],
};
const ACTIVITY_DATE_EXPR = { $max: ['$completedAt', '$updatedAt'] };
const ASSIGNED_DATE_EXPR = { $ifNull: ['$assignedAt', '$createdAt'] };

/**
 * One pipeline over EducationTask that returns every number the widget needs
 * except student names and life strategies.
 */
function buildTaskInsightsPipeline(now) {
  return [
    {
      $project: {
        // Some tasks store studentId as an ObjectId and others as a string;
        // compare them as strings so one student is never counted twice.
        studentId: {
          $cond: [
            { $eq: [{ $ifNull: ['$studentId', null] }, null] },
            null,
            { $toString: '$studentId' },
          ],
        },
        score: SCORE_EXPR,
        done: { $cond: [{ $in: ['$status', DONE_STATUSES] }, 1, 0] },
        scoreWin: windowExpr(SCORE_DATE_EXPR, now),
        dueWin: windowExpr('$dueAt', now),
        activityWin: windowExpr(ACTIVITY_DATE_EXPR, now),
        assignedAt: ASSIGNED_DATE_EXPR,
      },
    },
    {
      $facet: {
        overall: [
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              done: { $sum: '$done' },
              avgScore: { $avg: '$score' },
            },
          },
        ],
        scoreWindows: [
          { $match: { score: { $ne: null }, scoreWin: { $ne: null } } },
          { $group: { _id: '$scoreWin', avgScore: { $avg: '$score' } } },
        ],
        dueWindows: [
          { $match: { dueWin: { $ne: null } } },
          { $group: { _id: '$dueWin', total: { $sum: 1 }, done: { $sum: '$done' } } },
        ],
        students: [
          { $match: { studentId: { $ne: null } } },
          {
            $group: {
              _id: '$studentId',
              firstAssignedAt: { $min: '$assignedAt' },
              activeCurrent: { $max: { $cond: [{ $eq: ['$activityWin', 'current'] }, 1, 0] } },
              activePrevious: { $max: { $cond: [{ $eq: ['$activityWin', 'previous'] }, 1, 0] } },
            },
          },
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              newCurrent: {
                $sum: { $cond: [{ $eq: [windowExpr('$firstAssignedAt', now), 'current'] }, 1, 0] },
              },
              activeCurrent: { $sum: '$activeCurrent' },
              activePrevious: { $sum: '$activePrevious' },
            },
          },
        ],
        topStudents: [
          { $match: { studentId: { $ne: null }, score: { $ne: null } } },
          {
            $group: {
              _id: '$studentId',
              avgScore: { $avg: '$score' },
              currentAvg: { $avg: { $cond: [{ $eq: ['$scoreWin', 'current'] }, '$score', null] } },
              previousAvg: {
                $avg: { $cond: [{ $eq: ['$scoreWin', 'previous'] }, '$score', null] },
              },
            },
          },
          { $sort: { avgScore: -1, _id: 1 } },
          { $limit: TOP_STUDENT_CANDIDATES },
        ],
      },
    },
  ];
}

/**
 * Counts student tasks per life strategy, so the database returns one small
 * row per strategy instead of every task.
 */
const LIFE_STRATEGY_COUNTS_PIPELINE = [
  { $match: { lifeStrategy: { $ne: null } } },
  {
    $group: {
      _id: '$lifeStrategy',
      total: { $sum: 1 },
      done: { $sum: { $cond: [{ $in: ['$status', DONE_STATUSES] }, 1, 0] } },
    },
  },
];

/* ------------------------------------------------------------------------ */
/* Shaping (pure)                                                            */
/* ------------------------------------------------------------------------ */

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** Change between the two windows; 0 when either window has no data. */
const windowDelta = (current, previous) =>
  isNum(current) && isNum(previous) ? round1(current - previous) : 0;

const byWindow = (rows = []) => Object.fromEntries(rows.map((row) => [row._id, row]));

const initials = (firstName = '', lastName = '') =>
  `${firstName.trim().charAt(0)}${lastName.trim().charAt(0)}`.toUpperCase() || '?';

function buildTopStudents(candidates = [], students = []) {
  const profileById = new Map(students.map((s) => [String(s._id), s]));
  return candidates
    .filter((row) => profileById.has(String(row._id)) && isNum(row.avgScore))
    .map((row) => {
      const { firstName = '', lastName = '' } = profileById.get(String(row._id));
      return {
        id: String(row._id),
        name: `${firstName} ${lastName}`.trim() || 'Unknown Student',
        avatar: initials(firstName, lastName),
        score: round1(row.avgScore),
        trend: windowDelta(row.currentAvg, row.previousAvg),
      };
    })
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, TOP_STUDENTS_LIMIT);
}

/**
 * Impact of a life strategy = share of student tasks tagged with it that are
 * completed or graded. Strategies with no tagged tasks are left out.
 */
function buildLifeStrategies(counts = [], strategies = []) {
  const nameById = new Map(strategies.map((s) => [String(s._id), s.name]));

  return counts
    .filter((row) => row && row._id && nameById.has(String(row._id)) && row.total > 0)
    .map((row) => ({
      id: String(row._id),
      strategy: nameById.get(String(row._id)),
      impact: Math.round((row.done / row.total) * 100),
      taskCount: row.total,
    }))
    .sort((a, b) => b.impact - a.impact || a.strategy.localeCompare(b.strategy));
}

/**
 * @param {object} input
 * @param {object} input.taskFacet           first (only) result of buildTaskInsightsPipeline
 * @param {Array}  input.students            UserProfile docs for the top-student candidates
 * @param {Array}  input.lifeStrategyCounts  rows from LIFE_STRATEGY_COUNTS_PIPELINE
 * @param {Array}  input.strategies          active life_strategy docs ({ _id, name })
 * @param {number} [input.now]               timestamp used as "today"
 */
function buildInsights({
  taskFacet = {},
  students = [],
  lifeStrategyCounts = [],
  strategies = [],
  now,
}) {
  const nowMs = Number.isFinite(now) ? now : Date.now();
  const overall = (taskFacet.overall || [])[0] || {};
  const studentTotals = (taskFacet.students || [])[0] || {};
  const scoreWin = byWindow(taskFacet.scoreWindows);
  const dueWin = byWindow(taskFacet.dueWindows);
  const dueRate = (row) => (row && row.total > 0 ? (row.done / row.total) * 100 : null);

  return {
    averageScore: isNum(overall.avgScore) ? round1(overall.avgScore) : 0,
    scoreChange: windowDelta(scoreWin.current?.avgScore, scoreWin.previous?.avgScore),
    completionRate: overall.total > 0 ? round1((overall.done / overall.total) * 100) : 0,
    completionChange: windowDelta(dueRate(dueWin.current), dueRate(dueWin.previous)),
    totalStudents: studentTotals.total || 0,
    studentGrowth: studentTotals.newCurrent || 0,
    activeStudents: studentTotals.activeCurrent || 0,
    activeChange: (studentTotals.activeCurrent || 0) - (studentTotals.activePrevious || 0),
    topStudents: buildTopStudents(taskFacet.topStudents, students),
    lifeStrategies: buildLifeStrategies(lifeStrategyCounts, strategies),
    generatedAt: new Date(nowMs).toISOString(),
  };
}

module.exports = {
  buildInsights,
  buildTaskInsightsPipeline,
  LIFE_STRATEGY_COUNTS_PIPELINE,
  SCORE_EXPR,
  WINDOW_DAYS,
  DEFAULT_LETTER_PERCENT,
};
