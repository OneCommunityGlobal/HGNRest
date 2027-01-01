const mongoose = require('mongoose');
const ProjectBudget = require('../models/bmdashboard/projectBudget');

// Category keys stored on the budget -> names the Financials charts use
const CATEGORY_LABELS = {
  labor: 'Labor',
  materials: 'Materials',
  equipment: 'Equipment',
};

const EXPENDITURE_TYPE_KEYS = ['plumbing', 'electrical', 'structural', 'mechanical'];

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// Effective dates are calendar days stored as UTC midnight, so compare whole UTC days
const utcDay = (date) => Math.floor(new Date(date).getTime() / MS_PER_DAY);

// The version with the latest effective date on or before the day (today when not given).
// Versions are listed newest save first, so the newest save wins when dates are equal.
const budgetInEffect = (budget, day) => {
  if (!budget) return null;
  const lastDay = utcDay(day || new Date());
  const started = [budget, ...(budget.history || [])].filter(
    ({ effectiveDate }) => effectiveDate && utcDay(effectiveDate) <= lastDay,
  );
  started.sort((a, b) => utcDay(b.effectiveDate) - utcDay(a.effectiveDate));
  return started[0] || null;
};

// The project's budget in effect on the day, or null when there is none (or the id is invalid)
const getProjectBudget = async (projectId, day) => {
  if (!mongoose.Types.ObjectId.isValid(projectId)) return null;
  return budgetInEffect(await ProjectBudget.findOne({ projectId }).lean(), day);
};

const budgetTotal = (budget) =>
  Object.keys(CATEGORY_LABELS).reduce((sum, key) => sum + (budget?.categories?.[key] || 0), 0);

// [{ category: 'Labor', amount }, ...] in chart naming; empty when there is no budget
const toCategoryList = (budget) =>
  budget
    ? Object.entries(CATEGORY_LABELS).map(([key, category]) => ({
        category,
        amount: budget.categories?.[key] || 0,
      }))
    : [];

module.exports = {
  CATEGORY_LABELS,
  EXPENDITURE_TYPE_KEYS,
  budgetInEffect,
  getProjectBudget,
  budgetTotal,
  toCategoryList,
};
