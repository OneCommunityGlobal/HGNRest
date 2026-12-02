#!/usr/bin/env node
/*
 * Builds the unit test coverage report from Jest's coverage-summary.json, so the
 * "which files have tests" spreadsheet is generated on every CI run instead of by hand.
 *
 * Output:
 *  - coverage/test-coverage-report.md (uploaded as an artifact)
 *  - the same Markdown in the GitHub Actions job summary when GITHUB_STEP_SUMMARY is set
 *  - coverage/unit-test-tracker.md, the body of the "Unit test tracker" issue that CI keeps
 *    up to date after every merge to development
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
const TRACKER_FILE = path.join(COVERAGE_DIR, 'unit-test-tracker.md');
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

// Base names of every test file in src, e.g. "projectCostController"
function testedNames() {
  const names = new Set();
  const walk = (dir) => {
    fs.readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
      if (entry.name === 'node_modules') return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (TEST_FILE.test(entry.name)) names.add(entry.name.replace(TEST_FILE, ''));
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

// Body of the "Unit test tracker" GitHub issue, rewritten by CI after every merge to development.
// It replaces the manual spreadsheet: files leave the list on their own once they get a test file.
function buildTracker(untested, checkedCount, total) {
  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SHA } = process.env;
  const runLink =
    GITHUB_RUN_ID && GITHUB_REPOSITORY
      ? ` by [this CI run](${GITHUB_SERVER_URL || 'https://github.com'}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID})`
      : '';
  const commit = GITHUB_SHA ? ` at commit ${GITHUB_SHA.slice(0, 7)}` : '';
  const done = checkedCount - untested.length;
  const lines = [
    `_Updated automatically${runLink}${commit} on ${new Date().toISOString().slice(0, 10)}. Don't edit this text by hand: the next merge to development overwrites it. Use comments instead._`,
    '',
    '### How to use this list',
    '1. Pick a file below and comment "Taking `<file path>`" so nobody else starts the same one.',
    '2. Write unit tests in a test file named after it, for example `__tests__/<fileName>.test.js`.',
    '3. When your PR merges into development, the file drops off this list on its own.',
    '',
    `**Progress:** ${done} of ${checkedCount} files in ${CHECKED_FOLDERS.map((d) => `\`${d}\``).join(', ')} are tested (their own test file, or at least ${MIN_NEW_FILE_COVERAGE}% of their functions covered). **${untested.length} left.**`,
    `**Overall coverage:** lines ${pct(total.lines.pct)}, functions ${pct(total.functions.pct)}, branches ${pct(total.branches.pct)}.`,
    '',
    'New files in these folders already need tests before they can merge (the "Unit Tests and Coverage" check), so this list only gets shorter.',
    '',
  ];
  CHECKED_FOLDERS.forEach((dir) => {
    const inDir = untested
      .filter((r) => r.file.startsWith(`${dir}/`))
      .sort((a, b) => a.file.localeCompare(b.file));
    if (!inDir.length) return;
    lines.push(`### \`${dir}\` (${inDir.length} left)`, '');
    inDir.forEach((r) =>
      lines.push(
        `- \`${r.file.slice(dir.length + 1)}\` (${pct(r.functions)} of functions covered)`,
      ),
    );
    lines.push('');
  });
  return lines.join('\n');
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

  const markdown = out.join('\n');
  fs.writeFileSync(REPORT_FILE, markdown);
  // A file is done for the tracker if it has its own test file or is already tested elsewhere
  // to the same bar new files must meet, so nobody redoes tests that already exist.
  const stillNeeded = untested.filter((r) => r.functions < MIN_NEW_FILE_COVERAGE);
  fs.writeFileSync(TRACKER_FILE, buildTracker(stillNeeded, checkedRows.length, total));
  if (process.env.GITHUB_STEP_SUMMARY)
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);

  console.log(
    `Coverage report written to ${toPosix(path.relative(ROOT, REPORT_FILE))}: ${untested.length} of ${checkedRows.length} files in checked folders have no test file of their own.`,
  );
  if (failures.length) {
    failures.forEach((f) =>
      console.error(`New file without enough tests: ${f.file} (${pct(f.functions)} of functions)`),
    );
    process.exit(1);
  }
}

main();
