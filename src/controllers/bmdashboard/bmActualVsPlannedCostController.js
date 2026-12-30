const mongoose = require('mongoose');
const BuildingProject = require('../../models/bmdashboard/buildingProject');
const BuildingTool = require('../../models/bmdashboard/buildingTool');
const { getProjectBudget, budgetTotal } = require('../../utilities/projectBudgetHelper');
const {
  getMaterialPurchaseCostByProject,
} = require('../../services/bmdashboard/materialPurchaseCostService');
const {
  calculateProjectLaborCost,
  sumApprovedPurchases,
} = require('../../services/bmdashboard/costAggregationService');

const roundCurrency = (value) => Math.round(value * 100) / 100;

const getExpensesByProject = async (req, res) => {
  const { projectId } = req.params;

  if (!mongoose.Types.ObjectId.isValid(projectId)) {
    return res.status(400).json({ error: 'Invalid project ID' });
  }

  try {
    const project = await BuildingProject.findById(projectId).lean();

    if (!project) {
      return res.status(404).json({ error: 'Project not found' });
    }

    // Actual costs use the same rules as the other Financials cards (Cost Breakdown by
    // Category, Total Material Cost Per Project), so the numbers agree across the page:
    // labor = member hours x $25/hr, materials and equipment = approved purchases x unit price.
    const [materialRows, tools] = await Promise.all([
      getMaterialPurchaseCostByProject({ projectIds: [projectId] }),
      BuildingTool.find({ project: projectId }, 'purchaseRecord').lean(),
    ]);

    const laborCost = roundCurrency(calculateProjectLaborCost(project));
    const totalMaterialsCost = roundCurrency(
      materialRows.reduce((sum, row) => sum + (row.totalCost || 0), 0),
    );
    const totalEquipmentCost = roundCurrency(sumApprovedPurchases(tools));
    const totalActualCost = roundCurrency(laborCost + totalMaterialsCost + totalEquipmentCost);

    // Planned costs come from the budget set on the Project Dashboard; 0 when none is set
    const budget = await getProjectBudget(projectId);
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
