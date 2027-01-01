/* eslint-disable no-console */
// IMPORTANT - PLEASE DO NOT RUN THIS UNLESS EXPLICITLY ASKED TO!!
// One-time backfill of resources.assignedBy / resources.assignedDatetime on existing tasks.
// Only those two fields are written. Sources, in order:
//   1. the latest task change log entry that added the person to the task
//   2. the task creator, if no log entry ever added them (they were assigned at creation)
// Anything else is left empty, because the assigner is not known.
//
// Dry run (writes nothing):  node src/scripts/backfillTaskAssigner.js
// Write the changes:         node src/scripts/backfillTaskAssigner.js --apply
const mongoose = require('mongoose');
require('dotenv').config();
const Task = require('../models/task');
const TaskChangeLog = require('../models/taskChangeLog');

const ids = (resources) =>
  new Set((resources || []).filter((r) => r?.userID).map((r) => String(r.userID)));

// logs must be sorted oldest first
const findAssigner = (task, userID, logs) => {
  const key = String(userID);
  const added = logs.filter((log) => ids(log.newValue).has(key) && !ids(log.oldValue).has(key));
  const latest = added[added.length - 1];
  if (latest) {
    return {
      assignedBy: latest.userId,
      assignedDatetime: latest.timestamp,
      source: 'fromChangeLog',
    };
  }
  if (task.createdBy) {
    const { createdBy, createdDatetime } = task;
    return { assignedBy: createdBy, assignedDatetime: createdDatetime, source: 'fromCreator' };
  }
  return null;
};

async function backfill({ apply = false } = {}) {
  const totals = { fromChangeLog: 0, fromCreator: 0, unknown: 0 };
  const cursor = Task.find({
    resources: { $elemMatch: { userID: { $ne: null }, assignedBy: null } },
  })
    .select('resources createdBy createdDatetime')
    .lean()
    .cursor();

  for (let task = await cursor.next(); task; task = await cursor.next()) {
    const logs = await TaskChangeLog.find({ taskId: task._id, field: 'resources' })
      .sort({ timestamp: 1 })
      .lean();

    for (const resource of task.resources) {
      if (!resource.userID || resource.assignedBy) continue;

      const found = findAssigner(task, resource.userID, logs);
      if (!found) {
        totals.unknown += 1;
        continue;
      }
      totals[found.source] += 1;

      if (apply) {
        const set = { 'resources.$.assignedBy': found.assignedBy };
        if (found.assignedDatetime) set['resources.$.assignedDatetime'] = found.assignedDatetime;
        await Task.updateOne({ _id: task._id, 'resources.userID': resource.userID }, { $set: set });
      }
    }
  }
  return totals;
}

async function main() {
  const { user, password, cluster, dbName, appName = 'HGNRest' } = process.env;
  const host = (cluster || '').replace(/:\d+$/, '');
  const uri = `mongodb+srv://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}/${dbName}?retryWrites=true&w=majority&appName=${appName}`;
  await mongoose.connect(uri, { useNewUrlParser: true, useUnifiedTopology: true });

  const apply = process.argv.includes('--apply');
  const totals = await backfill({ apply });
  console.log(apply ? 'Backfill applied:' : 'Dry run, nothing written:', totals);
  await mongoose.disconnect();
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = { backfill, findAssigner };
