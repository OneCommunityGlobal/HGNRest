/**
 * Seed test data for the Actual Cost Breakdown donut chart
 * (collection: expenditurecostbreakdowns), linked to real BM buildingProjects.
 *
 * Generates ~12 months of expenditures per project with values that differ by
 * project, category and month, so date-range / percentage-change behaviour can
 * be tested. Re-running replaces only the rows in this collection.
 *
 * Usage (from the HGNRest root):
 *   node src/scripts/seedExpenditureCostBreakdown.js
 *
 * Requires a valid .env file with: user, password, cluster, dbName, appName
 */

/* eslint-disable no-console */
require('dotenv').config();
const mongoose = require('mongoose');
const moment = require('moment');
const BuildingProject = require('../models/bmdashboard/buildingProject');
const ExpenditureCostBreakdown = require('../models/bmdashboard/expenditureCostBreakdown');

const { EXPENDITURE_CATEGORIES } = ExpenditureCostBreakdown;
const { user, password, cluster, dbName, appName = 'HGNRest' } = process.env;

const MONTHS = 12;
const ENTRIES_PER_MONTH = 3;

// Small deterministic PRNG so each run produces the same data
const makeRandom = (seed) => {
  let s = seed;
  return () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };
};

const buildRows = (projects) => {
  const rows = [];
  projects.forEach((project, projectIndex) => {
    const random = makeRandom(projectIndex + 1);
    for (let m = 0; m < MONTHS; m += 1) {
      const monthStart = moment().subtract(m, 'months').startOf('month');
      const daysInMonth = m === 0 ? moment().date() : monthStart.daysInMonth();
      EXPENDITURE_CATEGORIES.forEach((category, categoryIndex) => {
        // Skip some category/month combinations so not every slice is always present
        if (random() < 0.15) return;
        for (let e = 0; e < ENTRIES_PER_MONTH; e += 1) {
          const base = 500 + (projectIndex + 1) * 150 + categoryIndex * 250;
          rows.push({
            projectId: project._id,
            date: monthStart
              .clone()
              .add(Math.floor(random() * daysInMonth), 'days')
              .toDate(),
            category,
            cost: Math.round(base * (0.5 + random() * 1.5)),
          });
        }
      });
    }
  });
  return rows;
};

async function run() {
  if (!user || !password || !cluster || !dbName) {
    throw new Error('Missing required env vars: user, password, cluster, dbName');
  }

  const uri = `mongodb+srv://${user}:${encodeURIComponent(password)}@${cluster}/${dbName}?retryWrites=true&w=majority&appName=${appName}`;
  await mongoose.connect(uri, { useNewUrlParser: true, useUnifiedTopology: true });

  const projects = await BuildingProject.find({ isActive: true }).select('name').lean();
  if (projects.length === 0) throw new Error('No active BM projects found to seed against');

  const { deletedCount } = await ExpenditureCostBreakdown.deleteMany({});
  const rows = buildRows(projects);
  await ExpenditureCostBreakdown.insertMany(rows);

  console.log(`Removed ${deletedCount} existing row(s)`);
  console.log(`Inserted ${rows.length} row(s) across ${projects.length} project(s):`);
  projects.forEach((p) => console.log(`  - ${p.name} (${p._id})`));

  await mongoose.disconnect();
}

run().catch(async (err) => {
  console.error(err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
