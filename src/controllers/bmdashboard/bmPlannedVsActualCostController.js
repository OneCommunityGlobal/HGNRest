const mongoose = require('mongoose');
const BuildingProject = require('../../models/bmdashboard/buildingProject');
const PlannedCost = require('../../models/plannedCost');
const ActualCost = require('../../models/actualCost');
const logger = require('../../startup/logger');

const CATEGORIES = ['Plumbing', 'Electrical', 'Structural', 'Mechanical'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const OBJECT_ID_RE = /^[a-f\d]{24}$/i;
const DAY_KEY_LENGTH = 'YYYY-MM-DD'.length;

class FilterError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const parseDate = (value, name, endOfDay) => {
  if (!value) return null;
  const date = new Date(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`);
  if (!DATE_RE.test(value) || Number.isNaN(date.getTime())) {
    throw new FilterError(400, `Invalid ${name}. Use YYYY-MM-DD`);
  }
  return date;
};

// Query values can arrive as arrays or objects (?a[]=x, ?a[$ne]=x), so accept plain strings only
const readParam = (value, message) => {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string') throw new FilterError(400, message);
  return String(value);
};

const parseFilters = (query = {}) => {
  const projectIdParam = readParam(query.projectId, 'Invalid project ID');
  if (projectIdParam && !OBJECT_ID_RE.test(projectIdParam)) {
    throw new FilterError(400, 'Invalid project ID');
  }
  const categoryParam = readParam(query.category, 'Invalid category');
  // Use the constant, not the request value, in queries
  const category = categoryParam ? CATEGORIES.find((c) => c === categoryParam) : null;
  if (categoryParam && !category) throw new FilterError(400, 'Invalid category');
  const start = parseDate(
    readParam(query.startDate, 'Invalid startDate. Use YYYY-MM-DD'),
    'startDate',
    false,
  );
  const end = parseDate(
    readParam(query.endDate, 'Invalid endDate. Use YYYY-MM-DD'),
    'endDate',
    true,
  );
  if (start && end && start > end) {
    throw new FilterError(400, 'startDate cannot be after endDate');
  }
  const projectId = projectIdParam ? new mongoose.Types.ObjectId(projectIdParam) : null;
  return { projectId, category, start, end };
};

// Active BM projects in scope: one when projectId is given, otherwise all of them
const getProjectsInScope = async (projectId) => {
  const query = { isActive: true };
  if (projectId) query._id = projectId;
  const projects = await BuildingProject.find(query, { name: 1 }).lean();
  if (projectId && projects.length === 0) throw new FilterError(404, 'Project not found');
  return projects;
};

// Cost records store projectId as an ObjectId or as its string, so match both forms
const projectIdMatch = (projects) => ({
  $in: projects.flatMap((p) => [new mongoose.Types.ObjectId(String(p._id)), String(p._id)]),
});

// Planned costs have no date, so only project and category apply
const sumPlannedByProject = async (projects, category) => {
  const match = { projectId: projectIdMatch(projects) };
  if (category) match.category = category;
  // Raw driver aggregate: Mongoose would cast the string ids in $in to ObjectIds
  const rows = await PlannedCost.collection
    .aggregate([
      { $match: match },
      { $group: { _id: { $toString: '$projectId' }, planned: { $sum: '$plannedCost' } } },
    ])
    .toArray();
  return new Map(rows.map((r) => [r._id, r.planned]));
};

// Actual cost pipeline start: dates may be stored as strings, so convert before filtering
const actualCostStages = (projects, category, start, end) => {
  const match = { projectId: projectIdMatch(projects) };
  if (category) match.category = category;
  const dateMatch = {};
  if (start) dateMatch.$gte = start;
  if (end) dateMatch.$lte = end;
  return [
    { $match: match },
    {
      $addFields: {
        costDate: { $convert: { input: '$date', to: 'date', onError: null, onNull: null } },
      },
    },
    { $match: { costDate: Object.keys(dateMatch).length ? dateMatch : { $ne: null } } },
  ];
};

const sendError = (res, error, where) => {
  if (error instanceof FilterError) {
    return res.status(error.status).json({ message: error.message });
  }
  logger.logException(error, where);
  return res.status(500).json({ message: 'Failed to load cost data' });
};

// GET /api/bm/costs/planned-vs-actual: planned and actual totals per BM project
const getPlannedVsActual = async (req, res) => {
  try {
    const { projectId, category, start, end } = parseFilters(req.query);
    const projects = await getProjectsInScope(projectId);
    if (projects.length === 0) return res.status(200).json([]);

    const [plannedById, actualRows] = await Promise.all([
      sumPlannedByProject(projects, category),
      ActualCost.aggregate([
        ...actualCostStages(projects, category, start, end),
        { $group: { _id: { $toString: '$projectId' }, actual: { $sum: '$cost' } } },
      ]),
    ]);
    const actualById = new Map(actualRows.map((r) => [r._id, r.actual]));

    const rows = projects
      .map((p) => {
        const id = String(p._id);
        return {
          projectId: id,
          projectName: p.name,
          planned: plannedById.get(id) || 0,
          actual: actualById.get(id) || 0,
        };
      })
      .filter((row) => plannedById.has(row.projectId) || actualById.has(row.projectId))
      .sort((a, b) => a.projectName.localeCompare(b.projectName));

    return res.status(200).json(rows);
  } catch (error) {
    return sendError(res, error, 'bmPlannedVsActualCostController.getPlannedVsActual');
  }
};

// GET /api/bm/costs/variance-trend: per day, cumulative actual spend minus the planned budget.
// The running total includes spend before startDate, so variance always means
// "spent so far minus budget"; startDate only limits which days are returned.
const getCostVarianceTrend = async (req, res) => {
  try {
    const { projectId, category, start, end } = parseFilters(req.query);
    const projects = await getProjectsInScope(projectId);
    if (projects.length === 0) return res.status(200).json({ totalPlanned: 0, points: [] });

    const [plannedById, dailyRows] = await Promise.all([
      sumPlannedByProject(projects, category),
      ActualCost.aggregate([
        ...actualCostStages(projects, category, null, end),
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$costDate' } },
            actual: { $sum: '$cost' },
          },
        },
        { $sort: { _id: 1 } },
      ]),
    ]);

    const totalPlanned = [...plannedById.values()].reduce((sum, v) => sum + v, 0);
    const startKey = start ? start.toISOString().slice(0, DAY_KEY_LENGTH) : null;
    let cumulativeActual = 0;
    const points = [];
    dailyRows.forEach(({ _id: date, actual }) => {
      cumulativeActual += actual;
      if (startKey && date < startKey) return;
      points.push({
        date,
        actual,
        cumulativeActual,
        planned: totalPlanned,
        variance: cumulativeActual - totalPlanned,
      });
    });

    return res.status(200).json({ totalPlanned, points });
  } catch (error) {
    return sendError(res, error, 'bmPlannedVsActualCostController.getCostVarianceTrend');
  }
};

module.exports = { getPlannedVsActual, getCostVarianceTrend, CATEGORIES };
