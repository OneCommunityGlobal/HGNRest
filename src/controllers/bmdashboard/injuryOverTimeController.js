const mongoose = require('mongoose');
const InjuryOverTime = require('../../models/bmdashboard/buildingInjuryOverTime');
const formInjuryPipeline = require('../../utilities/formInjuryPipeline');
const buildingProject = require('../../models/bmdashboard/buildingProject');

const parseCommaSeparatedValues = (value, mapper = (item) => item) =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
    .map(mapper);

exports.getInjuryOverTime = async (req, res) => {
  try {
    const { projectIds, startDate, endDate, types, departments, severities } = req.query;

    const query = {};

    if (projectIds) {
      const projectIdArray = parseCommaSeparatedValues(projectIds);

      if (!projectIdArray.every((id) => mongoose.Types.ObjectId.isValid(id))) {
        return res.status(400).json({ error: 'One or more projectIds are invalid' });
      }

      query.projectId = {
        $in: projectIdArray.map((id) => mongoose.Types.ObjectId(id)),
      };
    }

    if (startDate || endDate) {
      query.date = {};

      if (startDate) {
        const start = new Date(startDate);

        if (Number.isNaN(start.getTime())) {
          return res.status(400).json({ error: 'Invalid startDate' });
        }

        query.date.$gte = start;
      }

      if (endDate) {
        const end = new Date(endDate);

        if (Number.isNaN(end.getTime())) {
          return res.status(400).json({ error: 'Invalid endDate' });
        }

        if (/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
          end.setUTCDate(end.getUTCDate() + 1);
          query.date.$lt = end;
        } else {
          query.date.$lte = end;
        }
      }
    }

    if (types) {
      query.injuryType = { $in: parseCommaSeparatedValues(types) };
    }

    if (departments) {
      query.department = { $in: parseCommaSeparatedValues(departments) };
    }

    if (severities) {
      query.severity = { $in: parseCommaSeparatedValues(severities) };
    }

    const injuries = await InjuryOverTime.aggregate([
      { $match: query },
      formInjuryPipeline(query),
      {
        $group: {
          _id: {
            projectId: '$projectId',
            severity: '$severity',
            injuryType: '$injuryType',
            department: '$department',
            month: {
              $dateToString: {
                format: '%Y-%m-01',
                date: '$date',
              },
            },
          },
          count: { $sum: '$count' },
        },
      },
      {
        $project: {
          _id: 0,
          projectId: '$_id.projectId',
          severity: '$_id.severity',
          injuryType: '$_id.injuryType',
          department: '$_id.department',
          date: { $toDate: '$_id.month' },
          count: 1,
        },
      },
      {
        $sort: {
          date: 1,
          projectId: 1,
          severity: 1,
          injuryType: 1,
          department: 1,
        },
      },
    ]);

    const projectIdsWithInjuries = [...new Set(injuries.map((row) => String(row.projectId)))];

    const projects = await buildingProject
      .find({ _id: { $in: projectIdsWithInjuries } })
      .select('name')
      .lean();

    const projectNames = new Map(projects.map((project) => [String(project._id), project.name]));

    res.status(200).json(
      injuries.map((row) => ({
        ...row,
        projectName: projectNames.get(String(row.projectId)) || null,
      })),
    );
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
};
