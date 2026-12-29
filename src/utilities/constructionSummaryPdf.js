/* global localStorage */
const fs = require('node:fs');
const { openLoggedInBrowser } = require('./playwrightUtil');

const CLOSED_SECTION_TITLES = '[data-pdf-section]:not(:has([data-pdf-content])) button';
// Two texts stay on the page when there is no data, so they don't count as loading:
// the empty Cost Breakdown (an aria-busy <output>) and "Viewing: Loading..."
const LOADING_SIGNS =
  '.weekly-project-summary-container :is(.spinner-border, .fa-spinner, [aria-busy="true"]:not(output), :text-matches("^ *Loading.*([.]{3}|…)")):visible';
const LOAD_TIMEOUT_MS = 120000;
// One export takes a minute or more, longer on a slow server
const EXPORT_TIMEOUT_MS = 1800000;

// The BM dashboard has its own login page, which only accepts the email in lowercase
const signInToBMDashboard = async (page) => {
  const { PUPPETEER_EMAIL, PUPPETEER_PASSWORD, REACT_FRONTEND_URL } = process.env;
  try {
    await page.goto(`${REACT_FRONTEND_URL}/bmdashboard/login`);
    await page.fill('#email', PUPPETEER_EMAIL.toLowerCase());
    await page.fill('#password', PUPPETEER_PASSWORD);
    const oldToken = await page.evaluate(() => localStorage.getItem('token'));
    await page.press('#password', 'Enter');
    // Signed in once the app has saved a new token
    await page.waitForFunction((token) => localStorage.getItem('token') !== token, oldToken);
  } catch (err) {
    // First line only, the rest can contain the typed password
    throw new Error(`BM dashboard sign-in failed: ${err.message.split('\n')[0]}`);
  }
};

const openSummaryPage = async (page) => {
  await page.goto(`${process.env.REACT_FRONTEND_URL}/bmdashboard/totalconstructionsummary`, {
    waitUntil: 'networkidle',
    timeout: LOAD_TIMEOUT_MS,
  });
  await page.waitForSelector('[data-pdf-section]');
  // Share PDF also opens closed sections, but it only waits 20 seconds for the charts,
  // so open them and wait here first
  await page.$$eval(CLOSED_SECTION_TITLES, (titles) => titles.forEach((title) => title.click()));
  await page
    .locator(LOADING_SIGNS)
    .first()
    .waitFor({ state: 'detached', timeout: LOAD_TIMEOUT_MS });
};

const sharePdf = async (page) => {
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: EXPORT_TIMEOUT_MS }),
    // Notices at the top of the page can cover the button, so no real mouse click
    page.locator('button', { hasText: 'Share PDF' }).dispatchEvent('click'),
  ]);
  const content = await fs.promises.readFile(await download.path());
  return { filename: download.suggestedFilename(), content };
};

/**
 * Opens the Total Construction Summary page and returns the file that its Share PDF
 * button downloads, so the emailed PDF is the same as the one from the page.
 */
const exportConstructionSummaryPdf = async () => {
  const { browser, page } = await openLoggedInBrowser();
  try {
    await signInToBMDashboard(page);
    await openSummaryPage(page);
    return await sharePdf(page);
  } finally {
    await browser.close();
  }
};

module.exports = { exportConstructionSummaryPdf };
