#!/usr/bin/env node
/*
 * Builds the unit test coverage report from Jest's coverage-summary.json, so the
 * "which files have tests" spreadsheet is generated on every CI run instead of by hand.
 *
 * Output:
 *  - coverage/test-coverage-report.md (uploaded as an artifact)
 *  - the same Markdown in the GitHub Actions job summary when GITHUB_STEP_SUMMARY is set
 *  - coverage/files-needing-tests.csv, the files that still need tests, for refreshing the unit
 *    test spreadsheet (where people claim files and admins create the tasks)
 *
 * On pull requests (BASE_REF set), it also lists the source files the PR changes with their
 * coverage, and fails when a NEW source file in a checked folder has less function coverage than
 * MIN_NEW_FILE_COVERAGE. Existing files are only reported, so old gaps never block a PR.
 *
 * Usage: node scripts/test-coverage-report.js
 * Env:   BASE_REF=development  MIN_NEW_FILE_COVERAGE=50  COVERAGE_DIR=coverage
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const COVERAGE_DIR = path.resolve(ROOT, process.env.COVERAGE_DIR || 'coverage');
const SUMMARY_FILE = path.join(COVERAGE_DIR, 'coverage-summary.json');
const REPORT_FILE = path.join(COVERAGE_DIR, 'test-coverage-report.md');
const CSV_FILE = path.join(COVERAGE_DIR, 'files-needing-tests.csv');
const MIN_NEW_FILE_COVERAGE = Number(process.env.MIN_NEW_FILE_COVERAGE || 50);
const { BASE_REF } = process.env;

// Folders whose files are expected to have unit tests. Others are still counted in the totals.
const CHECKED_FOLDERS = [
  'src/controllers',
  'src/helpers',
  'src/services',
  'src/utilities',
  'src/middleware',
];
const TEST_FILE = /\.(test|spec)\.js$/;

const toPosix = (p) => p.split(path.sep).join('/');
const pct = (n) => (typeof n === 'number' ? `${n.toFixed(1).replace(/\.0$/, '')}%` : 'n/a');
const isChecked = (file) => CHECKED_FOLDERS.some((dir) => file.startsWith(`${dir}/`));

function readSummary() {
  if (!fs.existsSync(SUMMARY_FILE)) {
    console.error(
      `No ${toPosix(path.relative(ROOT, SUMMARY_FILE))}. Run Jest with the "json-summary" coverage reporter first.`,
    );
    process.exit(1);
  }
  const raw = JSON.parse(fs.readFileSync(SUMMARY_FILE, 'utf8'));
  const files = {};
  Object.entries(raw).forEach(([key, value]) => {
    if (key === 'total') return;
    files[toPosix(path.relative(ROOT, key))] = value;
  });
  return { total: raw.total, files };
}

// Base names of every test file in src, e.g. "projectCostController". A test file named
// "splitTimeEntryController.integration.test.js" also counts for splitTimeEntryController.
function testedNames() {
  const names = new Set();
  const walk = (dir) => {
    fs.readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
      if (entry.name === 'node_modules') return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (TEST_FILE.test(entry.name)) {
        const name = entry.name.replace(TEST_FILE, '');
        names.add(name);
        names.add(name.split('.')[0]);
      }
    });
  };
  walk(path.join(ROOT, 'src'));
  return names;
}

function changedFiles() {
  if (!BASE_REF) return null;
  const diff = (filter) =>
    execSync(`git diff --name-only --diff-filter=${filter} origin/${BASE_REF}...HEAD`, {
      cwd: ROOT,
      encoding: 'utf8',
    })
      .split('\n')
      .map((f) => f.trim())
      .filter((f) => f.startsWith('src/') && f.endsWith('.js') && !TEST_FILE.test(f));
  return { added: new Set(diff('A')), changed: diff('AM') };
}

function folderOf(file) {
  const parts = file.split('/');
  return parts.length > 2 ? `${parts[0]}/${parts[1]}` : parts[0];
}

// The list for the unit test spreadsheet: one row per file that still needs tests, ready to paste
// into the sheet. Claiming and assigning stay in the sheet; this only keeps its list accurate.
function buildCsv(stillNeeded) {
  const quote = (value) => `"${String(value).replace(/"/g, '""')}"`;
  const header = ['File', 'Functions covered', 'Lines covered'];
  const lines = [header.map(quote).join(',')];
  [...stillNeeded]
    .sort((a, b) => a.file.localeCompare(b.file))
    .forEach((r) => {
      lines.push([r.file, pct(r.functions), pct(r.lines)].map(quote).join(','));
    });
  return `${lines.join('\n')}\n`;
}

function main() {
  const { total, files } = readSummary();
  const tested = testedNames();
  const rows = Object.entries(files).map(([file, m]) => ({
    file,
    lines: m.lines.pct,
    functions: m.functions.pct,
    branches: m.branches.pct,
    hasTestFile: tested.has(path.basename(file, '.js')),
  }));

  const out = [];
  out.push('## Unit test coverage report', '');
  out.push(
    `**Overall:** lines ${pct(total.lines.pct)}, statements ${pct(total.statements.pct)}, functions ${pct(total.functions.pct)}, branches ${pct(total.branches.pct)}`,
    '',
  );

  // Folder summary (lines covered / lines total per folder)
  const folders = {};
  Object.entries(files).forEach(([file, m]) => {
    const key = folderOf(file);
    folders[key] = folders[key] || { covered: 0, total: 0, files: 0, noTests: 0 };
    folders[key].covered += m.lines.covered;
    folders[key].total += m.lines.total;
    folders[key].files += 1;
    if (m.lines.covered === 0) folders[key].noTests += 1;
  });
  out.push('| Folder | Files | Files with 0% coverage | Line coverage |', '|---|---:|---:|---:|');
  Object.entries(folders)
    .sort(([a], [b]) => a.localeCompare(b))
    .forEach(([folder, f]) => {
      const p = f.total ? (f.covered / f.total) * 100 : 100;
      out.push(`| \`${folder}\` | ${f.files} | ${f.noTests} | ${pct(p)} |`);
    });
  out.push('');

  // Pull request section
  const pr = changedFiles();
  const failures = [];
  if (pr) {
    out.push(`### Source files changed in this PR (compared with \`${BASE_REF}\`)`, '');
    if (pr.changed.length === 0) {
      out.push('No source files changed.', '');
    } else {
      out.push(
        '| File | New file | Functions covered | Lines covered | Has a test file |',
        '|---|:---:|---:|---:|:---:|',
      );
      pr.changed.forEach((file) => {
        const row = rows.find((r) => r.file === file);
        const isNew = pr.added.has(file);
        const functions = row ? row.functions : 0;
        if (isNew && isChecked(file) && functions < MIN_NEW_FILE_COVERAGE) {
          failures.push({ file, functions });
        }
        out.push(
          `| \`${file}\` | ${isNew ? 'yes' : ''} | ${row ? pct(functions) : 'not measured'} | ${row ? pct(row.lines) : 'not measured'} | ${row && row.hasTestFile ? 'yes' : 'no'} |`,
        );
      });
      out.push('');
    }
    if (failures.length) {
      out.push(
        `**Failed:** new files in ${CHECKED_FOLDERS.map((d) => `\`${d}\``).join(', ')} need at least ${MIN_NEW_FILE_COVERAGE}% of their functions covered by tests:`,
        '',
      );
      failures.forEach((f) => out.push(`- \`${f.file}\`: ${pct(f.functions)}`));
      out.push('');
    }
  }

  // The spreadsheet: files with no test file of their own. Line coverage alone is misleading here,
  // because route tests load most controllers and mark their top-level lines as covered.
  const checkedRows = rows
    .filter((r) => isChecked(r.file))
    .sort((a, b) => a.lines - b.lines || a.file.localeCompare(b.file));
  const untested = checkedRows
    .filter((r) => !r.hasTestFile)
    .sort((a, b) => a.functions - b.functions || a.file.localeCompare(b.file));
  out.push(
    `<details><summary>Files without their own test file (${untested.length} of ${checkedRows.length} in checked folders)</summary>`,
    '',
    '| File | Functions covered | Lines covered |',
    '|---|---:|---:|',
  );
  untested.forEach((r) => out.push(`| \`${r.file}\` | ${pct(r.functions)} | ${pct(r.lines)} |`));
  out.push('', '</details>', '');
  out.push(
    '<details><summary>All files in checked folders, lowest coverage first</summary>',
    '',
    '| File | Lines | Functions | Branches | Has a test file |',
    '|---|---:|---:|---:|:---:|',
  );
  checkedRows.forEach((r) =>
    out.push(
      `| \`${r.file}\` | ${pct(r.lines)} | ${pct(r.functions)} | ${pct(r.branches)} | ${r.hasTestFile ? 'yes' : 'no'} |`,
    ),
  );
  out.push('', '</details>', '');

  // A file still needs tests if it has no test file of its own and is not already tested elsewhere
  // to the same bar new files must meet, so nobody redoes tests that already exist.
  const stillNeeded = untested.filter((r) => r.functions < MIN_NEW_FILE_COVERAGE);
  fs.writeFileSync(CSV_FILE, buildCsv(stillNeeded));
  out.splice(
    2,
    0,
    `**Files that still need tests:** ${stillNeeded.length} of ${checkedRows.length} in checked folders (no test file of their own and under ${MIN_NEW_FILE_COVERAGE}% of functions covered). The list for the unit test spreadsheet is \`${toPosix(path.relative(ROOT, CSV_FILE))}\` in the backend-coverage-report artifact.`,
    '',
  );

  const markdown = out.join('\n');
  fs.writeFileSync(REPORT_FILE, markdown);
  if (process.env.GITHUB_STEP_SUMMARY)
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);

  console.log(
    `Coverage report written to ${toPosix(path.relative(ROOT, REPORT_FILE))}: ${stillNeeded.length} of ${checkedRows.length} files in checked folders still need tests (list: ${toPosix(path.relative(ROOT, CSV_FILE))}).`,
  );
  if (failures.length) {
    failures.forEach((f) =>
      console.error(`New file without enough tests: ${f.file} (${pct(f.functions)} of functions)`),
    );
    process.exit(1);
  }
}

main();
