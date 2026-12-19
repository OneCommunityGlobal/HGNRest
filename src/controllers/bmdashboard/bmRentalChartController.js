const mongoose = require('mongoose');

// Rentals that are still out, plus ones already given back, so past date ranges keep
// their items. Tools use 'Rental', equipment can also be 'Rented'.
const RENTAL_ITEM_STATUSES = ['Rental', 'Rented', 'Returned'];
const ACTIVE_RENTAL_STATUSES = new Set(['Rental', 'Rented']);

const parseDate = (value) => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

const endOfDay = (date) => {
  const end = new Date(date);
  end.setUTCHours(23, 59, 59, 999);
  return end;
};

// Mongo date filter for an optional start/end day; the end day is included in full.
const buildDateRangeMatch = (startDate, endDate) => {
  if (!startDate && !endDate) return null;
  const range = {};
  if (startDate) range.$gte = new Date(startDate);
  if (endDate) range.$lte = endOfDay(new Date(endDate));
  return range;
};

// A rental runs from rentedOnDate until it is returned. Items still out have no end yet;
// returned items without a return date fall back to their due date.
const overlapsRange = (item, start, end) => {
  const rentedOn = parseDate(item.rentedOnDate);
  if (end && rentedOn && rentedOn > end) return false;
  if (!start || ACTIVE_RENTAL_STATUSES.has(item.purchaseStatus)) return true;
  const rentalEnd = parseDate(item.rentalReturnedDate) || parseDate(item.rentalDueDate);
  return !rentalEnd || rentalEnd >= start;
};

