const mongoose = require('mongoose');
const TimeLog = require('../../models/bmdashboard/buildingTimeLogger');
const BuildingMaterial = require('../../models/bmdashboard/buildingMaterial');
require('../../models/bmdashboard/buildingInventoryType');
const { validateKpiQuery } = require('../../utilities/weeklyProjectSummaryKpiValidation');
const {
  calculateDatedMetrics,
  calculateStockHealth,
} = require('./weeklyProjectSummaryKpiCalculations');

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;
const OBJECT_ID_LENGTH = 24;
const DATE_LENGTH = 10;
const AVAILABILITY = {
  CURRENT_ONLY: 'CURRENT_ONLY',
  PERIOD_COMPARABLE: 'PERIOD_COMPARABLE',
  PARTIAL: 'PARTIAL',
  UNAVAILABLE: 'UNAVAILABLE',
};

function unavailableMetric(unit, reason) {
  return {
    value: null,
    unit,
    availability: AVAILABILITY.UNAVAILABLE,
    unavailableReason: reason,
    trend: null,
    comparisons: { wow: null, mom: null },
    alerts: null,
  };
}

function getProjectId(project) {
  if (!project || typeof project !== 'object' || Array.isArray(project)) {
    throw new TypeError('A single building project document is required');
  }

  const { _id } = project;
  if (_id instanceof mongoose.Types.ObjectId) return _id.toHexString();
  if (typeof _id === 'string' && _id.length === OBJECT_ID_LENGTH && OBJECT_ID_PATTERN.test(_id)) {
    return _id;
  }

  throw new TypeError('A building project document with a valid ObjectId is required');
}

/**
 * Builds a current snapshot from one already-loaded building project.
 * The caller must independently authorize the project before loading or using it.
 * This helper performs no database queries and does not accept a request query.
 */
function buildProjectKpiSnapshot(project) {
  const projectId = getProjectId(project);
  const members = Array.isArray(project.members)
    ? {
        value: project.members.length,
        unit: 'members',
        availability: AVAILABILITY.CURRENT_ONLY,
        unavailableReason: null,
        trend: null,
        comparisons: { wow: null, mom: null },
        alerts: null,
      }
    : unavailableMetric('members', 'Project member data is missing or is not an array.');

  return {
    projectId,
    metrics: {
      hours: unavailableMetric('hours', 'Reliable dated project hours are not available.'),
      materialsCost: unavailableMetric(
        'USD',
        'Purchase price provenance is not reliable for project materials.',
      ),
      equipmentCost: unavailableMetric(
        'USD',
        'Equipment records lack prices; the existing equipment-cost aggregate uses tools.',
      ),
      wastePercentage: unavailableMetric(
        '%',
        'A project waste percentage formula has not been approved.',
      ),
      members,
      rentals: unavailableMetric(
        null,
        'Rental records do not establish whether an item has been returned or is still active.',
      ),
      mostBoughtMaterial: unavailableMetric(
        null,
        'A consistent comparison across material units has not been established.',
      ),
      stockHealth: unavailableMetric(
        null,
        'Project inventory reorder thresholds are not available.',
      ),
    },
  };
}

/**
 * Loads data for exactly one independently authorized project. Dates are inclusive UTC days.
 * The existing synchronous snapshot remains available for callers that do not request data.
 */
async function buildProjectKpiReport(project, { startDate, endDate } = {}) {
  const snapshot = buildProjectKpiSnapshot(project);
  const error = validateKpiQuery({
    projectId: snapshot.projectId,
    startDate,
    endDate,
    trendDays: '90',
  });
  if (error) throw new TypeError(error);
  if (endDate > new Date().toISOString().slice(0, DATE_LENGTH)) {
    throw new TypeError('endDate must not be in the future');
  }

  const projectId = new mongoose.Types.ObjectId(snapshot.projectId);
  const [logs, materials] = await Promise.all([
    TimeLog.find({ project: projectId }).lean(),
    BuildingMaterial.find({ project: projectId })
      .populate({ path: 'itemType', select: '_id name unit' })
      .lean(),
  ]);
  const dated = calculateDatedMetrics(logs, materials, startDate, endDate);
  return {
    ...snapshot,
    metrics: {
      ...snapshot.metrics,
      ...dated,
      stockHealth: calculateStockHealth(materials),
    },
  };
}

module.exports = { buildProjectKpiSnapshot, buildProjectKpiReport, AVAILABILITY };
