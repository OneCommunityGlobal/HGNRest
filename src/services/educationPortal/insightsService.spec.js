const {
  buildInsights,
  buildTaskInsightsPipeline,
  LIFE_STRATEGY_COUNTS_PIPELINE,
  SCORE_EXPR,
  DEFAULT_LETTER_PERCENT,
} = require('./insightsService');

const NOW = new Date('2026-12-09T12:00:00Z').getTime();

describe('insightsService', () => {
  describe('buildTaskInsightsPipeline', () => {
    const [project, facet] = buildTaskInsightsPipeline(NOW);

    it('projects one score, done flag and date windows per task', () => {
      expect(Object.keys(project.$project)).toEqual([
        'studentId',
        'score',
        'done',
        'scoreWin',
        'dueWin',
        'activityWin',
        'assignedAt',
      ]);
      expect(project.$project.score).toBe(SCORE_EXPR);
      expect(project.$project.done.$cond[0]).toEqual({
        $in: ['$status', ['completed', 'graded']],
      });
    });

    it('compares student IDs as strings so ObjectId and string IDs match', () => {
      expect(JSON.stringify(project.$project.studentId)).toContain('"$toString":"$studentId"');
    });

    it('computes every widget number in one $facet', () => {
      expect(Object.keys(facet.$facet)).toEqual([
        'overall',
        'scoreWindows',
        'dueWindows',
        'students',
        'topStudents',
      ]);
    });

    it('uses 30-day windows ending at "now"', () => {
      const [currentCase, current, otherwise] = project.$project.dueWin.$let.in.$cond;
      const [previousCase, previous, none] = otherwise.$cond;
      expect([current, previous, none]).toEqual(['current', 'previous', null]);
      expect(currentCase.$and[0].$gt[1].toISOString()).toBe('2026-11-09T12:00:00.000Z');
      expect(currentCase.$and[1].$lte[1].toISOString()).toBe('2026-12-09T12:00:00.000Z');
      expect(previousCase.$and[0].$gt[1].toISOString()).toBe('2026-10-10T12:00:00.000Z');
    });

    it('falls back to the default letter mapping', () => {
      const json = JSON.stringify(SCORE_EXPR);
      Object.entries(DEFAULT_LETTER_PERCENT).forEach(([letter, pct]) => {
        expect(json).toContain(`{"$cond":[{"$eq":["$$grade","${letter}"]},${pct},`);
      });
    });

    it('never puts a `then` key on an expression object (Sonar S7739)', () => {
      const json = JSON.stringify(buildTaskInsightsPipeline(NOW));
      expect(json).not.toContain('"then"');
      expect(json).not.toContain('$switch');
    });
  });

  describe('LIFE_STRATEGY_COUNTS_PIPELINE', () => {
    it('only counts tagged tasks and treats completed or graded as done', () => {
      const [match, group] = LIFE_STRATEGY_COUNTS_PIPELINE;
      expect(match).toEqual({ $match: { lifeStrategy: { $ne: null } } });
      expect(group.$group._id).toBe('$lifeStrategy');
      expect(group.$group.done.$sum.$cond[0]).toEqual({
        $in: ['$status', ['completed', 'graded']],
      });
    });
  });

  describe('buildInsights', () => {
    const taskFacet = {
      overall: [{ _id: null, total: 4, done: 3, avgScore: 81.666 }],
      scoreWindows: [
        { _id: 'current', avgScore: 90 },
        { _id: 'previous', avgScore: 77.5 },
      ],
      dueWindows: [
        { _id: 'current', total: 2, done: 1 },
        { _id: 'previous', total: 2, done: 2 },
      ],
      students: [{ _id: null, total: 3, newCurrent: 1, activeCurrent: 2, activePrevious: 3 }],
      topStudents: [
        { _id: 's2', avgScore: 85, currentAvg: null, previousAvg: 85 },
        { _id: 's1', avgScore: 80, currentAvg: 90, previousAvg: 70 },
        { _id: 'gone', avgScore: 99, currentAvg: 99, previousAvg: null }, // no profile
      ],
    };
    const students = [
      { _id: 's1', firstName: 'Ada', lastName: 'Lovelace' },
      { _id: 's2', firstName: 'Alan', lastName: 'Turing' },
    ];
    const strategies = [
      { _id: 'ls1', name: 'Everything you do should increase choices' },
      { _id: 'ls2', name: 'Ask "what would Love do?"' },
      { _id: 'ls3', name: 'Choose to lead with observation' },
    ];
    const lifeStrategyCounts = [
      { _id: 'ls1', total: 4, done: 2 },
      { _id: 'ls2', total: 1, done: 1 },
      { _id: 'unknown', total: 3, done: 3 }, // inactive or deleted strategy: ignored
      { _id: 'ls3', total: 0, done: 0 }, // guard against divide-by-zero
    ];

    const result = buildInsights({ taskFacet, students, lifeStrategyCounts, strategies, now: NOW });

    it('turns the aggregation rows into the summary cards', () => {
      expect(result).toMatchObject({
        averageScore: 81.7,
        scoreChange: 12.5,
        completionRate: 75,
        completionChange: -50,
        totalStudents: 3,
        studentGrowth: 1,
        activeStudents: 2,
        activeChange: -1,
      });
    });

    it('ranks top students, drops IDs without a profile, and computes the trend', () => {
      expect(result.topStudents).toEqual([
        { id: 's2', name: 'Alan Turing', avatar: 'AT', score: 85, trend: 0 },
        { id: 's1', name: 'Ada Lovelace', avatar: 'AL', score: 80, trend: 20 },
      ]);
    });

    it('measures life strategy impact as the share of done tasks, highest first', () => {
      expect(result.lifeStrategies).toEqual([
        { id: 'ls2', strategy: 'Ask "what would Love do?"', impact: 100, taskCount: 1 },
        {
          id: 'ls1',
          strategy: 'Everything you do should increase choices',
          impact: 50,
          taskCount: 4,
        },
      ]);
    });

    it('returns zeros and empty lists when there is no data', () => {
      expect(buildInsights({ now: NOW })).toMatchObject({
        averageScore: 0,
        scoreChange: 0,
        completionRate: 0,
        completionChange: 0,
        totalStudents: 0,
        studentGrowth: 0,
        activeStudents: 0,
        activeChange: 0,
        topStudents: [],
        lifeStrategies: [],
        generatedAt: '2026-12-09T12:00:00.000Z',
      });
    });
  });
});
