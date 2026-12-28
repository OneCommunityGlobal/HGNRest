const { ObjectId } = require('mongoose').Types;
const { endOfDay } = require('date-fns');
const logger = require('../../startup/logger');
const { getUniqueProjectsWithNames } = require('../../utilities/bmProjectAggregation');

const VALID_TAGS = ['In-person', 'Virtual'];
const VALID_STATUSES = ['open', 'closed'];
const VALID_ISSUE_TYPES = ['Safety', 'Labor', 'Weather', 'Other', 'METs quality / functionality'];

const MIN_YEAR = 1000;
const MAX_YEAR = 9999;
const DEC_MONTH_INDEX = 11;
const DEC_LAST_DAY = 31;
const END_OF_DAY_HOUR = 23;
const END_OF_DAY_MINUTE = 59;
const END_OF_DAY_SECOND = 59;
const END_OF_DAY_MS = 999;
const MS_PER_DAY = 86400000;
const TOP_ISSUES_LIMIT = 5;

const buildOpenOrClosedAfter = (start) => [{ status: 'open' }, { closedDate: { $gte: start } }];

// End of the selected day. A plain 'YYYY-MM-DD' is treated as that calendar day in UTC,
// so the whole day is included regardless of the server's local time zone.
const ISO_DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const endOfSelectedDay = (value) => {
  if (typeof value === 'string' && ISO_DATE_ONLY_REGEX.test(value)) {
    return new Date(`${value}T23:59:59.999Z`);
  }
  return endOfDay(new Date(value));
};

const omitUndefined = (obj) =>
  Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined));

const buildInjuryIssuePayload = (body = {}) =>
  omitUndefined({
    projectId: body.projectId,
    name: body.name,
    openDate: body.openDate,
    category: body.category,
    assignedTo: body.assignedTo,
    totalCost: body.totalCost,
  });

const buildBuildingIssuePayload = (body = {}) => ({
  createdDate: body.createdDate,
  issueDate: body.issueDate,
  createdBy: body.createdBy,
  staffInvolved: body.staffInvolved,
  issueTitle: body.issueTitle,
  issueText: body.issueText,
  issueType: body.issueType,
  issueConsequences: body.issueConsequences,
  imageUrl: body.imageUrl,
  projectId: body.projectId,
  status: body.status ?? (body.issueResolved === true ? 'closed' : undefined),
  closedDate: body.status === 'closed' || body.issueResolved === true ? new Date() : undefined,
  tag: body.tag,
});

function parseDateRangeForOpenIssues(startDate, endDate) {
  if (startDate && endDate) {
    const start = new Date(startDate);
    const end = new Date(endDate);
    if (Number.isNaN(start.getTime())) {
      return { errorResponse: { status: 400, body: { error: 'Invalid date format.' } } };
    }
    if (Number.isNaN(end.getTime())) {
      return { errorResponse: { status: 400, body: { error: 'Invalid date format.' } } };
    }
    if (start > end) {
      return {
        errorResponse: { status: 400, body: { error: 'startDate must not be after endDate.' } },
      };
    }
    const now = new Date();
    if (start > now) {
      return {
        errorResponse: {
          status: 400,
          body: {
            error:
              'The selected date range is entirely in the future. No issue data exists for future dates.',
          },
        },
      };
    }
    const effectiveEnd = end > now ? endOfDay(now) : endOfDay(end);
    return {
      queryPart: {
        $and: [{ createdDate: { $lte: effectiveEnd } }, { $or: buildOpenOrClosedAfter(start) }],
      },
    };
  }
  if (startDate) {
    const start = new Date(startDate);
    if (Number.isNaN(start.getTime())) {
      return { errorResponse: { status: 400, body: { error: 'Invalid date format.' } } };
    }
    return { queryPart: { $or: buildOpenOrClosedAfter(start) } };
  }
  if (endDate) {
    const end = new Date(endDate);
    if (Number.isNaN(end.getTime())) {
      return { errorResponse: { status: 400, body: { error: 'Invalid date format.' } } };
    }
    return { queryPart: { createdDate: { $lte: endOfDay(end) } } };
  }
  return null;
}

