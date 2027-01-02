const mongoose = require('mongoose');
const Cost = require('../../models/costs');
const { COST_CATEGORIES, DEFAULT_HOURLY_RATE } = require('../../models/costs');
const BuildingProject = require('../../models/bmdashboard/buildingProject');
const BuildingMaterial = require('../../models/bmdashboard/buildingMaterial');
const BuildingTool = require('../../models/bmdashboard/buildingTool');
const logger = require('../../startup/logger');

/**
 * Calculates labor cost for a building project from member hours.
 * Aligned with bmFinancialController.calculateLaborCost logic.
 *
 * @param {Object} project - Building project document with members array
 * @param {number} [hourlyRate] - Hourly rate for labor cost calculation
 * @returns {number} Total labor cost
 */
function calculateProjectLaborCost(project, hourlyRate = DEFAULT_HOURLY_RATE) {
  if (!project || !Array.isArray(project.members)) return 0;

  return project.members.reduce((total, member) => {
    const hoursWorked = Number(member?.hours) || 0; // missing or non-numeric hours count as 0
    return total + hoursWorked * hourlyRate;
  }, 0);
}

/**
 * Cost of one purchase record: quantity x unit price when approved, otherwise 0.
 * Pending and rejected requests are not money spent.
 *
 * @param {Object} record - purchaseRecord subdocument
 * @returns {number}
 */
function approvedPurchaseAmount(record) {
  const status = (record?.status || '').trim().toLowerCase();
  if (status !== 'approved') return 0;
  return (Number(record.quantity) || 0) * (Number(record.unitPrice) || 0);
}

/**
 * Extracts approved purchase records grouped by date from inventory documents.
 * Used for both materials and tools/equipment.
 *
 * @param {Array} inventoryDocs - Array of buildingMaterial or buildingTool documents
 * @returns {Map<string, number>} Map of ISO date string → summed cost for that date
 */
function aggregateApprovedPurchasesByDate(inventoryDocs) {
  const costsByDate = new Map();

  inventoryDocs.forEach((doc) => {
    if (!Array.isArray(doc.purchaseRecord)) return;

    doc.purchaseRecord.forEach((record) => {
      const amount = approvedPurchaseAmount(record);
      if (amount <= 0) return;

      const costDate = record.date ? new Date(record.date) : new Date();
      const dateKey = costDate.toISOString().split('T')[0];

      costsByDate.set(dateKey, (costsByDate.get(dateKey) || 0) + amount);
    });
  });

  return costsByDate;
}

/**
 * Day a project's labor cost is recorded on. Member hours have no dates of their own.
 */
function laborDateKey(project) {
  const laborDate = project.dateCreated || project.createdAt || new Date();
  return new Date(laborDate).toISOString().split('T')[0];
}

/**
 * Labor and equipment costs, one row per project, category and date. Used by both Cost
 * Breakdown by Category and Actual vs Planned Costs, so the two charts always agree.
 *
 * Costs are computed from current member hours and approved tool purchases, not from the
 * stored 'aggregation' entries, which are only as recent as the last refresh. Entries added
 * by an admin count on top, and one with the same project, category and date as a computed
 * cost (a correction) replaces it.
 *
 * Materials are not included: see getMaterialPurchaseCostByProject.
 *
 * @returns {Promise<Array<{projectId: string, projectName: string, category: string, amount: number}>>}
 */
async function getLaborAndEquipmentCosts({ projectId, startDate, endDate } = {}) {
  const [LABOR, , EQUIPMENT] = COST_CATEGORIES;
  // Never put the raw request value in a query
  const projectObjectId = projectId ? new mongoose.Types.ObjectId(projectId) : null;
  const [projects, tools, entries] = await Promise.all([
    BuildingProject.find(projectObjectId ? { _id: projectObjectId } : {}).lean(),
    BuildingTool.find(
      projectObjectId ? { project: projectObjectId } : {},
      'project purchaseRecord',
    ).lean(),
    Cost.find({
      source: { $ne: 'aggregation' },
      category: { $in: [LABOR, EQUIPMENT] },
      ...(projectObjectId && { projectId: projectObjectId }),
    }).lean(),
  ]);

  const toolsByProject = new Map();
  tools.forEach((tool) => {
    const key = String(tool.project);
    toolsByProject.set(key, [...(toolsByProject.get(key) || []), tool]);
  });

  const rowKey = (row) =>
    `${row.projectId}|${row.category}|${row.costDate && new Date(row.costDate).getTime()}`;
  const overridden = new Set(entries.map(rowKey));

  const computed = projects.flatMap((project) => {
    const toRow = (category, dateKey, amount) => ({
      projectId: project._id,
      projectName: project.name,
      category,
      costDate: new Date(dateKey),
      amount,
    });
    const equipmentByDate = aggregateApprovedPurchasesByDate(
      toolsByProject.get(String(project._id)) || [],
    );
    return [
      toRow(LABOR, laborDateKey(project), calculateProjectLaborCost(project)),
      ...[...equipmentByDate].map(([dateKey, amount]) => toRow(EQUIPMENT, dateKey, amount)),
    ].filter((row) => row.amount > 0 && !overridden.has(rowKey(row)));
  });

  return [...computed, ...entries]
    .filter(
      ({ costDate }) =>
        (!startDate || new Date(costDate) >= new Date(startDate)) &&
        (!endDate || new Date(costDate) <= new Date(endDate)),
    )
    .map((row) => ({
      projectId: String(row.projectId),
      projectName: row.projectName || 'Unknown',
      category: row.category,
      amount: Number(row.amount) || 0,
    }));
}

