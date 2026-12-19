const mongoose = require('mongoose');
const BuildingProject = require('../../models/bmdashboard/buildingProject');
const BuildingTool = require('../../models/bmdashboard/buildingTool');
const Expenditure = require('../../models/bmdashboard/expenditure');
const logger = require('../../startup/logger');
const {
  getMaterialPurchaseCostByProject,
} = require('../../services/bmdashboard/materialPurchaseCostService');
const { calculateProjectLaborCost } = require('../../services/bmdashboard/costAggregationService');

// Fixed order so the chart and category dropdown never reshuffle between loads.
const CATEGORIES = ['Labor', 'Equipment', 'Materials'];

/**
 * Equipment cost from approved tool purchases (quantity x unit price).
 * Same rule as bmFinancialController.calculateToolsCost, so it matches the Financials cards.
 */
function sumApprovedToolPurchases(tools) {
  return tools.reduce((total, tool) => {
    const records = Array.isArray(tool.purchaseRecord) ? tool.purchaseRecord : [];
    return (
      total +
      records.reduce((sum, record) => {
        if ((record.status || '').trim().toLowerCase() !== 'approved') return sum;
        return sum + (record.quantity || 0) * (record.unitPrice || 0);
      }, 0)
    );
  }, 0);
}

/**
 * Planned amounts per category from the Expenditure collection (type 'planned').
 * Categories with no planned records are left out of the map.
 */
async function getPlannedCostByCategory(projectObjectId) {
  const rows = await Expenditure.aggregate([
    { $match: { projectId: projectObjectId, type: 'planned' } },
    { $group: { _id: '$category', amount: { $sum: '$amount' } } },
  ]);
  return new Map(rows.map((row) => [row._id, row.amount]));
}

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

    const projectObjectId = new mongoose.Types.ObjectId(projectId);

    const [materialRows, tools, plannedByCategory] = await Promise.all([
      getMaterialPurchaseCostByProject({ projectIds: [projectId] }),
      BuildingTool.find({ project: projectObjectId }).select('purchaseRecord').lean(),
      getPlannedCostByCategory(projectObjectId),
    ]);

    const actualByCategory = {
      Labor: calculateProjectLaborCost(project),
      Equipment: sumApprovedToolPurchases(tools),
      Materials: materialRows.reduce((sum, row) => sum + (row.totalCost || 0), 0),
    };

    // No planned record for a category means 0, never an estimate.
    const breakdown = CATEGORIES.map((category) => ({
      category,
      actualCost: actualByCategory[category],
      plannedCost: plannedByCategory.get(category) || 0,
    }));

    const totalActualCost = breakdown.reduce((sum, item) => sum + item.actualCost, 0);
    const totalPlannedCost = breakdown.reduce((sum, item) => sum + item.plannedCost, 0);

    return res.status(200).json({
      projectId,
      projectName: project.name,
      totalActualCost,
      totalPlannedCost,
      breakdown,
    });
  } catch (error) {
    logger.logException(error, 'bmActualVsPlannedCostController.getExpensesByProject', {
      projectId,
    });
    return res.status(500).json({ error: 'Internal Server Error' });
  }
};

module.exports = { getExpensesByProject };
