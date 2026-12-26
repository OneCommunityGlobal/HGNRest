const mongoose = require('mongoose');
const logger = require('../../startup/logger');
const { validateKpiQuery } = require('../../utilities/weeklyProjectSummaryKpiValidation');
const {
  buildProjectKpiReport,
} = require('../../services/bmdashboard/weeklyProjectSummaryKpiService');

const DATE_LENGTH = 10;
const OBJECT_ID_PATTERN = /^[0-9a-f]{24}$/i;
const SERVICE_UNAVAILABLE = 503;

function projectIdOf(project) {
  const id = project?._id;
  if (id instanceof mongoose.Types.ObjectId) return id.toHexString();
  if (typeof id === 'string' && OBJECT_ID_PATTERN.test(id)) return id.toLowerCase();
  throw new TypeError('Authorization returned an invalid project');
}

function validateAuthorizedProjects(projects, requestedId) {
  if (!Array.isArray(projects)) throw new TypeError('Authorization must return project documents');
  const ids = projects.map(projectIdOf);
  if (new Set(ids).size !== ids.length) {
    throw new TypeError('Authorization returned duplicate projects');
  }
  if (requestedId !== 'all' && (ids.length !== 1 || ids[0] !== requestedId.toLowerCase())) {
    throw new TypeError('Authorization returned an unexpected project');
  }
}

function selectTrend(metric, trendDays) {
  if (metric.trend === null) return metric;
  const { trend } = metric;
  if (!trend || !trend.series || !Array.isArray(trend.series[trendDays])) {
    throw new TypeError('KPI service returned an invalid trend');
  }
  const selectedTrend = {
    ...trend,
    series: { [trendDays]: trend.series[trendDays] },
  };
  if (trend.unavailableReasons) {
    selectedTrend.unavailableReasons = {};
    if (Object.prototype.hasOwnProperty.call(trend.unavailableReasons, trendDays)) {
      selectedTrend.unavailableReasons[trendDays] = trend.unavailableReasons[trendDays];
    }
  }
  return { ...metric, trend: selectedTrend };
}

function selectReportTrend(report, trendDays) {
  if (!report || !report.metrics || typeof report.metrics !== 'object') {
    throw new TypeError('KPI service returned an invalid report');
  }
  return {
    ...report,
    metrics: Object.fromEntries(
      Object.entries(report.metrics).map(([name, metric]) => [
        name,
        selectTrend(metric, trendDays),
      ]),
    ),
  };
}

/**
 * This factory is not a project authorization policy. Register only behind trusted
 * authentication and with an approved resolver. The resolver must return only
 * authorized project documents and may return NOT_FOUND only when the policy
 * permits that disclosure. No resolver means fail closed.
 */
function createKpiHandler({ authorizeAndLoadProjects, getReport = buildProjectKpiReport } = {}) {
  return async function getProjectKpis(req, res) {
    if (
      typeof req.user?.requestorId !== 'string' ||
      !OBJECT_ID_PATTERN.test(req.user.requestorId)
    ) {
      return res
        .status(401)
        .json({ error: 'Unauthorized', message: 'Authentication is required.' });
    }

    const validationError = validateKpiQuery(req.query);
    if (validationError) {
      return res.status(400).json({ error: 'Validation Error', message: validationError });
    }
    const { projectId, startDate, endDate, trendDays } = req.query;
    if (endDate > new Date().toISOString().slice(0, DATE_LENGTH)) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'endDate must not be in the future',
      });
    }
    if (typeof authorizeAndLoadProjects !== 'function') {
      return res.status(SERVICE_UNAVAILABLE).json({
        error: 'Service Unavailable',
        message: 'Project-level KPI authorization is not configured.',
      });
    }

    try {
      const access = await authorizeAndLoadProjects(req.user, projectId);
      if (access?.status === 'DENIED') {
        return res.status(403).json({ error: 'Forbidden', message: 'Project access denied.' });
      }
      if (access?.status === 'NOT_FOUND') {
        return res.status(404).json({ error: 'Not Found', message: 'Building project not found.' });
      }
      if (access?.status !== 'AUTHORIZED') throw new TypeError('Invalid authorization result');
      validateAuthorizedProjects(access.projects, projectId);

      const reports = await Promise.all(
        access.projects.map((project) => getReport(project, { startDate, endDate })),
      );
      const selectedReports = reports.map((report, index) => {
        if (
          typeof report?.projectId !== 'string' ||
          report.projectId.toLowerCase() !== projectIdOf(access.projects[index])
        ) {
          throw new TypeError('KPI service returned an unexpected project');
        }
        return selectReportTrend(report, trendDays);
      });
      return res.status(200).json({
        reportingPeriod: { startDate, endDate, timezone: 'UTC' },
        trendDays: Number(trendDays),
        projects: selectedReports,
      });
    } catch (error) {
      const trackingId = logger.logException(
        error,
        'weeklyProjectSummaryKpiController.getProjectKpis',
        {
          endpoint: '/api/bm/weekly-project-summary/kpis',
        },
      );
      return res.status(500).json({
        error: 'Internal Server Error',
        message: 'An unexpected error occurred while fetching project KPI metrics.',
        trackingId,
      });
    }
  };
}

module.exports = { createKpiHandler, getProjectKpis: createKpiHandler() };
