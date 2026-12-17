/* eslint-disable no-console */
const { openLoggedInBrowser } = require('./playwrightUtil');

const READY_SELECTOR = '[data-org-summary-ready="true"]';
const READY_TIMEOUT_MS = 90000;

const buildReportUrl = (baseUrl, period) => {
  const query = new URLSearchParams({
    comparison: period.comparison,
    from: period.from,
    to: period.to,
    compareFrom: period.compareFrom,
    compareTo: period.compareTo,
  });
  return `${baseUrl}/totalorgsummary?${query.toString()}`;
};

const PDF_HEIGHT_PADDING_PX = 40;
// The weekly email attaches this PDF, so it has to stay small enough to send every week.
const BYTES_PER_MB = 1048576;
const PDF_SIZE_BUDGET_MB = 5;
const PDF_SIZE_BUDGET_BYTES = PDF_SIZE_BUDGET_MB * BYTES_PER_MB;
// Keep images at 2x their on-screen size so they stay sharp when zoomed.
const IMAGE_MAX_DENSITY = 2;

/**
 * Runs in the browser. Chrome embeds every <img> at its full natural size, so a
 * 1200px profile photo shown as a 30px avatar costs hundreds of KB per row.
 * Redraw oversized same-origin/data images at IMAGE_MAX_DENSITY x their rendered
 * size before printing. Cross-origin images (e.g. map tiles) can't be read back
 * from a canvas and are left as they are.
 */
const shrinkOversizedImages = async (maxDensity) => {
  // eslint-disable-next-line no-undef
  const images = Array.from(document.images);
  await Promise.all(images.map((img) => (img.decode ? img.decode().catch(() => {}) : null)));
  let shrunk = 0;
  images.forEach((img) => {
    const rect = img.getBoundingClientRect();
    const targetWidth = Math.ceil(rect.width * maxDensity);
    const targetHeight = Math.ceil(rect.height * maxDensity);
    if (!targetWidth || !targetHeight) return;
    if (img.naturalWidth <= targetWidth && img.naturalHeight <= targetHeight) return;
    try {
      // eslint-disable-next-line no-undef
      const canvas = document.createElement('canvas');
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      canvas.getContext('2d').drawImage(img, 0, 0, targetWidth, targetHeight);
      img.srcset = '';
      img.src = canvas.toDataURL('image/png');
      shrunk += 1;
    } catch (err) {
      // Tainted (cross-origin) canvas: keep the original image.
    }
  });
  return shrunk;
};

const renderOne = async (page, url, period) => {
  await page.goto(url, { waitUntil: 'networkidle' });
  try {
    await page.waitForSelector(READY_SELECTOR, { timeout: READY_TIMEOUT_MS });
  } catch (err) {
    throw new Error(`${period.label} report page never signalled ready (${READY_SELECTOR})`);
  }
  await page.emulateMedia({ media: 'screen' });
  await page.evaluate(shrinkOversizedImages, IMAGE_MAX_DENSITY);
  const height = await page.evaluate(
    // eslint-disable-next-line no-undef
    () => document.documentElement.scrollHeight,
  );
  const buffer = await page.pdf({
    width: '1920px',
    height: `${height + PDF_HEIGHT_PADDING_PX}px`,
    printBackground: true,
    pageRanges: '1',
  });
  if (buffer.length > PDF_SIZE_BUDGET_BYTES) {
    console.warn(
      `${period.label} org summary PDF is ${(buffer.length / BYTES_PER_MB).toFixed(1)} MB, ` +
        `over the ${PDF_SIZE_BUDGET_MB} MB email budget`,
    );
  }
  return { period, buffer };
};

/**
 * Renders one Total Org Summary PDF per report period using a single logged-in browser.
 * The page marks itself ready with data-org-summary-ready="true" once its data and charts
 * have loaded; without that marker the render fails instead of emailing a half-loaded report.
 */
const renderOrgSummaryPdfs = async (periods) => {
  const { REACT_FRONTEND_URL } = process.env;
  const { browser, page } = await openLoggedInBrowser();
  try {
    const pdfs = [];
    for (const period of periods) {
      // eslint-disable-next-line no-await-in-loop
      pdfs.push(await renderOne(page, buildReportUrl(REACT_FRONTEND_URL, period), period));
    }
    return pdfs;
  } finally {
    await browser.close();
  }
};

module.exports = {
  renderOrgSummaryPdfs,
  buildReportUrl,
  shrinkOversizedImages,
  READY_SELECTOR,
  PDF_SIZE_BUDGET_BYTES,
};
