const mongoose = require('mongoose');
const BuildingProject = require('../../models/bmdashboard/buildingProject');
const { getProjectBudget, budgetTotal } = require('../../utilities/projectBudgetHelper');
const yearMonthDayDateValidator = require('../../utilities/yearMonthDayDateValidator');
const {
  getMaterialPurchaseCostByProject,
} = require('../../services/bmdashboard/materialPurchaseCostService');
const { getLaborAndEquipmentCosts } = require('../../services/bmdashboard/costAggregationService');

const roundCurrency = (value) => Math.round(value * 100) / 100;
const sumBy = (rows, field) => rows.reduce((sum, row) => sum + (row[field] || 0), 0);

const getExpensesByProject = async (req, res) => {
  const { projectId } = req.params;
  const toDate = req.query?.toDate;

  if (!mongoose.Types.ObjectId.isValid(projectId)) {
    return res.status(400).json({ error: 'Invalid project ID' });
  }

  try {
    if (toDate && !yearMonthDayDateValidator(toDate)) {
      return res.status(400).json({ error: 'toDate must be YYYY-MM-DD' });
    }

    const project = await BuildingProject.findById(projectId).lean();

    if (!project) {
      return res.status(404).json({ error: 'Project not found' });
    }

    // Same cost functions as Cost Breakdown by Category and Total Material Cost Per Project,
    // so the numbers agree across the page.
    const [materialRows, costRows] = await Promise.all([
      getMaterialPurchaseCostByProject({ projectIds: [projectId] }),
      getLaborAndEquipmentCosts({ projectId }),
    ]);
    const costOf = (category) =>
      roundCurrency(
        sumBy(
          costRows.filter((row) => row.category === category),
          'amount',
        ),
      );

    const laborCost = costOf('Total Cost of Labor');
    const totalMaterialsCost = roundCurrency(sumBy(materialRows, 'totalCost'));
    const totalEquipmentCost = costOf('Total Cost of Equipment');
    const totalActualCost = roundCurrency(laborCost + totalMaterialsCost + totalEquipmentCost);

    // Planned costs come from the budget in effect on toDate (or today); 0 when there is none
    const budget = await getProjectBudget(projectId, toDate);
    const planned = budget?.categories || {};

    res.json({
      projectId,
      projectName: project.name,
      totalActualCost,
      totalPlannedCost: budgetTotal(budget),
      hasBudget: Boolean(budget),
      breakdown: [
        { category: 'Labor', actualCost: laborCost, plannedCost: planned.labor || 0 },
        {
          category: 'Equipment',
          actualCost: totalEquipmentCost,
          plannedCost: planned.equipment || 0,
        },
        {
          category: 'Materials',
          actualCost: totalMaterialsCost,
          plannedCost: planned.materials || 0,
        },
      ],
    });
  } catch (error) {
    console.error('Error fetching project expenses:', error.message);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

module.exports = { getExpensesByProject };
