/* eslint-disable quotes */
/* eslint-disable arrow-parens */
const mongoose = require('mongoose');
const moment = require('moment-timezone');
const timeentry = require('../models/timeentry');
const task = require('../models/task');
const wbs = require('../models/wbs');
const userProfile = require('../models/userProfile');
const { hasPermission } = require('../utilities/permissions');
const helper = require('../utilities/permissions');
const escapeRegex = require('../utilities/escapeRegex');
const logger = require('../startup/logger');
const cache = require('../utilities/nodeCache')();
const followUp = require('../models/followUp');
const taskEditSuggestion = require('../models/taskEditSuggestion');
const inventoryItem = require('../models/inventoryItem');
const title = require('../models/title');

// Shit code included.

const projectController = function (Project) {
  const getAllProjects = async function (req, res) {
    try {
      const projects = await Project.find(
        { isArchived: { $ne: true } },
        'projectName isActive category modifiedDatetime membersModifiedDatetime inventoryModifiedDatetime',
      ).sort({ modifiedDatetime: -1 });
      res.status(200).send(projects);
    } catch (error) {
      logger.logException(error);
      res.status(404).send('Error fetching projects. Please try again.');
    }
  };

  const getProjectsCommittedHours = async function (req, res) {
    try {
      if (!(await hasPermission(req.body.requestor, 'getReports'))) {
        return res.status(403).send('You are not authorized to view volunteer hours reports.');
      }

      const dates = ['GET', 'HEAD'].includes(req.method) ? req.query : req.body;
      const { fromDate, toDate } = dates || {};
      const timezone = 'America/Los_Angeles';

      const start = moment.tz(fromDate, 'YYYY-MM-DD', true, timezone);
      const end = moment.tz(toDate, 'YYYY-MM-DD', true, timezone);

      if (
        !start.isValid() ||
        !end.isValid() ||
        !start.isSame(start.clone().startOf('day')) ||
        !end.isSame(end.clone().startOf('day')) ||
        end.isBefore(start, 'day')
      ) {
        return res.status(400).send({
          error:
            'Valid fromDate and toDate are required. Dates must use YYYY-MM-DD, and toDate cannot precede fromDate.',
        });
      }

      const startDate = start.format('YYYY-MM-DD');
      const endDate = end.format('YYYY-MM-DD');

      logger.logInfo(`Fetching project logged hours between ${startDate} and ${endDate}`);

      const result = await Project.aggregate([
        {
          $match: {
            isArchived: { $ne: true },
          },
        },
        {
          $lookup: {
            from: 'timeEntries',
            let: { projectId: '$_id' },
            pipeline: [
              {
                $match: {
                  entryType: { $in: ['default', 'person', null] },
                  dateOfWork: {
                    $gte: startDate,
                    $lte: endDate,
                  },
                  $expr: {
                    $eq: ['$projectId', '$$projectId'],
                  },
                },
              },
              {
                $group: {
                  _id: null,
                  totalSeconds: {
                    $sum: { $ifNull: ['$totalSeconds', 0] },
                  },
                },
              },
            ],
            as: 'hoursSummary',
          },
        },
        {
          $project: {
            _id: 0,
            projectId: '$_id',
            projectName: 1,
            totalSeconds: {
              $ifNull: [{ $arrayElemAt: ['$hoursSummary.totalSeconds', 0] }, 0],
            },
          },
        },
      ]);
      const TOTAL_HOURS = 10;
      const response = result.map((project) => ({
        projectId: project.projectId,
        projectName: project.projectName,
        loggedHours: Math.round((project.totalSeconds / 3600) * TOTAL_HOURS) / TOTAL_HOURS,
      }));

      return res.status(200).send(response);
    } catch (error) {
      logger.logException(error);
      return res.status(500).send('Error fetching project logged hours.');
    }
  };

  const getArchivedProjects = async function (req, res) {
    try {
      const archivedProjects = await Project.find(
        { isArchived: true },
        'projectName isActive category modifiedDatetime membersModifiedDatetime isArchived',
      ).sort({ modifiedDatetime: -1 });
      res.status(200).send(archivedProjects);
    } catch (error) {
      logger.logException(error);
      res.status(404).send('Error fetching archived projects. Please try again.');
    }
  };

  const deleteProject = async function (req, res) {
    if (!(await helper.hasPermission(req.body.requestor, 'deleteArchivedProject'))) {
      res.status(403).send({ error: 'You are not authorized to delete projects.' });
      return;
    }
    const { projectId } = req.params;
    const refuse = (error) => res.status(400).send({ error });
    try {
      const record = mongoose.Types.ObjectId.isValid(projectId)
        ? await Project.findById(projectId)
        : null;
      if (!record) return refuse('No valid records found');
      if (!record.isArchived) return refuse('Only archived projects can be deleted.');

      // No isActive filter, so inactive WBSs, tasks and time entries count too
      const wbsIds = (await wbs.find({ projectId: record._id }, '_id')).map((w) => w._id);
      const tasks = await task.find({ wbsId: { $in: wbsIds } }, '_id hoursLogged');
      const taskIds = tasks.map((t) => t._id);
      const timeFilter = {
        $or: [
          { projectId: record._id },
          { projectId: { $in: taskIds } }, // old entries store the task id here
          { wbsId: { $in: wbsIds } },
          { taskId: { $in: taskIds } },
        ],
      };
      if (await timeentry.exists(timeFilter)) {
        return refuse('This project has associated time entries and cannot be deleted.');
      }
      // Ignore float leftovers that round to 0.00 h
      if (tasks.some((t) => Math.round(t.hoursLogged * 100) > 0)) {
        return refuse('This project has tasks with logged hours and cannot be deleted.');
      }
      if (await inventoryItem.exists({ project: record._id })) {
        return refuse('This project has inventory items and cannot be deleted.');
      }
      // Titles store the project id as a string
      const titles = await title.find({ 'projectAssigned._id': String(record._id) }, 'titleName');
      if (titles.length > 0) {
        const names = titles.map((t) => t.titleName).join(', ');
        return refuse(
          `This project is used by these Quick Setup titles and cannot be deleted: ${names}.`,
        );
      }

      // Children first, so a failed run can simply be repeated
      const deleteByIds = async (Model, field, ids) =>
        ids.length ? (await Model.deleteMany({ [field]: { $in: ids } })).deletedCount : 0;
      const followUpCount = await deleteByIds(followUp, 'taskId', taskIds);
      const suggestionCount = await deleteByIds(taskEditSuggestion, 'taskId', taskIds);
      const taskCount = await deleteByIds(task, '_id', taskIds);
      const wbsCount = await deleteByIds(wbs, '_id', wbsIds);
      const { nModified: profileCount } = await userProfile.updateMany(
        { $or: [{ projects: record._id }, { projectHistory: record._id }] },
        { $pull: { projects: record._id, projectHistory: record._id } },
      );
      const removed = `WBS ${wbsCount}, tasks ${taskCount}, follow-ups ${followUpCount}, edit suggestions ${suggestionCount}, profiles updated ${profileCount}`;

      // Refuse if time or a WBS was added meanwhile
      if ((await timeentry.exists(timeFilter)) || (await wbs.exists({ projectId: record._id }))) {
        logger.logInfo(
          `Stopped deleting archived project "${record.projectName}" (${record._id}) by ${req.body.requestor.requestorId}: time or a WBS was added meanwhile, project kept. Already removed: ${removed}`,
        );
        return refuse(
          'Time or a WBS was added to this project during the delete, so the project was kept, but its earlier WBSs and tasks were removed.',
        );
      }
      await Project.deleteOne({ _id: record._id });
      logger.logInfo(
        `Deleted archived project "${record.projectName}" (${record._id}) by ${req.body.requestor.requestorId}: ${removed}`,
      );
      res.status(200).send({ message: 'Project successfully deleted and user profiles updated.' });
    } catch (error) {
      logger.logException(error, 'projectController.deleteProject', { projectId });
      res.status(500).send({ error: 'Error deleting project. Please try again.' });
    }
  };

  const postProject = async function (req, res) {
    if (!(await helper.hasPermission(req.body.requestor, 'postProject'))) {
      return res.status(401).send('You are not authorized to create new projects.');
    }

    if (!req.body.projectName) {
      return res.status(400).send('Project Name is mandatory fields.');
    }

    try {
      const projectWithRepeatedName = await Project.find({
        projectName: {
          $regex: escapeRegex(req.body.projectName),
          $options: 'i',
        },
      });
      if (projectWithRepeatedName.length > 0) {
        return res
          .status(400)
          .send(
            `Project Name must be unique. Another project with name ${req.body.projectName} already exists. Please note that project names are case insensitive.`,
          );
      }

      const _project = new Project();
      const now = new Date();
      _project.projectName = req.body.projectName;
      _project.category = req.body.projectCategory;
      _project.isActive = true;
      _project.createdDatetime = now;
      _project.modifiedDatetime = now;

      const savedProject = await _project.save();
      return res.status(200).send(savedProject);
    } catch (error) {
      res.status(400).send('Error creating project. Please try again.');
    }
  };

  const putProject = async function (req, res) {
    // console.log("PUT body:", req.body);
    if (!(await helper.hasPermission(req.body.requestor, 'editProject'))) {
      if (!(await helper.hasPermission(req.body.requestor, 'putProject'))) {
        res.status(403).send('You are not authorized to make changes in the projects.');
        return;
      }
    }
    const {
      projectName,
      category,
      isActive,
      _id: projectId,
      isArchived,
      inventoryModifiedDatetime,
    } = req.body;
    const sameNameProejct = await Project.find({
      projectName,
      _id: { $ne: projectId },
    });
    if (sameNameProejct.length > 0) {
      res.status(400).send('This project name is already taken');
      return;
    }
    const session = await mongoose.startSession();
    session.startTransaction();
    try {
      const targetProject = await Project.findById(projectId);
      if (!targetProject) {
        res.status(400).send('No valid records found');
        await session.abortTransaction();
        return;
      }

      // STORE ORIGINAL CATEGORY BEFORE UPDATE
      const originalCategory = targetProject.category;
      logger.logInfo(
        `[Category Cascade] Project ${projectId} update started. Original category: ${originalCategory}, New category: ${category}`,
      );

      targetProject.projectName = projectName ?? targetProject.projectName;
      targetProject.category = category ?? targetProject.category;
      targetProject.isActive = isActive !== undefined ? isActive : targetProject.isActive;
      targetProject.modifiedDatetime = Date.now();
      targetProject.isArchived = isArchived !== undefined ? isArchived : targetProject.isArchived;
      targetProject.inventoryModifiedDatetime =
        inventoryModifiedDatetime ?? targetProject.inventoryModifiedDatetime;

      // IF CATEGORY CHANGED, CASCADE TO NON-OVERRIDDEN TASKS
      if (category && originalCategory !== category) {
        logger.logInfo(
          `[Category Cascade] Category changed from "${originalCategory}" to "${category}". Starting cascade...`,
        );

        // Get all WBS for this project
        const projectWBSIds = await wbs.find({ projectId }, '_id', { session });
        const wbsIds = projectWBSIds.map((w) => w._id);

        logger.logInfo(`[Category Cascade] Found ${wbsIds.length} WBS for project ${projectId}`);
        logger.logInfo(`[Category Cascade] WBS IDs: ${JSON.stringify(wbsIds)}`);

        if (wbsIds.length > 0) {
          // First, let's see ALL tasks for these WBS
          const allTasks = await task.find(
            { wbsId: { $in: wbsIds } },
            {
              taskName: 1,
              category: 1,
              categoryOverride: 1,
              categoryLocked: 1,
              wbsId: 1,
            },
            { session },
          );

          logger.logInfo(`[Category Cascade] Total tasks found in WBS: ${allTasks.length}`);
          allTasks.forEach((t) => {
            logger.logInfo(
              `[Category Cascade]   Task: "${t.taskName}", Category: "${t.category}", Override: ${t.categoryOverride}, Locked: ${t.categoryLocked}, WBS: ${t.wbsId}`,
            );
          });

          // Count tasks by lock status (this is what determines cascade behavior)
          const lockedTrue = allTasks.filter((t) => t.categoryLocked === true).length;
          const lockedFalse = allTasks.filter((t) => t.categoryLocked === false).length;
          const lockedUndefined = allTasks.filter((t) => t.categoryLocked === undefined).length;

          logger.logInfo(
            `[Category Cascade] Lock stats - Locked: ${lockedTrue}, Unlocked: ${lockedFalse}, Undefined: ${lockedUndefined}`,
          );

          // Update all tasks that are NOT locked (categoryLocked = false or undefined)
          // Also update categoryOverride to false since they now match project category
          const updateResult = await task.updateMany(
            {
              wbsId: { $in: wbsIds },
              $or: [
                { categoryLocked: { $exists: false } }, // Old tasks without the field
                { categoryLocked: false }, // Tasks explicitly unlocked
              ],
            },
            {
              category,
              categoryOverride: false, // These tasks now match project category
              modifiedDatetime: Date.now(),
            },
            { session },
          );

          logger.logInfo(`[Category Cascade] updateMany result: ${JSON.stringify(updateResult)}`);
          logger.logInfo(
            `[Category Cascade] Updated ${updateResult.modifiedCount} tasks with new category "${category}"`,
          );
          logger.logInfo(
            `[Category Cascade] Matched ${updateResult.matchedCount} tasks (unlocked), Modified ${updateResult.modifiedCount} tasks`,
          );

          // Verify the update by checking tasks again
          const updatedTasks = await task.find(
            {
              wbsId: { $in: wbsIds },
              $or: [{ categoryLocked: { $exists: false } }, { categoryLocked: false }],
            },
            {
              taskName: 1,
              category: 1,
              categoryOverride: 1,
              categoryLocked: 1,
            },
            { session },
          );

          logger.logInfo(
            `[Category Cascade] After update verification - ${updatedTasks.length} unlocked tasks:`,
          );
          updatedTasks.forEach((t) => {
            logger.logInfo(
              `[Category Cascade]   Task: "${t.taskName}", Category NOW: "${t.category}", Override: ${t.categoryOverride}, Locked: ${t.categoryLocked}`,
            );
          });
        } else {
          logger.logInfo(`[Category Cascade] No WBS found, skipping task updates`);
        }
      } else {
        logger.logInfo(
          `[Category Cascade] Category unchanged or empty, skipping cascade. Category: "${category}", Original: "${originalCategory}"`,
        );
      }

      // if (isArchived) {
      //   logger.logInfo(`[Category Cascade] Project ${projectId} is being archived`);
      //   targetProject.isArchived = isArchived;
      //   // deactivate wbs within target project
      //   await wbs.updateMany({ projectId }, { isActive: false }, { session });
      //   // deactivate tasks within affected wbs
      //   const deactivatedwbsIds = await wbs.find({ projectId }, '_id');
      //   await task.updateMany(
      //     { wbsId: { $in: deactivatedwbsIds } },
      //     { isActive: false },
      //     { session },
      //   );
      //   // remove project from userprofiles.projects array
      //   await userProfile.updateMany(
      //     { projects: projectId },
      //     { $pull: { projects: projectId } },
      //     { session },
      //   );
      //   // deactivate timeentry for affected tasks
      //   await timeentry.updateMany({ projectId }, { isActive: false }, { session });
      // } else {
      //   // reactivate wbs within target project
      //   await wbs.updateMany({ projectId }, { isActive: true }, { session });
      //   // reactivate tasks within affected wbs
      //   const activatedwbsIds = await wbs.find({ projectId }, '_id');
      //   await task.updateMany({ wbsId: { $in: activatedwbsIds } }, { isActive: true }, { session });

      //   // readd project from userprofiles.projects array
      //   await userProfile.updateMany(
      //     { projects: { $ne: projectId } },
      //     { $addToSet: { projects: projectId } },
      //     { session },
      //   );
      //   // activate timeentry for affected tasks
      //   await timeentry.updateMany({ projectId }, { isActive: true }, { session });
      // }
      // 🔹 Run archive/unarchive logic only when the archive status actually changes
      if (typeof isArchived !== 'undefined' && targetProject.isArchived !== isArchived) {
        logger.logInfo(
          `[Category Cascade] Project ${projectId} is being ${isArchived ? 'archived' : 'unarchived'}`,
        );
        targetProject.isArchived = isArchived;

        if (isArchived) {
          // deactivate wbs within target project
          await wbs.updateMany({ projectId }, { isActive: false }, { session });

          // deactivate tasks within affected wbs
          const deactivatedWbsIds = await wbs.find({ projectId }, '_id');
          await task.updateMany(
            { wbsId: { $in: deactivatedWbsIds } },
            { isActive: false },
            { session },
          );

          // remove project from userprofiles.projects array
          await userProfile.updateMany(
            { projects: projectId },
            { $pull: { projects: projectId } },
            { session },
          );

          // deactivate timeentry for affected tasks
          await timeentry.updateMany({ projectId }, { isActive: false }, { session });

          logger.logInfo(`[Category Cascade] Project ${projectId} archived successfully.`);
        } else {
          // reactivate wbs within target project
          await wbs.updateMany({ projectId }, { isActive: true }, { session });

          // reactivate tasks within affected wbs
          const activatedWbsIds = await wbs.find({ projectId }, '_id');
          await task.updateMany(
            { wbsId: { $in: activatedWbsIds } },
            { isActive: true },
            { session },
          );

          // readd project to userprofiles.projects array
          await userProfile.updateMany(
            { projects: { $ne: projectId } },
            { $addToSet: { projects: projectId } },
            { session },
          );

          // activate timeentry for affected tasks
          await timeentry.updateMany({ projectId }, { isActive: true }, { session });

          logger.logInfo(`[Category Cascade] Project ${projectId} unarchived successfully.`);
        }
      } else {
        logger.logInfo(
          `[Category Cascade] Archive status unchanged for project ${projectId}, skipping archive/unarchive cascade.`,
        );
      }
      await targetProject.save({ session });
      await session.commitTransaction();
      logger.logInfo(`[Category Cascade] Project ${projectId} update completed successfully`);
      res.status(200).send(targetProject);
    } catch (error) {
      await session.abortTransaction();
      logger.logException(error);
      res.status(400).send('Error updating project. Please try again.');
    } finally {
      session.endSession();
    }
  };

  const getProjectById = function (req, res) {
    const { projectId } = req.params;
    Project.findById(projectId, '-__v  -createdDatetime -modifiedDatetime')
      .then((results) => res.status(200).send(results))
      .catch((err) => {
        logger.logException(err);
        res.status(404).send('Error fetching project. Please try again.');
      });
  };

  const getUserProjects = async function (req, res) {
    try {
      const { userId } = req.params;
      const user = await userProfile.findById(userId, 'projects');
      if (!user) {
        res.status(400).send('Invalid user');
        return;
      }
      const { projects } = user;

      const projectList =
        (await Project.find(
          { _id: { $in: projects }, isActive: { $ne: false } },
          '_id projectName category',
        )) || [];
      const result = projectList
        .map((p) => {
          p = p.toObject();
          p.projectId = p._id;
          delete p._id;
          return p;
        })
        .sort((p1, p2) => {
          if (p1.projectName.toLowerCase() < p2.projectName.toLowerCase()) return -1;
          if (p1.projectName.toLowerCase() > p2.projectName.toLowerCase()) return 1;
          return 0;
        });
      res.status(200).send(result);
    } catch (error) {
      logger.logException(error);
      res.status(400).send('Error fetching projects. Please try again.');
    }
  };

  const assignProjectToUsers = async function (req, res) {
    // verify requestor is administrator, projectId is passed in request params and is valid mongoose objectid, and request body contains  an array of users
    if (!(await helper.hasPermission(req.body.requestor, 'assignProjectToUsers'))) {
      res.status(403).send('You are not authorized to perform this operation');
      return;
    }
    if (
      !req.params.projectId ||
      !mongoose.Types.ObjectId.isValid(req.params.projectId) ||
      !req.body.users ||
      req.body.users.length === 0
    ) {
      res.status(400).send('Invalid request');
      return;
    }
    // verify project exists
    Project.findById(req.params.projectId)
      .then((project) => {
        if (!project || project.length === 0) {
          res.status(400).send('Invalid project');
          return;
        }
        const { users } = req.body;
        const assignlist = [];
        const unassignlist = [];

        users.forEach((element) => {
          const { userId, operation } = element;
          if (cache.hasCache(`user-${userId}`)) {
            cache.removeCache(`user-${userId}`);
          }
          if (operation === 'Assign') {
            assignlist.push(userId);
          } else {
            unassignlist.push(userId);
          }
        });

        const assignPromise = userProfile
          .updateMany(
            { _id: { $in: assignlist } },
            { $addToSet: { projects: project._id, projectHistory: project._id } },
          )
          .exec();

        const unassignPromise = userProfile
          .updateMany({ _id: { $in: unassignlist } }, { $pull: { projects: project._id } })
          .exec();

        Promise.all([assignPromise, unassignPromise])
          .then(() => {
            res.status(200).send({ result: 'Done' });
          })
          .catch((error) => {
            res.status(500).send({ error });
          });
      })
      .catch((err) => {
        logger.logException(err);
        res.status(500).send('Error fetching project. Please try again.');
      });
  };

  /**
   * Get project members with profile pictures
   * @route GET /api/project/:projectId/users
   * @returns {Array} Users with profilePic field - can be slow for large lists
   * @see getprojectMembershipSummary for faster alternative without profile pics
   */
  const getprojectMembership = async function (req, res) {
    try {
      const requestor =
        (req.user && (req.user._id || req.user.id)) || req.query?.requestor || req.body?.requestor;

      // Allow users who can fetch members OR who can create/update/suggest tasks
      const canGet =
        (await helper.hasPermission(requestor, 'getProjectMembers')) ||
        (await helper.hasPermission(requestor, 'postTask')) ||
        (await helper.hasPermission(requestor, 'updateTask')) ||
        (await helper.hasPermission(requestor, 'suggestTask'));

      if (!canGet) {
        return res.status(403).send('You are not authorized to perform this operation');
      }

      const { projectId } = req.params;
      if (!mongoose.Types.ObjectId.isValid(projectId)) {
        return res.status(400).send('Invalid request');
      }

      const results = await userProfile
        .find(
          { projects: mongoose.Types.ObjectId(projectId) },
          { firstName: 1, lastName: 1, profilePic: 1, _id: 1, isActive: 1 },
        )
        .sort({ firstName: 1, lastName: 1 });

      return res.status(200).send(results);
    } catch (error) {
      logger?.logException?.(error);
      return res.status(500).send('Error fetching project members');
    }
  };
  const getAllTimeprojectMembership = async function (req, res) {
    const { projectId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(projectId)) {
      res.status(400).send('Invalid request');
      return;
    }
    const requestor =
      (req.user && (req.user._id || req.user.id)) || req.query?.requestor || req.body?.requestor;
    const getProjMembers = await hasPermission(requestor, 'getProjectMembers');
    const postTask = await hasPermission(requestor, 'postTask');
    const updateTask = await hasPermission(requestor, 'updateTask');
    const suggestTask = await hasPermission(requestor, 'suggestTask');
    const getId = getProjMembers || postTask || updateTask || suggestTask;
    userProfile
      .find(
        { projectHistory: projectId },
        { firstName: 1, lastName: 1, isActive: 1, profilePic: 1, _id: getId },
      )
      .sort({ firstName: 1, lastName: 1 })
      .then((results) => {
        res.status(200).send(results);
      })
      .catch((error) => {
        res.status(500).send(error);
      });
  };

  /**
   * Get project members summary (fast version)
   * @route GET /api/project/:projectId/users/summary
   * @returns {Array} Users without profilePic field - optimized for large lists
   * @performance 2-5 seconds vs 2+ minutes for full endpoint
   */
  const getprojectMembershipSummary = async function (req, res) {
    // Check permissions - same as full endpoint
    if (!(await helper.hasPermission(req.body.requestor, 'getProjectMembers'))) {
      res.status(403).send('You are not authorized to perform this operation');
      return;
    }

    const { projectId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(projectId)) {
      res.status(400).send('Invalid request');
      return;
    }

    userProfile
      .find(
        { projects: projectId },
        { firstName: 1, lastName: 1, isActive: 1 }, // Excludes profilePic for performance
      )

      .then((results) => {
        res.status(200).json(results);
      })
      .catch((error) => {
        res.status(500).send(error);
      });
  };

  function escapeRegExp(str) {
    return str.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
  }

  const searchProjectMembers = async function (req, res) {
    const { projectId, query } = req.params;

    if (!mongoose.Types.ObjectId.isValid(projectId)) {
      //    if (!mongoose.Types.ObjectId.isValid(projectId)) {
      //   res.status(400).send('Invalid request');
      //   return;
      // }

      const getProjMembers = await helper.hasPermission(req.body.requestor, 'getProjectMembers');

      // // If a user has permission to post, edit, or suggest tasks, they also have the ability to assign resources to those tasks.
      // // Therefore, the _id field must be included when retrieving the user profile for project members (resources).
      const postTask = await helper.hasPermission(req.body.requestor, 'postTask');
      const updateTask = await helper.hasPermission(req.body.requestor, 'updateTask');
      const suggestTask = await helper.hasPermission(req.body.requestor, 'suggestTask');

      // eslint-disable-next-line no-unused-vars
      const getId = getProjMembers || postTask || updateTask || suggestTask;

      // userProfile
      //   .find(
      //     { projects: projectId },
      //     { firstName: 1, lastName: 1, isActive: 1, profilePic: 1, _id: getId },
      //   )
      //   .sort({ firstName: 1, lastName: 1 })
      //   .then((results) => {
      //     res.status(200).send(results);
      //   })
      //   .catch((error) => {
      //     res.status(500).send(error);
      //   });
      return res.status(400).send('Invalid project ID');
    }
    // Sanitize user input and escape special characters
    const sanitizedQuery = escapeRegExp(query.trim());
    // case-insensitive search
    const searchRegex = new RegExp(sanitizedQuery, 'i');

    try {
      const getProjMembers = await helper.hasPermission(req.body.requestor, 'getProjectMembers');
      const postTask = await helper.hasPermission(req.body.requestor, 'postTask');
      const updateTask = await helper.hasPermission(req.body.requestor, 'updateTask');
      const suggestTask = await helper.hasPermission(req.body.requestor, 'suggestTask');
      const canGetId = getProjMembers || postTask || updateTask || suggestTask;
      const MAX_PROJECTS = 30;
      const results = await userProfile
        .find({
          projects: projectId,
          $or: [{ firstName: { $regex: searchRegex } }, { lastName: { $regex: searchRegex } }],
        })
        .select(`firstName lastName isActive ${canGetId ? '_id' : ''}`)
        .sort({ firstName: 1, lastName: 1 })
        .limit(MAX_PROJECTS);
      res.status(200).send(results);
    } catch (error) {
      res.status(500).send(error);
    }
  };

  const getProjectsWithActiveUserCounts = async function (req, res) {
    try {
      const projects = await Project.find({ isArchived: { $ne: true } }, '_id');

      const projectIds = projects.map((project) => project._id);

      const userCounts = await userProfile.aggregate([
        { $match: { projects: { $in: projectIds }, isActive: true } },
        { $unwind: '$projects' },
        { $match: { projects: { $in: projectIds } } },
        {
          $group: {
            _id: '$projects',
            activeUserCount: { $sum: 1 },
          },
        },
      ]);

      const result = userCounts.reduce((acc, curr) => {
        acc[curr._id.toString()] = curr.activeUserCount;
        return acc;
      }, {});

      res.status(200).send(result);
    } catch (error) {
      res.status(500).send('Error fetching active member counts');
    }
  };

  return {
    getAllProjects,
    postProject,
    getProjectById,
    putProject,
    deleteProject,
    getUserProjects,
    assignProjectToUsers,
    getprojectMembership,
    getArchivedProjects,
    getprojectMembershipSummary,
    searchProjectMembers,
    getProjectsWithActiveUserCounts,
    getAllTimeprojectMembership,
    getProjectsCommittedHours,
  };
};

module.exports = projectController;