const bmRentalChartController = function () {
  const RentalChart = require('../../models/bmdashboard/buildingRentalChart');
  const BuildingProject = require('../../models/bmdashboard/buildingProject');
  const {
    buildingTool: BuildingTool,
    buildingEquipment: BuildingEquipment,
  } = require('../../models/bmdashboard/buildingInventoryItem');

  const RENTAL_ITEM_KINDS = [
    { kind: 'tool', model: BuildingTool },
    { kind: 'equipment', model: BuildingEquipment },
  ];

  const findRentalItems = async (filter) => {
    const results = await Promise.all(
      RENTAL_ITEM_KINDS.map(async ({ kind, model }) => {
        const docs = await model
          .find(filter)
          .select('itemType project purchaseStatus rentedOnDate rentalDueDate rentalReturnedDate')
          .populate({ path: 'itemType', select: 'name' })
          .lean()
          .exec();
        return (docs || []).map((doc) => ({ ...doc, kind }));
      }),
    );
    return results.flat();
  };

  // Rental item's type name, or the 400/404 error to send back.
  const resolveRentalItemName = async (item, projectId) => {
    if (!mongoose.Types.ObjectId.isValid(item)) {
      return { status: 400, error: 'Invalid item' };
    }
    const itemFilter = projectId ? { _id: item, project: projectId } : { _id: item };
    const [rentalItem] = await findRentalItems(itemFilter);
    const name = rentalItem?.itemType?.name;
    return name ? { name } : { status: 404, error: 'Rental item not found' };
  };

  const getAllRentalCosts = async (req, res) => {
    try {
      const rentals = await RentalChart.find({})
        .select('projectId date toolName rentalCost totalMaterialCost')
        .lean()
        .exec();

      const transformedRentals = rentals.map((rental) => ({
        projectId: rental.projectId,
        date: rental.date,
        toolName: rental.toolName,
        rentalCost: rental.rentalCost,
        totalMaterialCost: rental.totalMaterialCost,
      }));

      return res.status(200).json({
        success: true,
        count: transformedRentals.length,
        data: transformedRentals,
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: `Server error ${err.message}`,
      });
    }
  };

  const getRentalCostOverTime = async (req, res) => {
    try {
      const { projectId, startDate, endDate, item } = req.query;

      const match = {};

      if (projectId) {
        if (!mongoose.Types.ObjectId.isValid(projectId)) {
          return res.status(400).json({
            success: false,
            error: 'Invalid projectId',
          });
        }

        match.projectId = {
          $in: [projectId, new mongoose.Types.ObjectId(projectId)],
        };
      }

      const dateRange = buildDateRangeMatch(startDate, endDate);
      if (dateRange) {
        match.date = dateRange;
      }

      // Optional tool/equipment filter. Rental costs are stored by tool name, so the
      // item's type name is what gets matched.
      if (item) {
        const resolved = await resolveRentalItemName(item, projectId);
        if (resolved.error) {
          return res.status(resolved.status).json({ success: false, error: resolved.error });
        }
        match.toolName = resolved.name;
      }

      const data = await RentalChart.aggregate([
        { $match: match },
        {
          $group: {
            _id: {
              $dateToString: {
                format: '%Y-%m-%d',
                date: '$date',
              },
            },
            value: {
              $sum: '$rentalCost',
            },
          },
        },
        { $sort: { _id: 1 } },
        {
          $project: {
            _id: 0,
            date: '$_id',
            value: 1,
          },
        },
      ]);

      return res.status(200).json(data);
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: `Server error ${err.message}`,
      });
    }
  };

  // Tools and equipment the project rented during the range, for the chart's item filter.
  const getRentalItems = async (req, res) => {
    try {
      const { projectId, startDate, endDate } = req.query;

      if (!projectId || !mongoose.Types.ObjectId.isValid(projectId)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid projectId',
        });
      }

      const start = parseDate(startDate);
      const end = parseDate(endDate);

      if ((startDate && !start) || (endDate && !end)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid date range',
        });
      }

      const items = await findRentalItems({
        project: projectId,
        purchaseStatus: { $in: RENTAL_ITEM_STATUSES },
      });

      const data = items
        .filter((rental) => overlapsRange(rental, start, end && endOfDay(end)))
        .map((rental) => ({
          id: String(rental._id),
          name:
            rental.itemType?.name ||
            (rental.kind === 'tool' ? 'Unnamed tool' : 'Unnamed equipment'),
          kind: rental.kind,
          status: rental.purchaseStatus,
          rentedOnDate: rental.rentedOnDate || null,
          rentalDueDate: rental.rentalDueDate || null,
          rentalReturnedDate: rental.rentalReturnedDate || null,
        }))
        .sort(
          (a, b) =>
            a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) ||
            a.kind.localeCompare(b.kind) ||
            a.id.localeCompare(b.id),
        );

      return res.status(200).json(data);
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: `Server error ${err.message}`,
      });
    }
  };

  const getToolsCostBreakdown = async (req, res) => {
    try {
      const { projects, startDate, endDate } = req.query;

      const match = {};

      if (projects) {
        const projectIds = projects
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean);

        const hasInvalidProjectId = projectIds.some((id) => !mongoose.Types.ObjectId.isValid(id));

        if (hasInvalidProjectId) {
          return res.status(400).json({
            success: false,
            error: 'One or more project IDs are invalid',
          });
        }

        match.projectId = {
          $in: projectIds.flatMap((id) => [id, new mongoose.Types.ObjectId(id)]),
        };
      }

      if (startDate || endDate) {
        match.date = {};

        if (startDate) {
          match.date.$gte = new Date(startDate);
        }

        if (endDate) {
          const end = new Date(endDate);
          end.setUTCHours(23, 59, 59, 999);
          match.date.$lte = end;
        }
      }

      const costs = await RentalChart.aggregate([
        { $match: match },
        {
          $group: {
            _id: { $toString: '$projectId' },
            rentedToolsCost: {
              $sum: '$rentalCost',
            },
            totalToolsCost: {
              $sum: '$totalMaterialCost',
            },
          },
        },
      ]);

      const projectIds = costs
        .map((item) => item._id)
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));

      const projectDocuments = await BuildingProject.find({
        _id: { $in: projectIds },
      })
        .select('_id name')
        .lean();

      const projectNames = new Map(
        projectDocuments.map((project) => [project._id.toString(), project.name]),
      );

      const data = costs.map((item) => ({
        projectId: item._id,
        projectName: projectNames.get(item._id.toString()) || 'Unknown Project',
        ownedToolsCost: Math.max(0, item.totalToolsCost - item.rentedToolsCost),
        rentedToolsCost: item.rentedToolsCost,
      }));

      return res.status(200).json(data);
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: `Server error ${err.message}`,
      });
    }
  };

  return {
    getAllRentalCosts,
    getRentalCostOverTime,
    getRentalItems,
    getToolsCostBreakdown,
  };
};

module.exports = bmRentalChartController;