function validateTagForQuery(tag) {
  const tagIdx = VALID_TAGS.indexOf(typeof tag === 'string' ? tag : '');
  if (tagIdx === -1) {
    return {
      errorResponse: {
        status: 400,
        body: { error: `Invalid tag. Allowed values: ${VALID_TAGS.join(', ')}.` },
      },
    };
  }
  return { tag: VALID_TAGS[tagIdx] };
}

function buildOpenIssuesQuery({ projectIds, startDate, endDate, tag }) {
  const query = {};

  if (projectIds) {
    const validProjectIds = projectIds
      .split(',')
      .map((id) => id.trim())
      .filter((id) => ObjectId.isValid(id))
      .map((id) => new ObjectId(id));
    if (validProjectIds.length > 0) {
      query.projectId = { $in: validProjectIds };
    }
  }

  if (startDate || endDate) {
    const dateResult = parseDateRangeForOpenIssues(startDate, endDate);
    if (dateResult?.errorResponse) {
      return dateResult;
    }
    if (dateResult && dateResult.queryPart) {
      Object.assign(query, dateResult.queryPart);
    }
  } else {
    query.status = 'open';
  }

  if (tag) {
    const tagResult = validateTagForQuery(tag);
    if (tagResult.errorResponse) {
      return tagResult;
    }
    query.tag = tagResult.tag;
  }

  return { query };
}

function validatePostBody(body) {
  if (body.tag !== undefined) {
    const tagIdx = VALID_TAGS.indexOf(typeof body.tag === 'string' ? body.tag : '');
    if (tagIdx === -1) {
      return { error: `Invalid tag. Allowed values: ${VALID_TAGS.join(', ')}.` };
    }
  }
  if (body.status !== undefined) {
    const statusIdx = VALID_STATUSES.indexOf(typeof body.status === 'string' ? body.status : '');
    if (statusIdx === -1) {
      return { error: `Invalid status. Allowed values: ${VALID_STATUSES.join(', ')}.` };
    }
  }
  if (body.issueDate !== undefined) {
    const d = new Date(body.issueDate);
    if (Number.isNaN(d.getTime())) {
      return { error: 'Invalid issueDate.' };
    }
  }
  if (body.projectId !== undefined) {
    if (!ObjectId.isValid(body.projectId)) {
      return { error: 'Invalid projectId.' };
    }
  }
  if (body.cost !== undefined) {
    const cost = Number(body.cost);
    if (Number.isNaN(cost)) {
      return { error: 'Invalid cost.' };
    }
  }
  return null;
}

function buildIssueFilterQuery(reqQuery, dateField, baseQuery) {
  const { projectIds, projects, endDate, dates } = reqQuery;
  const query = { ...baseQuery };
  const rawProjects = projectIds || projects;

  if (rawProjects) {
    const ids = rawProjects
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);
    if (ids.length > 0) query.projectId = { $in: ids };
  }

  const parsedEnd = dates ? dates.split(',').map((d) => d.trim())[1] : endDate;

  if (parsedEnd) {
    const end = endOfSelectedDay(parsedEnd);
    if (Number.isNaN(end.getTime())) {
      const err = new Error('Invalid date format.');
      err.statusCode = 400;
      throw err;
    }
    query[dateField] = { $lte: end };
  }

  return query;
}

const extractFirstNonEmptyString = (val) => {
  const raw = Array.isArray(val) ? val[0] : val;
  return typeof raw === 'string' ? raw.trim() : '';
};

const resolveIssueTitle = (issue) =>
  extractFirstNonEmptyString(issue.issueTitle) ||
  extractFirstNonEmptyString(issue.description) ||
  extractFirstNonEmptyString(issue.issueText) ||
  'Untitled';

