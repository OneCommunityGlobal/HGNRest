// Version 1.0.0
const mongoose = require('mongoose');

const bmToolsReturnedLateController = function () {
  const ToolReturn = require('../../models/bmdashboard/toolReturn');
  const Project = require('../../models/project');
  const BuildingProject = require('../../models/bmdashboard/buildingProject');


  const getSingleQueryValue = (value) => {
    if (value === undefined || value === null || value === '') return null;
    return typeof value === 'string' ? value.trim() : null;
  };

  const parseDate = (value) => {
    const dateValue = getSingleQueryValue(value);
    if (!dateValue) return null;

    const parsedDate = new Date(dateValue);
    return Number.isNaN(parsedDate.getTime()) ? null : parsedDate;
  };

  const parseTools = (value) => {
    const toolsValue = getSingleQueryValue(value);
    if (!toolsValue) return [];

    return toolsValue
      .split(',')
      .map((toolName) => toolName.trim())
      .filter(Boolean);
  };

  // Tool returns store BM Dashboard project ids (buildingProjects, field "name").
  // Older records may point to main HGN projects (field "projectName").
  const findProjectNames = async (projectIds) => {
    const ids = projectIds.map((id) => id.toString());
    const nameById = {};
    const buildingProjects = await BuildingProject.find({ _id: { $in: ids } }, '_id name').lean();
    buildingProjects.forEach((project) => {
      nameById[project._id.toString()] = project.name;
    });
    const missingIds = ids.filter((id) => !nameById[id]);
    if (missingIds.length > 0) {
      const hgnProjects = await Project.find(
        { _id: { $in: missingIds } },
        '_id projectName',
      ).lean();
      hgnProjects.forEach((project) => {
        nameById[project._id.toString()] = project.projectName;
      });
    }
    return nameById;
  };

  const getProjectNameMap = async () => {
    // Use the complete, stable ID order so filters never rename orphaned projects.
    const projectIds = (await ToolReturn.distinct('projectId'))
      .map((projectId) => projectId.toString())
      .sort();
    // BM Dashboard project names first, then main HGN project names for older records
    const projectNameById = await findProjectNames(projectIds);

    projectIds.forEach((currentProjectId, index) => {
      if (!projectNameById[currentProjectId]) {
        projectNameById[currentProjectId] = `Project ${index + 1}`;
      }
    });

    return projectNameById;
  };

  const buildToolStats = (toolData, projectNameById) => {
    const toolStats = {};

    toolData.forEach((record) => {
      const projectIdValue = record.projectId?.toString() || '';
      const statKey = projectIdValue
        ? `${record.toolName}::${projectIdValue}`
        : `${record.toolName}::ALL`;

      if (!toolStats[statKey]) {
        toolStats[statKey] = {
          toolName: record.toolName,
          projectId: projectIdValue,
          projectName: projectNameById[projectIdValue] || '',
          totalReturns: 0,
          lateReturns: 0,
        };
      }

      toolStats[statKey].totalReturns += record.totalReturns;
      toolStats[statKey].lateReturns += record.returnedLate;
    });

    return Object.values(toolStats)
      .map((stats) => ({
        toolName: stats.toolName,
        projectId: stats.projectId,
        projectName: stats.projectName,
        totalReturns: stats.totalReturns,
        lateReturns: stats.lateReturns,
        percentLate:
          stats.totalReturns > 0 ? Math.round((stats.lateReturns / stats.totalReturns) * 100) : 0,
      }))
      .sort((a, b) => b.percentLate - a.percentLate);
  };

  const getToolsReturnedLate = async (req, res) => {
    try {
      const { projectId, startDate, endDate, tools } = req.query;
      const normalizedProjectId = getSingleQueryValue(projectId);
      const start = parseDate(startDate);
      const end = parseDate(endDate);
      const toolList = parseTools(tools);

      if (projectId && !normalizedProjectId) {
        return res.status(400).json({
          success: false,
          error: 'Invalid projectId format.',
        });
      }

      if (normalizedProjectId && normalizedProjectId !== 'All') {
        if (!mongoose.Types.ObjectId.isValid(normalizedProjectId)) {
          return res.status(400).json({
            success: false,
            error: 'Invalid projectId value.',
          });
        }
      }

      if (startDate && !start) {
        return res.status(400).json({
          success: false,
          error: 'Invalid startDate value.',
        });
      }

      if (endDate && !end) {
        return res.status(400).json({
          success: false,
          error: 'Invalid endDate value.',
        });
      }

      if (tools && !getSingleQueryValue(tools)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid tools value.',
        });
      }

      const matchFilter = {};
      if (normalizedProjectId && normalizedProjectId !== 'All') {
        matchFilter.projectId = new mongoose.Types.ObjectId(normalizedProjectId);
      }
      if (start || end) {
        matchFilter.date = {};
        if (start) matchFilter.date.$gte = start;
        if (end) matchFilter.date.$lte = end;
      }
      if (toolList.length > 0) {
        matchFilter.toolName = { $in: toolList };
      }
      const toolData = await ToolReturn.find(matchFilter).lean();
      if (toolData.length === 0) {
        return res.status(200).json({
          success: true,
          count: 0,
          data: [],
          message: 'No tool return data found for the specified criteria.',
        });
      }

      const projectNameById = await getProjectNameMap();
      const results = buildToolStats(toolData, projectNameById);
      res.status(200).json({
        success: true,
        count: results.length,
        data: results,
        message:
          results.length > 0
            ? `Found ${results.length} tools with rental data`
            : 'No tools found with the specified criteria',
      });
    } catch (err) {
      res.status(500).json({ success: false, error: `Server error ${err.message}` });
    }
  };

  const getAvailableProjects = async (req, res) => {
    try {
      const projectNameById = await getProjectNameMap();
      res.status(200).json({
        success: true,
        data: Object.entries(projectNameById)
          .map(([projectId, projectName]) => ({ projectId, projectName }))
          .sort((a, b) => a.projectName.localeCompare(b.projectName)),
      });
    } catch (err) {
      res.status(500).json({ success: false, error: `Server error ${err.message}` });
    }
  };

  return {
    getToolsReturnedLate,
    getAvailableProjects,
  };
};

module.exports = bmToolsReturnedLateController;
