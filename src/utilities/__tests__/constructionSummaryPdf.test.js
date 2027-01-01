jest.mock('../playwrightUtil', () => ({ openLoggedInBrowser: jest.fn() }));

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openLoggedInBrowser } = require('../playwrightUtil');
const { exportConstructionSummaryPdf } = require('../constructionSummaryPdf');

const PDF_FOLDER = fs.mkdtempSync(path.join(os.tmpdir(), 'construction-summary-'));
const PDF_PATH = path.join(PDF_FOLDER, 'download');

let steps;

// Fake page that writes down each step in order
const openFakePage = ({
  canTypePassword = true,
  signInWorks = true,
  finishesLoading = true,
  downloads = true,
} = {}) => {
  steps = [];
  let token = 'HGN sign-in';
  global.localStorage = { getItem: () => token };
  const page = {
    goto: async (url) => steps.push(`go to ${url}`),
    fill: async (selector, value) => {
      // Like the real browser tool, which adds the typed text to its error
      if (selector === '#password' && !canTypePassword) {
        throw new Error(`page.fill: Timeout\n  fill("${value}")`);
      }
      steps.push(`fill ${selector} with ${value}`);
    },
    press: async () => {
      steps.push('submit');
      if (signInWorks) token = 'BM sign-in';
    },
    evaluate: async (inPage) => inPage(),
    waitForFunction: async (inPage, arg) => {
      if (!inPage(arg)) throw new Error('Timeout');
    },
    waitForSelector: async () => {},
    $$eval: async (selector, inPage) =>
      inPage([{ click: () => steps.push('open the closed section') }]),
    locator: (selector, { hasText } = {}) => ({
      first: () => ({
        waitFor: async ({ state }) => {
          if (!finishesLoading) throw new Error('Still loading');
          steps.push(`loading signs ${state}`);
        },
      }),
      dispatchEvent: async (type) => steps.push(`${type} ${hasText}`),
    }),
    waitForEvent: async (event, { timeout }) => {
      if (!downloads) throw new Error(`No ${event}`);
      steps.push(`wait up to ${timeout / 60000} minutes for the ${event}`);
      return { suggestedFilename: () => 'summary.pdf', path: async () => PDF_PATH };
    },
  };
  const browser = { close: jest.fn() };
  openLoggedInBrowser.mockResolvedValue({ browser, page });
  return browser;
};

describe('exportConstructionSummaryPdf', () => {
  beforeAll(() => fs.writeFileSync(PDF_PATH, '%PDF-1.3'));

  afterAll(() => {
    fs.rmSync(PDF_FOLDER, { recursive: true });
    delete global.localStorage;
  });

  beforeEach(() => {
    process.env.PUPPETEER_EMAIL = 'Render@x.org';
    process.env.PUPPETEER_PASSWORD = 'secret';
    process.env.REACT_FRONTEND_URL = 'https://app.example.org';
  });

  it('returns the file that Share PDF downloads', async () => {
    openFakePage();

    const pdf = await exportConstructionSummaryPdf();

    expect(pdf).toEqual({ filename: 'summary.pdf', content: Buffer.from('%PDF-1.3') });
  });

  it('signs in to the BM dashboard, opens every section and waits before it clicks Share PDF', async () => {
    openFakePage();

    await exportConstructionSummaryPdf();

    expect(steps).toEqual([
      'go to https://app.example.org/bmdashboard/login',
      'fill #email with render@x.org',
      'fill #password with secret',
      'submit',
      'go to https://app.example.org/bmdashboard/totalconstructionsummary',
      'open the closed section',
      'loading signs detached',
      'wait up to 30 minutes for the download',
      'click Share PDF',
    ]);
  });

  it('closes the browser when it is done', async () => {
    const browser = openFakePage();

    await exportConstructionSummaryPdf();

    expect(browser.close).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'the BM dashboard sign-in is refused',
      { signInWorks: false },
      /BM dashboard sign-in failed: Timeout/,
    ],
    ['a chart never finishes loading', { finishesLoading: false }, /Still loading/],
  ])('does not click Share PDF when %s', async (reason, pageState, message) => {
    const browser = openFakePage(pageState);

    await expect(exportConstructionSummaryPdf()).rejects.toThrow(message);

    expect(steps).not.toContain('click Share PDF');
    expect(browser.close).toHaveBeenCalledTimes(1);
  });

  it('keeps the password out of the error text', async () => {
    openFakePage({ canTypePassword: false });

    const error = await exportConstructionSummaryPdf().catch((err) => err);

    expect(error.message).toBe('BM dashboard sign-in failed: page.fill: Timeout');
  });

  it('fails and closes the browser when no file is downloaded', async () => {
    const browser = openFakePage({ downloads: false });

    await expect(exportConstructionSummaryPdf()).rejects.toThrow('No download');

    expect(browser.close).toHaveBeenCalledTimes(1);
  });
});
