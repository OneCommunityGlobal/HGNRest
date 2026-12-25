/* eslint-disable no-console, no-process-exit -- command line script that reports to the terminal */
// IMPORTANT - PLEASE DO NOT RUN THIS WITH --apply UNLESS EXPLICITLY ASKED TO!!
//
// Removes repeated education tasks: the same student, lesson plan, task name, type,
// atoms and subtask assigned more than once. Old seed data and repeated clicks
// created hundreds of thousands of these.
//
// Only untouched copies are deleted. A task is kept if it has any progress (a status
// other than assigned, a submission, uploads, marks, hours, feedback, a grade or a
// completed date), or if an intermediate task points to it. When every copy is
// untouched, the oldest one is kept.
//
// Usage:
//   node src/scripts/removeDuplicateEducationTasks.js           (dry run, changes nothing)
//   node src/scripts/removeDuplicateEducationTasks.js --apply   (asks for "yes", then deletes)
const mongoose = require('mongoose');
require('dotenv').config();
const { prompt } = require('./scriptUtil');

// Everything that makes two tasks the same assignment. A missing field and null
// are treated the same, so the delete filter below matches exactly one group.
const KEY_FIELDS = ['studentId', 'lessonPlanId', 'name', 'type', 'atomIds', 'subTaskId'];
const DUPLICATE_KEY = Object.fromEntries(
  KEY_FIELDS.map((field) => [field, { $ifNull: [`$${field}`, null] }]),
);

// Matches only tasks nobody has worked on. It is checked again at delete time, so a
// task that gets progress after the scan is never removed.
const UNTOUCHED_FILTER = {
  status: { $in: ['assigned', 'Assigned'] },
  submission: { $in: [null, ''] },
  submissionStatus: { $in: [null, 'Unsubmitted'] },
  uploadUrls: { $in: [null, []] },
  marks: null,
  loggedHours: { $in: [null, 0] },
  feedback: { $in: [null, ''] },
  grade: { $in: [null, 'pending'] },
  completedAt: null,
};

// The same key as DUPLICATE_KEY, as a string, so groups can be matched in memory.
const keyOf = (doc) =>
  JSON.stringify(
    KEY_FIELDS.map((field) => {
      const value = doc[field];
      // Each value gets a type prefix so a list, a missing value and a text value never collide.
      if (Array.isArray(value)) return `list:${JSON.stringify(value.map(String))}`;
      if (value === undefined || value === null) return 'none:';
      return `value:${String(value)}`;
    }),
  );

// Mongo filter for every task in one group.
const groupFilter = (key) =>
  Object.fromEntries(KEY_FIELDS.map((field) => [field, key[field] ?? null]));

// How many untouched copies of a group will be deleted.
const copiesToDelete = (group) =>
  group.keepsAnother ? group.count - group.protectedCopies : group.count - 1;

const buildUri = () => {
  const { user, password, cluster, dbName, appName = 'HGNRest' } = process.env;
  const host = cluster ? cluster.split(':')[0] : '';
  return `mongodb+srv://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}/${dbName}?retryWrites=true&w=majority&appName=${appName}`;
};

const countByKey = async (cursor) => {
  const counts = new Map();
  // eslint-disable-next-line no-restricted-syntax
  for await (const task of cursor) {
    const key = keyOf(task);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
};

// Shared Atlas tiers ignore allowDiskUse and cap a stage at 100MB, so the scan never
// collects task ids. It keeps one small summary per group of untouched copies.
const findDuplicates = async (db) => {
  const tasks = db.collection('educationtasks');
  const projection = Object.fromEntries(KEY_FIELDS.map((field) => [field, 1]));
  const protectedIds = await db.collection('intermediatetasks').distinct('parent_task_id');

  // Groups that keep a copy anyway: one with progress, or one an intermediate task uses.
  const workedKeys = await countByKey(tasks.find({ $nor: [UNTOUCHED_FILTER] }, { projection }));
  const protectedKeys = await countByKey(
    tasks.find({ _id: { $in: protectedIds } }, { projection }),
  );
  const protectedUntouched = await countByKey(
    tasks.find({ _id: { $in: protectedIds }, ...UNTOUCHED_FILTER }, { projection }),
  );

  const cursor = tasks.aggregate(
    [
      { $match: UNTOUCHED_FILTER },
      {
        $group: {
          _id: DUPLICATE_KEY,
          count: { $sum: 1 },
          // Oldest copy by creation date (or the time in its id), then by id.
          oldest: {
            $min: { createdAt: { $ifNull: ['$createdAt', { $toDate: '$_id' }] }, id: '$_id' },
          },
        },
      },
    ],
    { allowDiskUse: true },
  );

  const groups = [];
  // eslint-disable-next-line no-restricted-syntax
  for await (const result of cursor) {
    const key = keyOf(result._id);
    const group = {
      key: result._id,
      count: result.count,
      oldestId: result.oldest.id,
      keepsAnother: workedKeys.has(key) || protectedKeys.has(key),
      protectedCopies: protectedUntouched.get(key) || 0,
    };
    if (copiesToDelete(group) > 0) groups.push(group);
  }
  return {
    groups,
    protectedIds,
    toDelete: groups.reduce((total, group) => total + copiesToDelete(group), 0),
  };
};

const deleteDuplicates = async (db, { groups, protectedIds }) => {
  const tasks = db.collection('educationtasks');
  let deleted = 0;
  // eslint-disable-next-line no-restricted-syntax
  for (const group of groups) {
    const keep = group.keepsAnother ? protectedIds : [...protectedIds, group.oldestId];
    // eslint-disable-next-line no-await-in-loop
    const result = await tasks.deleteMany({
      ...groupFilter(group.key),
      ...UNTOUCHED_FILTER,
      _id: { $nin: keep },
    });
    deleted += result.deletedCount;
  }
  return deleted;
};

const run = async (args = process.argv.slice(2)) => {
  const apply = args.includes('--apply');
  await mongoose.connect(buildUri(), { useNewUrlParser: true, useUnifiedTopology: true });
  try {
    const { db } = mongoose.connection;
    const summary = await findDuplicates(db);
    console.log(`Assignments with repeated copies: ${summary.groups.length}`);
    console.log(`Untouched copies that can be deleted: ${summary.toDelete}`);

    if (!apply) {
      console.log('Dry run only, nothing was deleted. Run with --apply to delete them.');
      return 0;
    }
    if (!summary.toDelete) {
      console.log('Nothing to delete.');
      return 0;
    }
    const answer = await prompt(
      `This will permanently delete ${summary.toDelete} education tasks. Type "yes" to confirm: `,
    );
    if (answer.trim().toLowerCase() !== 'yes') {
      console.log('Aborted, nothing was deleted.');
      return 0;
    }
    const deleted = await deleteDuplicates(db, summary);
    console.log(`Deleted ${deleted} repeated education tasks.`);
    return deleted;
  } finally {
    await mongoose.disconnect();
  }
};

if (require.main === module) {
  run().catch((error) => {
    console.error('Duplicate task cleanup failed:', error.message);
    process.exit(1);
  });
}

module.exports = {
  DUPLICATE_KEY,
  UNTOUCHED_FILTER,
  buildUri,
  copiesToDelete,
  deleteDuplicates,
  findDuplicates,
  groupFilter,
  keyOf,
  run,
};
