const mongoose = require('mongoose');
const Expenditure = require('../../models/bmdashboard/expenditure');
const logger = require('../../startup/logger');
const {
  getMaterialPurchaseCostByProject,
} = require('../../services/bmdashboard/materialPurchaseCostService');

const MATERIALS_CATEGORY = 'Materials';

exports.getProjectExpensesPie = async (req, res) => {
  try {
    const { projectId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(projectId)) {
      return res.status(400).json({ message: 'Invalid project ID' });
    }

    const [data, materialRows] = await Promise.all([
      Expenditure.aggregate([
        { $match: { projectId: new mongoose.Types.ObjectId(projectId) } },
        {
          $group: {
            _id: { type: '$type', category: '$category' },
            amount: { $sum: '$amount' },
          },
        },
      ]),
      getMaterialPurchaseCostByProject({ projectIds: [projectId] }),
    ]);

    const result = { actual: [], planned: [] };

    data.forEach((item) => {
      const { type, category } = item._id;
      // Actual materials come from approved purchases below, not from the expenditure records
      if (type === 'actual' && category === MATERIALS_CATEGORY) return;
      result[type].push({ category, amount: item.amount });
    });

    // Same calculation as Total Material Cost Per Project, so both dashboards agree
    result.actual.push({
      category: MATERIALS_CATEGORY,
      amount: materialRows.reduce((sum, row) => sum + (row.totalCost || 0), 0),
    });

    return res.json(result);
  } catch (error) {
    logger.logException(error, 'expenditureController.getProjectExpensesPie', {
      projectId: req.params.projectId,
    });
    return res.status(500).json({ message: 'Server error retrieving expenses pie data.' });
  }
};

exports.getProjectIdsWithExpenditure = async (_req, res) => {
  try {
    const projectIds = await Expenditure.distinct('projectId');
    return res.status(200).json(projectIds);
  } catch (error) {
    logger.logException(error, 'expenditureController.getProjectIdsWithExpenditure');
    return res.status(500).json({ message: 'Failed to retrieve project IDs' });
  }
};
