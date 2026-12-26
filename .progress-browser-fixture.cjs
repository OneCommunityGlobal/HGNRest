const path = require('path');
const fs = require('fs');
const assert = require('assert/strict');
const { createRequire } = require('module');
const { randomBytes } = require('crypto');
process.env.JWT_SECRET = randomBytes(32).toString('hex');
const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { chromium } = require('playwright');
const classRouter = require('./src/routes/classAgreegraterRouter');
const studentRouter = require('./src/routes/studentReportRouter');
const verifyJWT = require('./src/utilities/jwtVerificationLogic');
const User = require('./src/models/userProfile');
const Group = require('./src/models/studentGroup');
const Member = require('./src/models/studentGroupMember');
const Task = require('./src/models/educationTask');
require('./src/models/atom');

const root = path.resolve(__dirname, '..');
const frontend = path.join(root, 'HighestGoodNetworkApp');
const evidence = path.join(root, 'P4-progress-over-time-evidence');
const requireFE = createRequire(path.join(frontend, 'package.json'));
const id = () => new mongoose.Types.ObjectId();
const educator = id();
const studentA = id();
const studentB = id();
const groupA = id();
const groupB = id();
const empty = id();
const lesson = id();
const date = value => new Date(value);

async function main() {
  let mongo, api, vite, browser;
  try {
    mongo = await MongoMemoryServer.create({ binary: { systemBinary: path.join(process.env.USERPROFILE, '.cache', 'mongodb-binaries', 'mongod-x64-win32-7.0.14.exe'), version: '7.0.14' } });
    await mongoose.connect(mongo.getUri(), { useNewUrlParser: true, useUnifiedTopology: true });
    await User.collection.insertMany([
      { _id: educator, firstName: 'Fixture', lastName: 'Educator', role: 'Educator', email: 'educator@example.com' },
      { _id: studentA, firstName: 'Fixture', lastName: 'Student A', role: 'Student', email: 'a@example.test' },
      { _id: studentB, firstName: 'Fixture', lastName: 'Student B', role: 'Student', email: 'b@example.test' },
    ]);
    await Group.collection.insertMany([
      { _id: groupA, educator_id: educator, name: 'Fixture Class A' },
      { _id: groupB, educator_id: educator, name: 'Fixture Class B' },
      { _id: empty, educator_id: educator, name: 'Fixture Empty Class' },
    ]);
    await Member.collection.insertMany([{ group_id: groupA, student_id: studentA }, { group_id: groupB, student_id: studentB }]);
    await Task.collection.insertMany([
      { studentId: studentA, status: 'graded', completedAt: date('2026-12-01T20:00:00Z'), gradeUpdatedAt: date('2026-12-02T20:00:00Z'), grade: 'B', marks: 7, maxMarks: 10 },
      { studentId: studentA, status: 'completed', completedAt: date('2026-12-13T20:00:00Z') },
      { studentId: studentA, status: 'graded', completedAt: date('2026-12-13T21:00:00Z'), gradeUpdatedAt: date('2026-12-14T20:00:00Z'), grade: 'A', marks: 9, maxMarks: 10 },
      { studentId: studentB, status: 'graded', completedAt: date('2026-12-01T20:00:00Z'), gradeUpdatedAt: date('2026-12-15T20:00:00Z'), grade: 'F', marks: 0, maxMarks: 10 },
    ].map(task => ({ name: 'Browser fixture task', lessonPlanId: lesson, type: 'read', ...task })));

    const app = express();
    app.use(cors());
    app.use(express.json());
    app.post('/api/bm/login', (req, res) => {
      if (req.body.email !== 'educator@example.com' || req.body.password !== 'FixturePass123!') return res.sendStatus(403);
      return res.json({ token: jwt.sign({ userid: String(educator), role: 'Educator', firstName: 'Fixture', access: { canAccessGEPortal: true }, expiryTimestamp: new Date(Date.now() + 3600000).toISOString() }, process.env.JWT_SECRET) });
    });
    app.use((req, res, next) => {
      const payload = verifyJWT(req.header('Authorization'), res);
      if (res.headersSent) return;
      req.user = { requestorId: payload.userid, role: payload.role };
      next();
    });
    app.use('/api/educator/reports', classRouter);
    app.use('/api/educator/report', studentRouter());
    api = await new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(server)); });
    console.log('Isolated report API listening');
    const apiRoot = `http://127.0.0.1:${api.address().port}`;

    const { createServer } = requireFE('vite');
    const react = requireFE('@vitejs/plugin-react');
    vite = await createServer({
      root: frontend, configFile: false, plugins: [(react.default || react)()],
      resolve: { alias: { '~': path.join(frontend, 'src'), '@': path.join(frontend, 'src') } },
      define: { 'process.env': JSON.stringify({ REACT_APP_APIENDPOINT: `${apiRoot}/api`, REACT_APP_API_URL: apiRoot, NODE_ENV: 'development' }) },
      server: { host: '127.0.0.1', port: 5198, strictPort: true, middlewareMode: false },
      optimizeDeps: { entries: ['.progress-browser-fixture.html'], include: ['react', 'react-dom/client', 'react-router-dom', 'react-redux', 'redux', 'redux-thunk', 'reactstrap', 'chart.js', 'react-chartjs-2', 'react/jsx-runtime', 'joi', 'axios', 'jwt-decode', 'chartjs-plugin-datalabels', 'lodash', 'prop-types', 'react-toastify', 'lucide-react'] },
      appType: 'custom',
    });
    // Serve the fixture entry when loading a direct protected route.
    vite.middlewares.use(async (req, res, next) => {
      if (req.url.startsWith('/educationportal')) {
        const template = fs.readFileSync(path.join(frontend, '.progress-browser-fixture.html'), 'utf8');
        res.setHeader('Content-Type', 'text/html');
        return res.end(await vite.transformIndexHtml(req.url, template));
      }
      next();
    });
    await vite.listen();
    console.log('Isolated frontend listening');
    browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--disable-dev-shm-usage'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
    page.on('pageerror', error => console.log('Browser error:', error.message));
    page.on('response', response => {
      if (response.url().includes('/api/')) console.log('Fixture response:', response.status(), new URL(response.url()).pathname);
    });
    await page.route('**/*', route => /^http:\/\/127\.0\.0\.1:/.test(route.request().url()) ? route.continue() : route.abort());
    await page.goto('http://127.0.0.1:5198/educationportal/reports', { timeout: 60000, waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: 'Log In To Good Education Portal' }).waitFor({ timeout: 60000 });
    await page.getByLabel('Email', { exact: true }).fill('educator@example.com');
    await page.getByLabel('Password', { exact: true }).fill('FixturePass123!');
    await page.getByRole('button', { name: 'Submit' }).click();
    await page.waitForTimeout(1500);
    console.log('After login:', page.url(), (await page.locator('body').innerText()).slice(0, 180));
    await page.getByRole('heading', { name: 'Progress Over Time' }).waitFor({ timeout: 30000 });
    const readChart = async (expectedTasks, expectedScores) => {
      await page.waitForFunction(({ expectedTasks, expectedScores }) => {
        const chart = window.fixtureChart.getChart(document.querySelector('canvas'));
        return chart && JSON.stringify(chart.data.datasets[0].data) === JSON.stringify(expectedTasks) && JSON.stringify(chart.data.datasets[1].data) === JSON.stringify(expectedScores);
      }, { expectedTasks, expectedScores }, { timeout: 30000 });
      await page.waitForTimeout(600);
    };
    fs.mkdirSync(evidence, { recursive: true });
    await readChart([2, 0, 2], [70, null, 45]);
    await page.screenshot({ path: path.join(evidence, '01-overview.png') });
    const point = await page.evaluate(() => {
      const canvas = document.querySelector('canvas');
      const bounds = canvas.getBoundingClientRect();
      const plotPoint = window.fixtureChart.getChart(canvas).getDatasetMeta(0).data[1];
      return { x: bounds.left + plotPoint.x, y: bounds.top + plotPoint.y };
    });
    await page.mouse.move(point.x, point.y);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(evidence, '06-missing-grade-tooltip.png') });
    console.log('Overview matches fixture: [2,0,2], [70,null,45]');
    await page.getByText('Class Performance', { exact: true }).click();
    await page.getByLabel('Select Class:').selectOption(String(groupA));
    await readChart([1, 0, 2], [70, null, 90]);
    await page.screenshot({ path: path.join(evidence, '02-class-performance.png') });
    await page.getByLabel('Select Class:').selectOption(String(groupB));
    await readChart([1, 0, 0], [null, null, 0]);
    await page.getByLabel('Select Class:').selectOption(String(empty));
    await page.getByText('No dated task completions or grades available.').waitFor();
    console.log('Class A/B switch and empty class verified');
    await page.getByText('Individual Student Report', { exact: true }).click();
    await page.getByLabel('Select Student:').selectOption(String(studentA));
    await readChart([1, 0, 2], [70, null, 90]);
    await page.getByLabel('Select Student:').selectOption(String(studentB));
    await readChart([1, 0, 0], [null, null, 0]);
    await page.screenshot({ path: path.join(evidence, '03-individual-student.png') });
    await page.evaluate(() => window.fixtureStore.dispatch({ type: 'SET_THEME', payload: true }));
    await page.waitForTimeout(600);
    const dark = await page.evaluate(() => window.fixtureChart.getChart(document.querySelector('canvas')).options.scales.x.ticks.color);
    assert.equal(dark, '#f1f5f9');
    await page.screenshot({ path: path.join(evidence, '04-dark-mode.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(600);
    const width = await page.locator('canvas').first().evaluate(canvas => canvas.getBoundingClientRect().width);
    assert(width > 0 && width < 390);
    await page.screenshot({ path: path.join(evidence, '05-mobile.png') });
    console.log('Student switch, zero score, dark mode and mobile chart verified');
  } finally {
    if (browser) await browser.close();
    if (vite) await vite.close();
    if (api) await new Promise(resolve => api.close(resolve));
    await mongoose.disconnect();
    if (mongo) await mongo.stop();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
