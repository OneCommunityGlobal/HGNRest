const mongoose = require('mongoose');
const BuildingProject = require('../../models/bmdashboard/buildingProject');
const { getProjectBudget, budgetTotal } = require('../../utilities/projectBudgetHelper');
const {
  buildingMaterial,
  buildingEquipment,
} = require('../../models/bmdashboard/buildingInventoryItem');

const DAYS_PER_UNIT = { day: 1, week: 7, month: 30, year: 365 };

// estUsageTime is free text from the equipment purchase form, e.g. "5 days", "2 weeks", "1 month".
// A bare number counts as days; text without a number counts as 0.
const usageTimeToDays = (estUsageTime) => {
  const match = /(\d+(?:\.\d+)?)\s*(day|week|month|year)?/i.exec(String(estUsageTime ?? ''));
  if (!match) return 0;
  const unit = (match[2] || 'day').toLowerCase();
  return Number(match[1]) * DAYS_PER_UNIT[unit];
};

const roundCurrency = (value) => Math.round(value * 100) / 100;

const getExpensesByProject = async (req, res) => {
  const { projectId } = req.params;

  if (!mongoose.Types.ObjectId.isValid(projectId)) {
    return res.status(400).json({ error: 'Invalid project ID' });
  }

  try {
    // Fetch project data directly from the database
    const project = await BuildingProject.findById(projectId).lean();

    if (!project) {
      return res.status(404).json({ error: 'Project not found' });
    }

    // Extract members and hours worked
    const members = project.members || [];
    const hoursWorked = members.reduce((sum, member) => sum + (Number(member?.hours) || 0), 0);
    const numMembers = members.length;

    const unitMaterialCost = 10; // Assume each unit costs $10
    const unitRentalRate = 50; // Assume $50 per day rental rate

    // Materials and equipment live in buildingInventoryItems, not on the project document.
    // No random fallbacks: the same project must always return the same numbers.
    const [materials, equipment] = await Promise.all([
      buildingMaterial.find({ project: projectId }, 'stockBought').lean(),
      buildingEquipment
        .find(
          { project: projectId },
          'purchaseRecord.estUsageTime purchaseRecord.quantity purchaseRecord.status',
        )
        .lean(),
    ]);

    // Calculate material cost (sum of all materials' quantity * unit cost)
    const totalMaterialsCost = materials.reduce(
      (acc, mat) => acc + (mat.stockBought || 0) * unitMaterialCost,
      0,
    );

    // Calculate equipment cost: rental rate * days rented * quantity, for approved rentals only.
    // Pending and rejected purchase requests are not money spent yet.
    const totalEquipmentCost = equipment.reduce((acc, item) => {
      const rentalCost = (item.purchaseRecord || [])
        .filter((record) => record.status === 'Approved')
        .reduce(
          (total, record) =>
            total +
            usageTimeToDays(record.estUsageTime) * (Number(record.quantity) || 0) * unitRentalRate,
          0,
        );
      return acc + rentalCost;
    }, 0);

    // Calculate labor cost
    const baseRate = 20;
    const adjustmentFactor = Math.max(0.5, 1 - 0.01 * numMembers);
    // hoursWorked is already summed across members, so it is not multiplied by numMembers again
    const laborCost = roundCurrency(baseRate * hoursWorked * adjustmentFactor);

    // Calculate total actual cost
    const totalActualCost = roundCurrency(totalMaterialsCost + totalEquipmentCost + laborCost);

    // Planned costs come from the budget set on the Project Dashboard; 0 when none is set
    const budget = await getProjectBudget(projectId);
    const planned = budget?.categories || {};

    // Prepare the response
    const responsePayload = {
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
    };

    res.json(responsePayload);
  } catch (error) {
    console.error('Error fetching project expenses:', error.message);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

module.exports = { getExpensesByProject, usageTimeToDays };