/* eslint-disable-next-line max-lines-per-function */
const bmIssueController = function (BuildingIssue, injuryIssue) {
  /* -------------------- GET ALL ISSUES -------------------- */
  const bmGetIssue = async (req, res) => {
    try {
      const issues = await BuildingIssue.find().populate();
      res.status(200).json(issues);
    } catch (error) {
      res.status(500).json(error);
    }
  };

  /* -------------------- GET OPEN ISSUES -------------------- */
  const bmGetOpenIssue = async (req, res) => {
    try {
      const built = buildOpenIssuesQuery(req.query);
      if (built.errorResponse) {
        return res.status(built.errorResponse.status).json(built.errorResponse.body);
      }
      const results = await BuildingIssue.find(built.query);
      return res.json(results || []);
    } catch (error) {
      logger.logException(error, { context: 'bmGetOpenIssue' });
      return res.status(500).json({ error: 'Internal server error' });
    }
  };

  /* -------------------- GET UNIQUE PROJECT IDS -------------------- */
  const getUniqueProjectIds = async (req, res) => {
    try {
      const formattedResults = await getUniqueProjectsWithNames(BuildingIssue);

      return res.json(formattedResults);
    } catch (error) {
      logger.logException(error, { context: 'getUniqueProjectIds' });
      return res.status(500).json({ error: 'Internal server error' });
    }
  };

  /* -------------------- POST ISSUE -------------------- */
  const bmPostIssue = async (req, res) => {
    try {
      const validationError = validatePostBody(req.body);
      if (validationError) {
        return res.status(400).json(validationError);
      }
      const issuePayload = buildBuildingIssuePayload(req.body);
      const issue = await BuildingIssue.create(issuePayload);
      return res.status(201).json(issue);
    } catch (error) {
      return res.status(500).json(error);
    }
  };

  /* -------------------- UPDATE ISSUE -------------------- */
  const bmUpdateIssue = async (req, res) => {
    try {
      const { id } = req.params;
      const updateData = req.body;

      if (!updateData || typeof updateData !== 'object' || Array.isArray(updateData)) {
        return res.status(400).json({ message: 'Invalid update data.' });
      }

      const setFields = { ...updateData };
      if (setFields.status === 'closed') {
        setFields.closedDate = new Date();
      } else if (setFields.status === 'open') {
        setFields.closedDate = null;
      }

      const updated = await BuildingIssue.findByIdAndUpdate(id, { $set: setFields }, { new: true });

      if (!updated) {
        return res.status(404).json({ message: 'Issue not found.' });
      }

      return res.json(updated);
    } catch (error) {
      return res.status(500).json({ error: error.message });
    }
  };

  /* -------------------- DELETE ISSUE -------------------- */
  const bmDeleteIssue = async (req, res) => {
    try {
      const { id } = req.params;
      const deleted = await BuildingIssue.findByIdAndDelete(id);
      if (!deleted) {
        return res.status(404).json({ message: 'Issue not found.' });
      }
      return res.json({ message: 'Issue deleted successfully.' });
    } catch (error) {
      return res.status(500).json({ error: error.message });
    }
  };

  /* -------------------- ISSUE CHART -------------------- */
  const bmGetIssueChart = async (req, res) => {
    try {
      const { issueType, year } = req.query;

      const match = {};

      if (issueType !== undefined) {
        if (typeof issueType !== 'string' || !VALID_ISSUE_TYPES.includes(issueType)) {
          return res.status(400).json({
            error: `Invalid issueType. Allowed values: ${VALID_ISSUE_TYPES.join(', ')}.`,
          });
        }
        match.issueType = issueType;
      }

      if (year !== undefined) {
        const yearNum = Number(year);
        if (
          Number.isNaN(yearNum) ||
          !Number.isInteger(yearNum) ||
          yearNum < MIN_YEAR ||
          yearNum > MAX_YEAR
        ) {
          return res.status(400).json({ error: 'Invalid year. Must be a 4-digit integer.' });
        }
        const startOfYear = new Date(Date.UTC(yearNum, 0, 1));
        const endOfYear = new Date(
          Date.UTC(
            yearNum,
            DEC_MONTH_INDEX,
            DEC_LAST_DAY,
            END_OF_DAY_HOUR,
            END_OF_DAY_MINUTE,
            END_OF_DAY_SECOND,
            END_OF_DAY_MS,
          ),
        );
        match.issueDate = { $gte: startOfYear, $lte: endOfYear };
      }

      const pipeline = [
        { $match: match },
        {
          $group: {
            _id: '$issueType',
            years: {
              $push: {
                year: { $year: '$issueDate' },
                count: 1,
              },
            },
          },
        },
      ];

      const results = await BuildingIssue.aggregate(pipeline);

      const formatted = {};
      results.forEach((item) => {
        formatted[item._id] = {};
        item.years.forEach(({ year: y, count }) => {
          formatted[item._id][y] = (formatted[item._id][y] || 0) + count;
        });
      });

      return res.status(200).json(formatted);
    } catch (error) {
      return res.status(500).json({ message: 'Server error', error });
    }
  };

  /* -------------------- INJURY ISSUES -------------------- */
  const bmPostInjuryIssue = async (req, res) => {
    try {
      const issuePayload = buildInjuryIssuePayload(req.body);
      const issue = await injuryIssue.create(issuePayload);
      return res.status(201).json(issue);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  };

  const bmGetInjuryIssue = async (req, res) => {
    try {
      const [injuries, buildingIssues] = await Promise.all([
        injuryIssue.find().populate('assignedTo', 'firstName lastName _id').lean(),
        BuildingIssue.find().lean(),
      ]);
      const issues = [
        ...injuries,
        ...buildingIssues.map((issue) => ({
          ...issue,
          name: issue.issueTitle?.[0] || issue.issueText?.[0] || issue.issueType,
          openDate: issue.issueDate,
          category: issue.issueType,
        })),
      ].sort(
        (a, b) => new Date(b.createdDate || b.openDate) - new Date(a.createdDate || a.openDate),
      );
      return res.status(200).json(issues);
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  };

  const bmDeleteInjuryIssue = async (req, res) => {
    try {
      const { id } = req.params;
      const deleted =
        (await injuryIssue.findByIdAndDelete(id)) || (await BuildingIssue.findByIdAndDelete(id));
      if (!deleted) {
        return res.status(404).json({ message: 'Issue not found' });
      }
      return res.status(200).json({ message: 'Deleted successfully', deleted });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  };

  const bmRenameInjuryIssue = async (req, res) => {
    const MAX_ISSUE_TITLE_LENGTH = 50;
    try {
      const { id } = req.params;
      const { newName } = req.body;
      if (!newName) {
        return res.status(400).json({ message: 'newName is required' });
      }
      const updatedInjury = await injuryIssue.findByIdAndUpdate(
        id,
        { name: newName },
        { new: true, runValidators: true },
      );
      if (!updatedInjury && newName.length > MAX_ISSUE_TITLE_LENGTH) {
        return res
          .status(400)
          .json({ message: `Issue name must be ${MAX_ISSUE_TITLE_LENGTH} characters or fewer` });
      }
      const updated =
        updatedInjury ||
        (await BuildingIssue.findByIdAndUpdate(
          id,
          { issueTitle: [newName] },
          { new: true, runValidators: true },
        ));
      if (!updated) {
        return res.status(404).json({ message: 'Issue not found' });
      }
      return res.status(200).json({ message: 'Renamed successfully', updated });
    } catch (err) {
      if (err.name === 'ValidationError') {
        return res.status(400).json({ message: err.message });
      }
      return res.status(500).json({ error: err.message });
    }
  };

  const bmCopyInjuryIssue = async (req, res) => {
    try {
      const { id } = req.params;
      const original = await injuryIssue.findById(id).lean();
      if (!original) {
        const building = await BuildingIssue.findById(id).lean();
        if (!building) {
          return res.status(404).json({ message: 'Issue not found' });
        }
        const { _id, __v, ...fields } = building;
        const title = building.issueTitle?.[0] || building.issueType;
        const copy = await BuildingIssue.create({
          ...fields,
          issueTitle: [`${title.slice(0, 43)} (Copy)`],
          createdDate: new Date(),
        });
        return res.status(201).json({ message: 'Copied successfully', copy });
      }

      const copyData = {
        projectId: original.projectId,
        name: `${original.name} (Copy)`,
        openDate: Date.now(),
        category: original.category,
        assignedTo: original.assignedTo,
        totalCost: original.totalCost,
      };

      const copy = await injuryIssue.create(copyData);
      return res.status(201).json({ message: 'Copied successfully', copy });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  };

  /* -------------------- LONGEST OPEN ISSUES -------------------- */
  const getLongestOpenIssues = async (req, res) => {
    try {
      const query = buildIssueFilterQuery(req.query, 'issueDate', { status: 'open' });
      const today = new Date();
      const issues = await BuildingIssue.find(query)
        .select('issueTitle issueText description issueDate projectId')
        .lean();

      const result = issues
        .map((issue) => ({
          issueId: issue._id,
          projectId: issue.projectId,
          title: resolveIssueTitle(issue),
          daysOpen: Math.floor((today - new Date(issue.issueDate)) / MS_PER_DAY),
        }))
        .sort((a, b) => b.daysOpen - a.daysOpen)
        .slice(0, TOP_ISSUES_LIMIT);

      return res.json({ data: result });
    } catch (error) {
      if (error.statusCode === 400) {
        return res.status(400).json({ error: error.message });
      }
      logger.logException(error, { context: 'getLongestOpenIssues' });
      return res.status(500).json({ message: 'Error fetching longest open issues' });
    }
  };

  /* -------------------- MOST EXPENSIVE ISSUES -------------------- */
  const getMostExpensiveIssues = async (req, res) => {
    try {
      const query = buildIssueFilterQuery(req.query, 'openDate', {});
      const today = new Date();
      const issues = await injuryIssue
        .find(query)
        .select('name openDate totalCost projectId')
        .lean();

      const result = issues
        .filter((issue) => issue.totalCost !== null && issue.totalCost !== undefined)
        .map((issue) => ({
          issueId: issue._id,
          projectId: issue.projectId,
          title: issue.name,
          issueName: issue.name,
          name: issue.name,
          openDate: issue.openDate,
          totalCost: issue.totalCost,
          cost: issue.totalCost,
          daysOpen: Math.floor((today - new Date(issue.openDate)) / MS_PER_DAY),
        }))
        .sort((a, b) => b.totalCost - a.totalCost)
        .slice(0, TOP_ISSUES_LIMIT);

      return res.json({ data: result });
    } catch (error) {
      if (error.statusCode === 400) {
        return res.status(400).json({ error: error.message });
      }
      logger.logException(error, { context: 'getMostExpensiveIssues' });
      return res.status(500).json({ message: 'Error fetching most expensive issues' });
    }
  };

  return {
    bmGetIssue,
    bmGetOpenIssue,
    bmPostIssue,
    bmUpdateIssue,
    bmDeleteIssue,
    bmGetIssueChart,
    getLongestOpenIssues,
    getMostExpensiveIssues,
    getUniqueProjectIds,
    bmPostInjuryIssue,
    bmGetInjuryIssue,
    bmDeleteInjuryIssue,
    bmRenameInjuryIssue,
    bmCopyInjuryIssue,
  };
};

module.exports = bmIssueController;
module.exports.buildIssueFilterQuery = buildIssueFilterQuery;
