const BuildingProject = require('../../models/bmdashboard/buildingProject');
const {
  buildingMaterial,
  buildingEquipment,
} = require('../../models/bmdashboard/buildingInventoryItem');

const getExpensesByProject = async (req, res) => {
  const { projectId } = req.params;

  try {
    // Fetch project data directly from the database
    const project = await BuildingProject.findById(projectId).lean();

    if (!project) {
      return res.status(404).json({ error: 'Project not found' });
    }

    // Extract members and hours worked
    const members = project.members || [];
    const hoursWorked = members.reduce((sum, member) => sum + member.hours, 0);
    const numMembers = members.length;

    const unitMaterialCost = 10; // Assume each unit costs $10
    const unitRentalRate = 50; // Assume $50 per day rental rate

    // Materials and equipment live in buildingInventoryItems, not on the project document.
    // No random fallbacks: the same project must always return the same numbers.
    const [materials, equipment] = await Promise.all([
      buildingMaterial.find({ project: projectId }, 'stockBought').lean(),
      buildingEquipment.find({ project: projectId }, 'purchaseRecord.estUsageTime').lean(),
    ]);

    // Calculate material cost (sum of all materials' quantity * unit cost)
    const totalMaterialsCost = materials.reduce(
      (acc, mat) => acc + (mat.stockBought || 0) * unitMaterialCost,
      0,
    );

    // Calculate equipment cost (rental rate * number of days rented, e.g. "5 days")
    const totalEquipmentCost = equipment.reduce((acc, item) => {
      const rentalDays = (item.purchaseRecord || []).reduce(
        (total, record) => total + (parseInt(record.estUsageTime, 10) || 0),
        0,
      );
      return acc + rentalDays * unitRentalRate;
    }, 0);

    // Calculate labor cost
    const baseRate = 20;
    const adjustmentFactor = Math.max(0.5, 1 - 0.01 * numMembers);
    // hoursWorked is already summed across members, so it is not multiplied by numMembers again
    const laborCost = baseRate * hoursWorked * adjustmentFactor;

    // Calculate total actual cost
    const totalActualCost = totalMaterialsCost + totalEquipmentCost + laborCost;

    // Predict the planned cost with adjusted coefficients
    const coefMaterials = 0.8; // Reduced coefficient for materials
    const coefEquipment = 0.7; // Reduced coefficient for equipment
    const coefMembers = 0.4; // Reduced coefficient for members
    const coefLabor = 0.6; // Reduced coefficient for labor cost
    const intercept = 1000; // Reduced baseline cost

    const predictedCost =
      intercept +
      coefMaterials * totalMaterialsCost +
      coefEquipment * totalEquipmentCost +
      coefMembers * numMembers +
      // Plan labor in dollars like the actual cost, not in raw hours
      coefLabor * laborCost;

    // Ensure planned cost is not greater than actual cost
    const totalPlannedCost = Math.min(predictedCost, totalActualCost);

    // Prepare the response
    const responsePayload = {
      projectId,
      projectName: project.name,
      totalActualCost,
      totalPlannedCost,
      breakdown: [
        { category: 'Labor', actualCost: laborCost, plannedCost: totalPlannedCost * 0.4 },
        {
          category: 'Equipment',
          actualCost: totalEquipmentCost,
          plannedCost: totalPlannedCost * 0.3,
        },
        {
          category: 'Materials',
          actualCost: totalMaterialsCost,
          plannedCost: totalPlannedCost * 0.3,
        },
      ],
    };

    res.json(responsePayload);
  } catch (error) {
    console.error('Error fetching project expenses:', error.message);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

module.exports = { getExpensesByProject };
