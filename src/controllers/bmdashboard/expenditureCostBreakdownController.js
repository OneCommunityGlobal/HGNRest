const mongoose = require('mongoose');
const moment = require('moment');
const ExpenditureCostBreakdown = require('../../models/bmdashboard/expenditureCostBreakdown');
const BuildingProject = require('../../models/bmdashboard/buildingProject');
const logger = require('../../startup/logger');

const CATEGORY_KEYS = ['plumbing', 'electrical', 'structural', 'mechanical'];
const DATE_FORMAT = 'YYYY-MM-DD';

const emptyBreakdown = () => CATEGORY_KEYS.reduce((acc, key) => ({ ...acc, [key]: 0 }), {});

const toBreakdown = (rows) => {
  const breakdown = emptyBreakdown();
  rows.forEach(({ _id: category, totalCost }) => {
    const key = String(category || '').toLowerCase();
    if (Object.prototype.hasOwnProperty.call(breakdown, key)) breakdown[key] = totalCost;
  });
  return breakdown;
};

const sumBreakdown = (breakdown) => Object.values(breakdown).reduce((sum, v) => sum + v, 0);

// Percentage change rounded to 1 decimal; null when there is no previous value to compare to
const percentChange = (current, previous) =>
  previous > 0 ? Math.round(((current - previous) / previous) * 1000) / 10 : null;

const aggregateByCategory = (projectId, start, end) =>
  ExpenditureCostBreakdown.aggregate([
    { $match: { projectId, date: { $gte: start, $lte: end } } },
    { $group: { _id: '$category', totalCost: { $sum: '$cost' } } },
  ]);

/**
 * GET /api/bm/expenditure-cost-breakdown/projects
 * Projects that have expenditure data, with their names.
 */
const getProjectsWithExpenditure = async (req, res) => {
  try {
    const projectIds = await ExpenditureCostBreakdown.distinct('projectId');
    const projects = await BuildingProject.find({ _id: { $in: projectIds } })
      .select('name')
      .lean();
    const nameById = new Map(projects.map((p) => [String(p._id), p.name]));

    const data = projectIds
      .map((id) => ({ projectId: String(id), projectName: nameById.get(String(id)) || String(id) }))
      .sort((a, b) => a.projectName.localeCompare(b.projectName));

    return res.status(200).json({ success: true, data });
  } catch (error) {
    logger.logException(error, 'expenditureCostBreakdownController.getProjectsWithExpenditure');
    return res.status(500).json({ success: false, error: 'Failed to fetch projects' });
  }
};

/**
 * GET /api/bm/expenditure-cost-breakdown/:projectId?fromDate=YYYY-MM-DD&toDate=YYYY-MM-DD
 * Cost per category for the range, compared with the previous period of the same length.
 */
const getCostBreakdown = async (req, res) => {
  try {
    const { projectId } = req.params;
    const { fromDate, toDate } = req.query;

    if (!mongoose.Types.ObjectId.isValid(projectId)) {
      return res.status(400).json({ error: 'Invalid project ID' });
    }

    const start = fromDate
      ? moment(fromDate, DATE_FORMAT, true).startOf('day')
      : moment().startOf('month');
    const end = toDate ? moment(toDate, DATE_FORMAT, true).endOf('day') : moment().endOf('day');

    if (!start.isValid() || !end.isValid()) {
      return res.status(400).json({ error: 'Invalid date format. Use YYYY-MM-DD' });
    }
    if (start.isAfter(end)) {
      return res.status(400).json({ error: 'From date cannot be after To date' });
    }
    if (start.isAfter(moment().endOf('day')) || end.isAfter(moment().endOf('day'))) {
      return res.status(400).json({ error: 'Dates cannot be in the future' });
    }

    // Previous period: same number of days, ending the day before `start`
    const periodDays = end.clone().startOf('day').diff(start, 'days') + 1;
    const prevEnd = start.clone().subtract(1, 'day').endOf('day');
    const prevStart = start.clone().subtract(periodDays, 'days').startOf('day');

    const id = new mongoose.Types.ObjectId(projectId);
    const [currentRows, previousRows] = await Promise.all([
      aggregateByCategory(id, start.toDate(), end.toDate()),
      aggregateByCategory(id, prevStart.toDate(), prevEnd.toDate()),
    ]);

    const current = toBreakdown(currentRows);
    const previous = toBreakdown(previousRows);
    const currentTotal = sumBreakdown(current);
    const previousTotal = sumBreakdown(previous);

    const categoryChanges = CATEGORY_KEYS.reduce(
      (acc, key) => ({ ...acc, [key]: percentChange(current[key], previous[key]) }),
      {},
    );

    return res.status(200).json({
      current,
      previous,
      currentTotal,
      previousTotal,
      percentageChange: percentChange(currentTotal, previousTotal),
      categoryChanges,
      dateRange: { from: start.format(DATE_FORMAT), to: end.format(DATE_FORMAT) },
      previousDateRange: { from: prevStart.format(DATE_FORMAT), to: prevEnd.format(DATE_FORMAT) },
    });
  } catch (error) {
    logger.logException(error, 'expenditureCostBreakdownController.getCostBreakdown');
    return res.status(500).json({ error: 'Failed to fetch cost breakdown data' });
  }
};

module.exports = { getProjectsWithExpenditure, getCostBreakdown };
