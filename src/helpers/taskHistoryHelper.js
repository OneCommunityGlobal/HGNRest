const mongoose = require('mongoose');
const Task = require('../models/task');
const TaskChangeLog = require('../models/taskChangeLog');

/**
 * Resolved and deleted task assignments, as done from Dashboard > Tasks:
 * - Resolved: the green check marks a member's part of a task as done
 *   (resources[].completedTask = true). It is logged as 'task_resolved' since
 *   tracking was added; older ones fall back to the task's last modified time,
 *   with "resolved by" unknown.
 * - Deleted: the red X removes the member from the task. TaskChangeLog already
 *   records it as an 'assignment_change' whose newValue no longer has the member.
 *
 * Used by both the Total Org Summary "Tasks Completed" numbers and the Tasks
 * History page, so the two always agree.
 */

const TASK_DETAIL_FIELDS = [
  'num',
  'taskName',
  'priority',
  'resources',
  'isAssigned',
  'status',
  'hoursBest',
  'hoursWorst',
  'hoursMost',
  'hoursLogged',
  'estimatedHours',
  'startedDatetime',
  'dueDatetime',
  'links',
  'whyInfo',
  'intentInfo',
  'endstateInfo',
  'classification',
  'wbsId',
  'modifiedDatetime',
].join(' ');

const toId = (value) => (value ? value.toString() : null);

const pairKey = (taskId, userId) => `${toId(taskId)}:${toId(userId)}`;

const isWithin = (date, start, end) => {
  if (!date) return false;
  const time = new Date(date).getTime();
  if (start && time < new Date(start).getTime()) return false;
  if (end && time > new Date(end).getTime()) return false;
  return true;
};

const formatTask = (task) => {
  if (!task) return null;
  const { _id: id, ...details } = task;
  return {
    _id: toId(id),
    ...details,
    resources: (details.resources || []).map((r) => ({
      userID: toId(r.userID),
      name: r.name,
      completedTask: !!r.completedTask,
    })),
  };
};

const actorOf = (log) =>
  log?.userId ? { userId: toId(log.userId), name: log.userName || 'Unknown' } : null;

/**
 * @param {{ startDate?: Date|string, endDate?: Date|string }} [range]
 *   Optional inclusive range on when the task was resolved.
 * @returns {Promise<Array>} One row per resolved member assignment.
 */
async function getResolvedAssignments({ startDate, endDate } = {}) {
  // A green check at time t sets modifiedDatetime = t, and later edits only move
  // it forward, so modifiedDatetime >= startDate is a safe pre-filter.
  const taskFilter = { 'resources.completedTask': true };
  if (startDate) taskFilter.modifiedDatetime = { $gte: new Date(startDate) };

  const tasks = await Task.find(taskFilter, TASK_DETAIL_FIELDS).lean();
  if (!tasks.length) return [];

  const logs = await TaskChangeLog.find(
    { changeType: 'task_resolved', taskId: { $in: tasks.map((t) => t._id) } },
    'taskId userId userName timestamp newValue',
  )
    .sort({ timestamp: 1 })
    .lean();

  // Latest green check per (task, member).
  const latestLog = new Map();
  logs.forEach((log) => latestLog.set(pairKey(log.taskId, log.newValue?.userID), log));

  const rows = [];
  tasks.forEach((task) => {
    (task.resources || [])
      .filter((resource) => resource.completedTask === true && resource.userID)
      .forEach((resource) => {
        const log = latestLog.get(pairKey(task._id, resource.userID));
        const actionAt = log ? log.timestamp : task.modifiedDatetime;
        if (!isWithin(actionAt, startDate, endDate)) return;

        rows.push({
          action: 'Resolved',
          actionAt,
          actionBy: actorOf(log),
          member: { userId: toId(resource.userID), name: resource.name },
          task: formatTask(task),
        });
      });
  });

  return rows;
}

/**
 * @param {{ startDate?: Date|string, endDate?: Date|string }} [range]
 *   Optional inclusive range on when the member was removed.
 * @returns {Promise<Array>} One row per member removed from a task.
 */
async function getDeletedAssignments({ startDate, endDate } = {}) {
  const logFilter = { changeType: 'assignment_change' };
  if (startDate || endDate) {
    logFilter.timestamp = {};
    if (startDate) logFilter.timestamp.$gte = new Date(startDate);
    if (endDate) logFilter.timestamp.$lte = new Date(endDate);
  }

  const logs = await TaskChangeLog.find(
    logFilter,
    'taskId userId userName timestamp oldValue newValue',
  ).lean();

  const removals = [];
  logs.forEach((log) => {
    const remaining = new Set((log.newValue || []).map((r) => toId(r?.userID)));
    (log.oldValue || [])
      .filter((r) => r?.userID && !remaining.has(toId(r.userID)))
      .forEach((r) => removals.push({ log, member: { userId: toId(r.userID), name: r.name } }));
  });
  if (!removals.length) return [];

  const taskIds = [...new Set(removals.map(({ log }) => toId(log.taskId)))].filter((id) =>
    mongoose.Types.ObjectId.isValid(id),
  );
  const tasks = await Task.find({ _id: { $in: taskIds } }, TASK_DETAIL_FIELDS).lean();
  const tasksById = new Map(tasks.map((task) => [toId(task._id), task]));

  return removals.map(({ log, member }) => ({
    action: 'Deleted',
    actionAt: log.timestamp,
    actionBy: actorOf(log),
    member,
    // null when the whole task was later deleted from the WBS.
    task: formatTask(tasksById.get(toId(log.taskId))) || { _id: toId(log.taskId) },
  }));
}

/**
 * All resolved and deleted assignments, newest first.
 */
async function getTaskHistory(range = {}) {
  const [resolved, deleted] = await Promise.all([
    getResolvedAssignments(range),
    getDeletedAssignments(range),
  ]);

  return [...resolved, ...deleted].sort(
    (a, b) => new Date(b.actionAt).getTime() - new Date(a.actionAt).getTime(),
  );
}

/**
 * Number of member assignments resolved with the green check in a period.
 */
async function countResolvedAssignments(startDate, endDate) {
  const rows = await getResolvedAssignments({ startDate, endDate });
  return rows.length;
}

module.exports = {
  getResolvedAssignments,
  getDeletedAssignments,
  getTaskHistory,
  countResolvedAssignments,
};
