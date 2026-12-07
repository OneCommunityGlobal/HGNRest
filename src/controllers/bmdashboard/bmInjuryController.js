const mongoose = require('mongoose');
const buildingProject = require('../../models/bmdashboard/buildingProject');

// Allowed values match the Injury Severity by Projects chart filters and the log form
const INJURY_TYPES = ['Cut', 'Bruise', 'Fracture', 'Burn', 'Electric Shock'];
const WORK_CATEGORIES = ['Welding', 'Electrical', 'Plumbing', 'Carpentry'];
const SEVERITIES = ['Minor', 'Major', 'Critical'];
// A date picked "today" in a time zone ahead of UTC can be up to a day ahead of the server
const FUTURE_DATE_TOLERANCE_MS = 86400000; // one day

// Returns an error message for an invalid injury record, or null when it is valid
const validateInjury = ({ projectId, date, injuryType, department, severity, count }) => {
  if (!mongoose.Types.ObjectId.isValid(projectId)) return 'Invalid projectId';

  const injuryDate = new Date(date);
  if (!date || Number.isNaN(injuryDate.getTime())) return 'A valid injury date is required';
  if (injuryDate.getTime() > Date.now() + FUTURE_DATE_TOLERANCE_MS) {
    return 'Injury date cannot be in the future';
  }

  if (!INJURY_TYPES.includes(injuryType)) {
    return `Injury type must be one of: ${INJURY_TYPES.join(', ')}`;
  }
  if (!WORK_CATEGORIES.includes(department)) {
    return `Work category must be one of: ${WORK_CATEGORIES.join(', ')}`;
  }
  if (!SEVERITIES.includes(severity)) {
    return `Severity must be one of: ${SEVERITIES.join(', ')}`;
  }

  if (count !== undefined && count !== null && count !== '') {
    const countNumber = Number(count);
    if (!Number.isInteger(countNumber) || countNumber < 1) {
      return 'Count must be a whole number of at least 1';
    }
  }
  return null;
};

const injuryController = function (injujrySeverity) {
  const postInjury = async (req, res) => {
    try {
      const { projectId, date, injuryType, department, severity, count } = req.body || {};

      const validationError = validateInjury({
        projectId,
        date,
        injuryType,
        department,
        severity,
        count,
      });
      if (validationError) {
        return res.status(400).send({ error: validationError });
      }

      // 1) fetch project to get its name
      const project = await buildingProject.findById(projectId).select('name');
      if (!project) {
        return res.status(404).send({ error: 'Project not found' });
      }

      // 2) inject projectName and create
      const newRecord = await injujrySeverity.create({
        projectId,
        projectName: project.name,
        date: new Date(date),
        injuryType,
        department,
        severity,
        count: count === undefined || count === null || count === '' ? 1 : Number(count),
      });

      return res.status(201).send(newRecord);
    } catch (err) {
      console.error(err);
      return res.status(500).send({ error: 'Failed to log the injury' });
    }
  };

  const getInjuries = async (req, res) => {
    try {
      const { projectIds, startDate, endDate, types, departments } = req.query;

      const query = {};

      if (projectIds) {
        const projectIdArray = projectIds.split(',').map((id) => mongoose.Types.ObjectId(id));
        query.projectId = { $in: projectIdArray };
      }

      if (startDate && endDate) {
        query.date = {
          $gte: new Date(startDate),
          $lte: new Date(endDate),
        };
      }

      if (types) {
        const typesArray = types.split(',');
        query.injuryType = { $in: typesArray };
      }

      if (departments) {
        const departmentsArray = departments.split(',');
        query.department = { $in: departmentsArray };
      }
      const result = await injujrySeverity.aggregate([
        { $match: query },
        {
          $group: {
            _id: {
              projectId: '$projectId',
              projectName: '$projectName',
              severity: '$severity',
              department: '$department',
            },
            totalInjuries: { $sum: '$count' },
          },
        },
        {
          $project: {
            _id: 0,
            projectId: '$_id.projectId',
            projectName: '$_id.projectName',
            severity: '$_id.severity',
            department: '$_id.department',
            totalInjuries: 1,
          },
        },
      ]);

      res.status(200).send(result);
    } catch (err) {
      res.status(500).send(err);
    }
  };

  return { postInjury, getInjuries };
};

module.exports = injuryController;
module.exports.validateInjury = validateInjury;
module.exports.INJURY_TYPES = INJURY_TYPES;
module.exports.WORK_CATEGORIES = WORK_CATEGORIES;
module.exports.SEVERITIES = SEVERITIES;
