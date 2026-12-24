const EducationTask = require('../../models/educationTask');
const UserProfile = require('../../models/userProfile');
const StudentTask = require('../../models/bmdashboard/studentTask');
const Strategy = require('../../models/strategy');
const cache = require('../../utilities/cache');
const {
  buildInsights,
  buildTaskInsightsPipeline,
  LIFE_STRATEGY_COUNTS_PIPELINE,
} = require('../../services/educationPortal/insightsService');

// Server-side limit for each database query.
const QUERY_TIMEOUT_MS = 15000;
// Hard limit for the whole request, so the widget never waits forever.
const REQUEST_DEADLINE_MS = 20000;
// Log per-query timings when the whole request is slower than this.
const SLOW_REQUEST_MS = 2000;

const isProduction = () => process.env.NODE_ENV === 'production';

// All-time totals change slowly, so the result is kept in the analytics cache
// (10 minutes by default). Pass ?refresh=true to rebuild it.
const CACHE_KEY = 'educationPortal:insights:v1';
const OBJECT_ID_PATTERN = /^[a-f0-9]{24}$/i;
// The response includes student names and scores, so only these roles may
// read it. Same allow-list as group management in routes/educatorGroupRoutes.js.
const INSIGHTS_ROLES = new Set(['Educator', 'Manager', 'Administrator', 'Owner']);

const insightsController = function () {
  /**
   * GET /api/educator/insights
   * Read-only analytics for the Education Portal "Key Insights" widget.
   */
  const getInsights = async (req, res) => {
    const requestor = req.body?.requestor || req.user;
    if (!requestor?.requestorId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    if (!INSIGHTS_ROLES.has(requestor.role)) {
      return res.status(403).json({ error: 'Forbidden: insufficient role privileges' });
    }

    if (req.query?.refresh !== 'true') {
      const cached = cache.analytics.get(CACHE_KEY);
      if (cached) return res.status(200).json(cached);
    }

    const timings = {};
    const running = new Set();
    const timed = async (label, run) => {
      const start = Date.now();
      running.add(label);
      try {
        return await run();
      } finally {
        running.delete(label);
        timings[label] = Date.now() - start;
      }
    };
    const requestStart = Date.now();

    const work = async () => {
      const now = Date.now();
      const [taskFacetRows, lifeStrategyCounts, strategies] = await Promise.all([
        timed('educationTasks', () =>
          EducationTask.aggregate(buildTaskInsightsPipeline(now)).option({
            maxTimeMS: QUERY_TIMEOUT_MS,
            allowDiskUse: true,
          }),
        ),
        timed('lifeStrategyCounts', () =>
          StudentTask.aggregate(LIFE_STRATEGY_COUNTS_PIPELINE).option({
            maxTimeMS: QUERY_TIMEOUT_MS,
          }),
        ),
        timed('strategies', () =>
          Strategy.find({ type: 'life_strategy', isActive: true })
            .select('name')
            .maxTimeMS(QUERY_TIMEOUT_MS)
            .lean(),
        ),
      ]);
      const taskFacet = taskFacetRows[0] || {};

      // Names are only needed for the top-student candidates (at most 50).
      const candidateIds = (taskFacet.topStudents || [])
        .map((row) => row._id)
        .filter((id) => OBJECT_ID_PATTERN.test(String(id)));
      const students = candidateIds.length
        ? await timed('students', () =>
            UserProfile.find({ _id: { $in: candidateIds } })
              .select('firstName lastName')
              .maxTimeMS(QUERY_TIMEOUT_MS)
              .lean(),
          )
        : [];

      const body = await timed('compute', async () =>
        buildInsights({ taskFacet, students, lifeStrategyCounts, strategies, now }),
      );
      const overall = (taskFacet.overall || [])[0] || {};
      return { body, counts: { educationTasks: overall.total || 0, students: students.length } };
    };

    let deadlineTimer;
    const deadline = new Promise((resolve) => {
      deadlineTimer = setTimeout(() => resolve({ timedOut: true }), REQUEST_DEADLINE_MS);
    });

    const workPromise = work();
    // If the deadline answers first, a later failure must not become an unhandled rejection.
    workPromise.catch(() => {});

    try {
      const result = await Promise.race([workPromise, deadline]);
      const totalMs = Date.now() - requestStart;

      if (result.timedOut) {
        const diagnostics = { totalMs, finished: timings, stillRunning: [...running] };
        console.error('[insights] request timed out', JSON.stringify(diagnostics));
        return res.status(504).json({
          error: 'Insights took too long to load',
          ...(isProduction() ? {} : { diagnostics }),
        });
      }

      if (totalMs > SLOW_REQUEST_MS) {
        console.warn(
          `[insights] slow request: ${totalMs}ms`,
          JSON.stringify({ timings, ...result.counts }),
        );
      }
      cache.analytics.set(CACHE_KEY, result.body);
      return res.status(200).json(result.body);
    } catch (error) {
      console.error('Error building education insights:', error, JSON.stringify(timings));
      return res.status(500).json({
        error: 'Failed to load insights',
        ...(isProduction() ? {} : { diagnostics: { timings, message: error.message } }),
      });
    } finally {
      clearTimeout(deadlineTimer);
    }
  };

  return { getInsights };
};

module.exports = insightsController;