/**
 * Builds bulk upsert operations for a given category's cost-by-date map.
 *
 * @param {Object} projectInfo - Project metadata
 * @param {ObjectId} projectInfo.projectId - Building project ID
 * @param {string} projectInfo.projectName - Building project name
 * @param {string} projectInfo.projectType - Building project type
 * @param {string} category - One of COST_CATEGORIES
 * @param {Map<string, number>} costsByDate - Map of date string → amount
 * @returns {Array} Array of bulkWrite updateOne operations
 */
function buildUpsertOps(projectInfo, category, costsByDate) {
  const { projectId, projectName, projectType } = projectInfo;
  const ops = [];
  const now = new Date();

  costsByDate.forEach((amount, dateKey) => {
    ops.push({
      updateOne: {
        filter: {
          projectId,
          category,
          costDate: new Date(dateKey),
        },
        update: {
          $set: {
            amount,
            projectName,
            projectType: projectType || 'private',
            lastUpdated: now,
            calculatedAt: now,
            source: 'aggregation',
          },
        },
        upsert: true,
      },
    });
  });

  return ops;
}

/**
 * Runs cost aggregation for one or more building projects.
 * Reads from BuildingProject, BuildingMaterial, BuildingTool and writes
 * materialized Cost documents using upsert by (projectId, category, costDate).
 *
 * @param {Array<ObjectId|string>} [projectIds] - Specific project IDs to aggregate. If omitted, aggregates all.
 * @returns {Promise<{updated: number, errors: Array}>}
 */
async function runCostAggregation(projectIds) {
  const result = { updated: 0, errors: [] };

  try {
    let projects;
    if (projectIds && projectIds.length > 0) {
      const objectIds = projectIds.map((id) =>
        typeof id === 'string' ? new mongoose.Types.ObjectId(id) : id,
      );
      projects = await BuildingProject.find({ _id: { $in: objectIds } });
    } else {
      projects = await BuildingProject.find({});
    }

    if (!projects.length) {
      return result;
    }

    const aggregationPromises = projects.map(async (project) => {
      const projectOps = [];
      const projectId = project._id;
      const projectName = project.name || 'Unnamed Project';
      const projectType = project.projectType || 'private';

      try {
        // --- Labor ---
        const laborCost = calculateProjectLaborCost(project);
        if (laborCost > 0) {
          const laborCostsByDate = new Map([[laborDateKey(project), laborCost]]);
          projectOps.push(
            ...buildUpsertOps(
              { projectId, projectName, projectType },
              COST_CATEGORIES[0], // 'Total Cost of Labor'
              laborCostsByDate,
            ),
          );
        }

        // --- Materials ---
        const materials = await BuildingMaterial.find({ project: projectId });
        const materialCostsByDate = aggregateApprovedPurchasesByDate(materials);
        if (materialCostsByDate.size > 0) {
          projectOps.push(
            ...buildUpsertOps(
              { projectId, projectName, projectType },
              COST_CATEGORIES[1], // 'Total Cost of Materials'
              materialCostsByDate,
            ),
          );
        }

        // --- Equipment (Tools) ---
        const tools = await BuildingTool.find({ project: projectId });
        const toolCostsByDate = aggregateApprovedPurchasesByDate(tools);
        if (toolCostsByDate.size > 0) {
          projectOps.push(
            ...buildUpsertOps(
              { projectId, projectName, projectType },
              COST_CATEGORIES[2], // 'Total Cost of Equipment'
              toolCostsByDate,
            ),
          );
        }

        // Execute bulk write for this project
        if (projectOps.length > 0) {
          const writeResult = await Cost.bulkWrite(projectOps, { ordered: false });
          result.updated += writeResult.upsertedCount + writeResult.modifiedCount;
        }
      } catch (err) {
        const errorMsg = `Aggregation failed for project ${projectId}: ${err.message}`;
        logger.logException(err, 'costAggregationService.runCostAggregation', {
          projectId: projectId.toString(),
        });
        result.errors.push(errorMsg);
      }
    });

    await Promise.all(aggregationPromises);
  } catch (err) {
    logger.logException(err, 'costAggregationService.runCostAggregation');
    result.errors.push(`Aggregation failed: ${err.message}`);
  }

  return result;
}

/**
 * Debounce map: projectId string → timeout handle.
 * Prevents rapid repeated aggregation for the same project.
 */
const debounceTimers = new Map();
const DEBOUNCE_DELAY_MS = 30000;

/**
 * Triggers cost aggregation for a single project with debouncing.
 * Multiple rapid calls for the same project are collapsed into one execution.
 *
 * @param {ObjectId|string} projectId - The building project ID to aggregate
 */
function triggerProjectAggregation(projectId) {
  const key = projectId.toString();

  if (debounceTimers.has(key)) {
    clearTimeout(debounceTimers.get(key));
  }

  const timer = setTimeout(async () => {
    debounceTimers.delete(key);
    try {
      await runCostAggregation([projectId]);
    } catch (err) {
      logger.logException(err, 'costAggregationService.triggerProjectAggregation', {
        projectId: key,
      });
    }
  }, DEBOUNCE_DELAY_MS);

  debounceTimers.set(key, timer);
}

module.exports = {
  runCostAggregation,
  triggerProjectAggregation,
  getLaborAndEquipmentCosts,
};
