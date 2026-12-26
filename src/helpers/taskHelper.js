const moment = require('moment-timezone');
const mongoose = require('mongoose');
const userProfile = require('../models/userProfile');
const timeentry = require('../models/timeentry');
const team = require('../models/team');
const Task = require('../models/task');
const TaskNotification = require('../models/taskNotification');
const { hasPermission } = require('../utilities/permissions');

const isTaskCompletedForUser = (task, userIdStr) => {
  const userResource = (task.resources || []).find((r) => r.userID?.toString() === userIdStr);
  return Boolean(userResource && userResource.completedTask === true);
};

const isTaskActiveForUser = (task, userIdStr) => !isTaskCompletedForUser(task, userIdStr);

const taskHelper = function () {
  const getTasksForTeams = async function (userId, requestor) {
    const userid = mongoose.Types.ObjectId(userId);
    const requestorId = mongoose.Types.ObjectId(requestor.requestorId);
    try {
      const userById = await userProfile.findOne(
        { _id: userid, isActive: true },
        {
          role: 1,
          firstName: 1,
          lastName: 1,
          pronouns: 1,
          isVisible: 1,
          weeklycommittedHours: 1,
          weeklySummaries: 1,
          weeklySummaryOption: 1,
          timeOffFrom: 1,
          timeOffTill: 1,
          teamCode: 1,
          teams: 1,
          adminLinks: 1,
        },
      );

      if (userById === null) return null;
      const userRole = userById.role;

      const pdtstart = moment().tz('America/Los_Angeles').startOf('week').format('YYYY-MM-DD');
      const pdtend = moment().tz('America/Los_Angeles').endOf('week').format('YYYY-MM-DD');

      let teamMemberIds = [userid];
      let teamMembers = [];

      const isRequestorOwnerLike = await hasPermission(requestor, 'seeUsersInDashboard');
      const userAsRequestor = { role: userRole, requestorId: userId };
      const isUserOwnerLike = await hasPermission(userAsRequestor, 'seeUsersInDashboard');
      const elevatedRoles = ['Owner', 'Admin', 'coreteam'];

      switch (true) {
        case isRequestorOwnerLike && isUserOwnerLike: {
          console.log('🔍 Case 1: Both requestor and user have owner-like permissions');
          teamMembers = await userProfile
            .find(
              { isActive: true },
              {
                role: 1,
                firstName: 1,
                lastName: 1,
                pronouns: 1,
                weeklycommittedHours: 1,
                weeklySummaryOption: 1,
                weeklySummariesCount: 1,
                timeOffFrom: 1,
                timeOffTill: 1,
                teamCode: 1,
                teams: 1,
                adminLinks: 1,
              },
            )
            .populate([
              {
                path: 'teams',
                select: 'teamName',
              },
            ]);
          console.log(`📊 Found ${teamMembers.length} ALL active users (full admin access)`);
          break;
        }

        case isRequestorOwnerLike && !isUserOwnerLike: {
          console.log('🔍 Case 2: Requestor has owner-like permissions but user does not');
          const teamsResult = await team.find(
            { 'members.userId': { $in: [userid] } },
            { members: 1 },
          );

          teamsResult.forEach((_myTeam) => {
            _myTeam.members.forEach((teamMember) => {
              if (!teamMember.userId.equals(userid)) teamMemberIds.push(teamMember.userId);
            });
          });

          teamMembers = await userProfile
            .find(
              { _id: { $in: teamMemberIds }, isActive: true },
              {
                role: 1,
                firstName: 1,
                lastName: 1,
                pronouns: 1,
                weeklycommittedHours: 1,
                weeklySummaryOption: 1,
                weeklySummariesCount: 1,
                timeOffFrom: 1,
                timeOffTill: 1,
                teamCode: 1,
                teams: 1,
                adminLinks: 1,
              },
            )
            .populate([
              {
                path: 'teams',
                select: 'teamName',
              },
            ]);
          break;
        }

        default: {
          console.log('🔍 Case 3: Default case - checking shared teams with visibility rules');

          const sharedTeamsResult = await team.find(
            { 'members.userId': { $all: [userid, requestorId] } },
            { members: 1 },
          );

          sharedTeamsResult.forEach((_myTeam) => {
            let hasTeamVisibility = false;
            _myTeam.members.forEach((teamMember) => {
              if (teamMember.userId.equals(userid) && teamMember.visible) hasTeamVisibility = true;
            });

            if (elevatedRoles.includes(requestor.role) || hasTeamVisibility) {
              console.log(
                `✅ Access granted to team members: hasTeamVisibility=${hasTeamVisibility}, requestorRole=${requestor.role}`,
              );

              _myTeam.members.forEach((teamMember) => {
                if (!teamMember.userId.equals(userid)) {
                  teamMemberIds.push(teamMember.userId);
                }
              });
            }
          });

          teamMembers = await userProfile
            .find(
              { _id: { $in: teamMemberIds }, isActive: true },
              {
                role: 1,
                firstName: 1,
                lastName: 1,
                pronouns: 1,
                weeklycommittedHours: 1,
                weeklySummaryOption: 1,
                weeklySummariesCount: 1,
                timeOffFrom: 1,
                timeOffTill: 1,
                teamCode: 1,
                teams: 1,
                adminLinks: 1,
              },
            )
            .populate([
              {
                path: 'teams',
                select: 'teamName',
              },
            ]);
        }
      }

      teamMemberIds = teamMembers.map((member) => member._id);

      const timeEntries = await timeentry.find({
        dateOfWork: {
          $gte: pdtstart,
          $lte: pdtend,
        },
        personId: { $in: teamMemberIds },
        isActive: { $ne: false },
      });

      const timeEntryByPerson = {};
      timeEntries.forEach((timeEntry) => {
        const personIdStr = timeEntry.personId.toString();
        if (!timeEntryByPerson[personIdStr]) {
          timeEntryByPerson[personIdStr] = {
            tangibleSeconds: 0,
            intangibleSeconds: 0,
            totalSeconds: 0,
          };
        }
        if (timeEntry.isTangible) {
          timeEntryByPerson[personIdStr].tangibleSeconds += timeEntry.totalSeconds;
        }
        timeEntryByPerson[personIdStr].totalSeconds += timeEntry.totalSeconds;
      });
      const teamMemberTasks = await Task.find(
        { 'resources.userID': { $in: teamMemberIds } },
        { 'resources.profilePic': 0 },
      ).populate({
        path: 'wbsId',
        select: 'projectId',
      });
      const teamMemberTaskIds = teamMemberTasks.map((task) => task._id);
      const teamMemberTaskNotifications = await TaskNotification.find({
        taskId: { $in: teamMemberTaskIds },
      });

      const taskNotificationByTaskNdUser = [];
      teamMemberTaskNotifications.forEach((teamMemberTaskNotification) => {
        const taskIdStr = teamMemberTaskNotification.taskId.toString();
        const userIdStr = teamMemberTaskNotification.userId.toString();
        const taskNdUserID = `${taskIdStr},${userIdStr}`;

        if (taskNotificationByTaskNdUser[taskNdUserID]) {
          taskNotificationByTaskNdUser[taskNdUserID].push(teamMemberTaskNotification);
        } else {
          taskNotificationByTaskNdUser[taskNdUserID] = [teamMemberTaskNotification];
        }
      });

      const taskByPerson = {};
      const completedCountByPerson = {};
      teamMemberTasks.forEach((teamMemberTask) => {
        const projId = teamMemberTask.wbsId?.projectId;
        const _teamMemberTask = { ...teamMemberTask._doc };
        _teamMemberTask.projectId = projId;
        const taskIdStr = _teamMemberTask._id.toString();

        teamMemberTask.resources.forEach((resource) => {
          const resourceIdStr = resource.userID?.toString();
          if (!resourceIdStr) return;

          if (isTaskCompletedForUser(_teamMemberTask, resourceIdStr)) {
            completedCountByPerson[resourceIdStr] =
              (completedCountByPerson[resourceIdStr] || 0) + 1;
            // Keep a minimal completed entry so the existing Dashboard badge,
            // which counts completed tasks from user.tasks, stays correct
            // without downloading the full resolved task.
            const completedPlaceholder = {
              _id: _teamMemberTask._id,
              status: 'Complete',
              isAssigned: 'false',
              resources: [{ userID: resource.userID, completedTask: true }],
            };
            if (taskByPerson[resourceIdStr]) {
              taskByPerson[resourceIdStr].push(completedPlaceholder);
            } else {
              taskByPerson[resourceIdStr] = [completedPlaceholder];
            }
            return;
          }

          const taskNdUserID = `${taskIdStr},${resourceIdStr}`;
          const taskForUser = { ..._teamMemberTask, taskNotifications: [] };
          if (taskNotificationByTaskNdUser[taskNdUserID]) {
            taskForUser.taskNotifications.push(...taskNotificationByTaskNdUser[taskNdUserID]);
          }
          if (taskByPerson[resourceIdStr]) {
            taskByPerson[resourceIdStr].push(taskForUser);
          } else {
            taskByPerson[resourceIdStr] = [taskForUser];
          }
        });
      });

      const teamMemberTasksData = [];
      teamMembers.forEach((teamMember) => {
        const timeEntry = timeEntryByPerson[teamMember._id.toString()];
        const tangible = timeEntry?.tangibleSeconds || 0;
        const total = timeEntry?.totalSeconds || 0;
        const obj = {
          personId: teamMember._id,
          role: teamMember.role,
          name: `${teamMember.firstName} ${teamMember.lastName}`,
          pronouns: teamMember.pronouns || '',
          weeklycommittedHours: teamMember.weeklycommittedHours,
          weeklySummaryOption: teamMember.weeklySummaryOption || null,
          weeklySummariesCount: teamMember.weeklySummariesCount,
          totaltangibletime_hrs: tangible / 3600,
          totaltime_hrs: total / 3600,
          tasks: taskByPerson[teamMember._id.toString()] || [],
          completedTasksCount: completedCountByPerson[teamMember._id.toString()] || 0,
          timeOffFrom: teamMember.timeOffFrom || null,
          timeOffTill: teamMember.timeOffTill || null,
          teamCode: teamMember.teamCode || null,
          teams: teamMember.teams || null,
          adminLinks: teamMember.adminLinks || null,
        };
        teamMemberTasksData.push(obj);
      });

      return teamMemberTasksData;
    } catch (error) {
      console.log(error);
      return new Error(error);
    }

    // return myteam.aggregate([
    //   {
    //     $match: {
    //       _id: userId,
    //     },
    //   },
    //   {
    //     $unwind: '$myteam',
    //   },
    //   {
    //     $project: {
    //       _id: 0,
    //       personId: '$myteam._id',
    //       name: '$myteam.fullName',
    //       role: 1,
    //     },
    //   },
    //   // have personId, name, role
    //   {
    //     $lookup: {
    //       from: 'userProfiles',
    //       localField: 'personId',
    //       foreignField: '_id',
    //       as: 'persondata',
    //     },
    //   },
    //   {
    //     $match: {
    //       // dashboard tasks user roles hierarchy
    //       $or: [
    //         {
    //           role: { $in: ['Owner', 'Core Team'] },
    //         },
    //         {
    //           $and: [
    //             {
    //               role: 'Administrator',
    //             },
    //             { 'persondata.0.role': { $nin: ['Owner', 'Administrator'] } },
    //           ],
    //         },
    //         {
    //           $and: [
    //             {
    //               role: { $in: ['Manager', 'Mentor'] },
    //             },
    //             {
    //               'persondata.0.role': {
    //                 $nin: ['Manager', 'Mentor', 'Core Team', 'Administrator', 'Owner'],
    //               },
    //             },
    //           ],
    //         },
    //         { 'persondata.0._id': userId },
    //         { 'persondata.0.role': 'Volunteer' },
    //         { 'persondata.0.isVisible': true },
    //       ],
    //     },
    //   },
    //   {
    //     $project: {
    //       personId: 1,
    //       name: 1,
    //       weeklycommittedHours: {
    //         $sum: [
    //           {
    //             $arrayElemAt: ['$persondata.weeklycommittedHours', 0],
    //           },
    //           {
    //             $ifNull: [{ $arrayElemAt: ['$persondata.missedHours', 0] }, 0],
    //           },
    //         ],
    //       },
    //       role: 1,
    //     },
    //   },
    //   {
    //     $lookup: {
    //       from: 'timeEntries',
    //       localField: 'personId',
    //       foreignField: 'personId',
    //       as: 'timeEntryData',
    //     },
    //   },
    //   {
    //     $project: {
    //       personId: 1,
    //       name: 1,
    //       weeklycommittedHours: 1,
    //       timeEntryData: {
    //         $filter: {
    //           input: '$timeEntryData',
    //           as: 'timeentry',
    //           cond: {
    //             $and: [
    //               {
    //                 $gte: ['$$timeentry.dateOfWork', pdtstart],
    //               },
    //               {
    //                 $lte: ['$$timeentry.dateOfWork', pdtend],
    //               },
    //             ],
    //           },
    //         },
    //       },
    //       role: 1,
    //     },
    //   },
    //   {
    //     $unwind: {
    //       path: '$timeEntryData',
    //       preserveNullAndEmptyArrays: true,
    //     },
    //   },
    //   {
    //     $project: {
    //       personId: 1,
    //       name: 1,
    //       weeklycommittedHours: 1,
    //       totalSeconds: {
    //         $cond: [
    //           {
    //             $gte: ['$timeEntryData.totalSeconds', 0],
    //           },
    //           '$timeEntryData.totalSeconds',
    //           0,
    //         ],
    //       },
    //       isTangible: {
    //         $cond: [
    //           {
    //             $gte: ['$timeEntryData.totalSeconds', 0],
    //           },
    //           '$timeEntryData.isTangible',
    //           false,
    //         ],
    //       },
    //       role: 1,
    //     },
    //   },
    //   {
    //     $addFields: {
    //       tangibletime: {
    //         $cond: [
    //           {
    //             $eq: ['$isTangible', true],
    //           },
    //           '$totalSeconds',
    //           0,
    //         ],
    //       },
    //     },
    //   },
    //   {
    //     $group: {
    //       _id: {
    //         personId: '$personId',
    //         weeklycommittedHours: '$weeklycommittedHours',
    //         name: '$name',
    //         role: '$role',
    //       },
    //       totalSeconds: {
    //         $sum: '$totalSeconds',
    //       },
    //       tangibletime: {
    //         $sum: '$tangibletime',
    //       },
    //     },
    //   },
    //   {
    //     $project: {
    //       _id: 0,
    //       personId: '$_id.personId',
    //       name: '$_id.name',
    //       weeklycommittedHours: '$_id.weeklycommittedHours',
    //       totaltime_hrs: {
    //         $divide: ['$totalSeconds', 3600],
    //       },
    //       totaltangibletime_hrs: {
    //         $divide: ['$tangibletime', 3600],
    //       },
    //       role: '$_id.role',
    //     },
    //   },
    //   {
    //     $lookup: {
    //       from: 'tasks',
    //       localField: 'personId',
    //       foreignField: 'resources.userID',
    //       as: 'tasks',
    //     },
    //   },
    //   {
    //     $project: {
    //       tasks: {
    //         resources: {
    //           profilePic: 0,
    //         },
    //       },
    //     },
    //   },
    //   {
    //     $unwind: {
    //       path: '$tasks',
    //       preserveNullAndEmptyArrays: true,
    //     },
    //   },
    //   {
    //     $lookup: {
    //       from: 'wbs',
    //       localField: 'tasks.wbsId',
    //       foreignField: '_id',
    //       as: 'projectId',
    //     },
    //   },
    //   {
    //     $addFields: {
    //       'tasks.projectId': {
    //         $cond: [
    //           { $ne: ['$projectId', []] },
    //           { $arrayElemAt: ['$projectId', 0] },
    //           '$tasks.projectId',
    //         ],
    //       },
    //     },
    //   },
    //   {
    //     $project: {
    //       projectId: 0,
    //       tasks: {
    //         projectId: {
    //           _id: 0,
    //           isActive: 0,
    //           modifiedDatetime: 0,
    //           wbsName: 0,
    //           createdDatetime: 0,
    //           __v: 0,
    //         },
    //       },
    //     },
    //   },
    //   {
    //     $addFields: {
    //       'tasks.projectId': '$tasks.projectId.projectId',
    //     },
    //   },
    //   {
    //     $lookup: {
    //       from: 'taskNotifications',
    //       localField: 'tasks._id',
    //       foreignField: 'taskId',
    //       as: 'tasks.taskNotifications',
    //     },
    //   },
    //   {
    //     $group: {
    //       _id: '$personId',
    //       tasks: {
    //         $push: '$tasks',
    //       },
    //       data: {
    //         $first: '$$ROOT',
    //       },
    //     },
    //   },
    //   {
    //     $addFields: {
    //       'data.tasks': {
    //         $filter: {
    //           input: '$tasks',
    //           as: 'task',
    //           cond: { $ne: ['$$task', {}] },
    //         },
    //       },
    //     },
    //   },
    //   {
    //     $replaceRoot: {
    //       newRoot: '$data',
    //     },
    //   },
    // ]);
  };
  const getTasksForSingleUser = function (userId) {
    const pdtstart = moment().tz('America/Los_Angeles').startOf('week').format('YYYY-MM-DD');
    const pdtend = moment().tz('America/Los_Angeles').endOf('week').format('YYYY-MM-DD');
    return userProfile.aggregate([
      {
        $match: {
          _id: userId,
        },
      },
      {
        $project: {
          personId: '$_id',
          role: '$role',
          name: {
            $concat: ['$firstName', ' ', '$lastName'],
          },
          weeklycommittedHours: {
            $sum: [
              '$weeklycommittedHours',
              {
                $ifNull: ['$missedHours', 0],
              },
            ],
          },
          timeOffFrom: {
            $ifNull: ['$timeOffFrom', null],
          },
          timeOffTill: {
            $ifNull: ['$timeOffTill', null],
          },
        },
      },
      {
        $lookup: {
          from: 'timeEntries',
          localField: 'personId',
          foreignField: 'personId',
          as: 'timeEntryData',
        },
      },
      {
        $project: {
          personId: 1,
          name: 1,
          weeklycommittedHours: 1,
          timeOffFrom: 1,
          timeOffTill: 1,
          role: 1,
          timeEntryData: {
            $filter: {
              input: '$timeEntryData',
              as: 'timeentry',
              cond: {
                $and: [
                  {
                    $gte: ['$$timeentry.dateOfWork', pdtstart],
                  },
                  {
                    $lte: ['$$timeentry.dateOfWork', pdtend],
                  },
                  {
                    $in: ['$$timeentry.entryType', ['default', null]],
                  },
                  {
                    $ne: ['$$timeentry.isActive', false],
                  },
                ],
              },
            },
          },
        },
      },
      {
        $unwind: {
          path: '$timeEntryData',
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $project: {
          personId: 1,
          name: 1,
          weeklycommittedHours: 1,
          timeOffFrom: 1,
          timeOffTill: 1,
          role: 1,
          totalSeconds: {
            $cond: [
              {
                $gte: ['$timeEntryData.totalSeconds', 0],
              },
              '$timeEntryData.totalSeconds',
              0,
            ],
          },
          isTangible: {
            $cond: [
              {
                $gte: ['$timeEntryData.totalSeconds', 0],
              },
              '$timeEntryData.isTangible',
              false,
            ],
          },
        },
      },
      {
        $addFields: {
          tangibletime: {
            $cond: [
              {
                $eq: ['$isTangible', true],
              },
              '$totalSeconds',
              0,
            ],
          },
        },
      },
      {
        $group: {
          _id: {
            personId: '$personId',
            weeklycommittedHours: '$weeklycommittedHours',
            timeOffFrom: '$timeOffFrom',
            timeOffTill: '$timeOffTill',
            name: '$name',
            role: '$role',
          },
          totalSeconds: {
            $sum: '$totalSeconds',
          },
          tangibletime: {
            $sum: '$tangibletime',
          },
        },
      },
      {
        $project: {
          _id: 0,
          personId: '$_id.personId',
          name: '$_id.name',
          weeklycommittedHours: '$_id.weeklycommittedHours',
          timeOffFrom: '$_id.timeOffFrom',
          timeOffTill: '$_id.timeOffTill',
          role: '$_id.role',
          totaltime_hrs: {
            $divide: ['$totalSeconds', 3600],
          },
          totaltangibletime_hrs: {
            $divide: ['$tangibletime', 3600],
          },
        },
      },
      {
        $lookup: {
          from: 'tasks',
          localField: 'personId',
          foreignField: 'resources.userID',
          as: 'tasks',
        },
      },
      {
        $addFields: {
          completedTasksCount: {
            $size: {
              $filter: {
                input: '$tasks',
                as: 'task',
                cond: {
                  $anyElementTrue: {
                    $map: {
                      input: '$$task.resources',
                      as: 'res',
                      in: {
                        $and: [
                          { $eq: ['$$res.userID', '$personId'] },
                          { $eq: ['$$res.completedTask', true] },
                        ],
                      },
                    },
                  },
                },
              },
            },
          },
          tasks: {
            $map: {
              input: {
                $filter: {
                  input: '$tasks',
                  as: 'task',
                  cond: {
                    $or: [
                      { $ne: ['$$task.isActive', false] },
                      {
                        $anyElementTrue: {
                          $map: {
                            input: { $ifNull: ['$$task.resources', []] },
                            as: 'res',
                            in: {
                              $and: [
                                { $eq: ['$$res.userID', '$personId'] },
                                { $eq: ['$$res.completedTask', true] },
                              ],
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              },
              as: 'task',
              in: {
                $cond: [
                  {
                    $anyElementTrue: {
                      $map: {
                        input: { $ifNull: ['$$task.resources', []] },
                        as: 'res',
                        in: {
                          $and: [
                            { $eq: ['$$res.userID', '$personId'] },
                            { $eq: ['$$res.completedTask', true] },
                          ],
                        },
                      },
                    },
                  },
                  {
                    _id: '$$task._id',
                    status: 'Complete',
                    isAssigned: 'false',
                    resources: [{ userID: '$personId', completedTask: true }],
                  },
                  '$$task',
                ],
              },
            },
          },
        },
      },
      // Exclusion-only projection (do not mix with inclusions — Mongo Location31253).
      {
        $project: {
          'tasks.resources.profilePic': 0,
        },
      },
      {
        $unwind: {
          path: '$tasks',
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $lookup: {
          from: 'wbs',
          localField: 'tasks.wbsId',
          foreignField: '_id',
          as: 'projectId',
        },
      },
      {
        $addFields: {
          'tasks.projectId': {
            $cond: [
              { $ne: ['$projectId', []] },
              { $arrayElemAt: ['$projectId', 0] },
              '$tasks.projectId',
            ],
          },
        },
      },
      // Exclusion-only: keep completedTasksCount from the prior $addFields stage.
      {
        $project: {
          projectId: 0,
          tasks: {
            projectId: {
              _id: 0,
              isActive: 0,
              modifiedDatetime: 0,
              wbsName: 0,
              createdDatetime: 0,
              __v: 0,
            },
          },
        },
      },
      {
        $addFields: {
          'tasks.projectId': '$tasks.projectId.projectId',
        },
      },
      {
        $lookup: {
          from: 'taskNotifications',
          localField: 'tasks._id',
          foreignField: 'taskId',
          as: 'tasks.taskNotifications',
        },
      },
      {
        $group: {
          _id: '$personId',
          tasks: { $push: '$tasks' },
          data: {
            $first: '$$ROOT',
          },
        },
      },
      {
        $addFields: {
          'data.tasks': {
            $filter: {
              input: '$tasks',
              as: 'task',
              cond: { $ne: ['$$task', {}] },
            },
          },
        },
      },
      {
        $replaceRoot: {
          newRoot: '$data',
        },
      },
    ]);
  };
  const getUserProfileFirstAndLastName = function (userId) {
    return userProfile.findById(userId).then((results) => {
      if (!results) {
        return ' ';
      }
      return `${results.firstName} ${results.lastName}`;
    });
  };
  return {
    getTasksForTeams,
    getTasksForSingleUser,
    getUserProfileFirstAndLastName,
  };
};

module.exports = taskHelper;
module.exports.isTaskActiveForUser = isTaskActiveForUser;
module.exports.isTaskCompletedForUser = isTaskCompletedForUser;
