jest.mock('node-cron', () => ({ schedule: jest.fn() }));
jest.mock('../../startup/logger', () => ({ logException: jest.fn() }));
jest.mock('../../utilities/constructionSummaryPdf', () => ({
  exportConstructionSummaryPdf: jest.fn(),
}));
jest.mock('../../utilities/emailSender', () => jest.fn());

const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const cron = require('node-cron');
const { MONITOR_CONTACT_CONFIG } = require('../../config/monitorContactConfig');
const Run = require('../../models/weeklyConstructionSummaryRun');
const logger = require('../../startup/logger');
const { exportConstructionSummaryPdf } = require('../../utilities/constructionSummaryPdf');
const emailSender = require('../../utilities/emailSender');
const {
  sendWeeklyConstructionSummary,
  startWeeklyConstructionSummaryJob,
} = require('../weeklyConstructionSummaryJob');

// Sunday, December 27, 2026, Pacific time
const THREE_AM = new Date('2026-12-27T11:00:00Z');
const FIVE_AM = new Date('2026-12-27T13:00:00Z');
const PDF = { filename: 'summary.pdf', content: Buffer.from('%PDF-1.3') };

let mongoServer;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri(), { useNewUrlParser: true, useUnifiedTopology: true });
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(async () => {
  jest.clearAllMocks();
  await Run.deleteMany({});
  exportConstructionSummaryPdf.mockResolvedValue(PDF);
  emailSender.mockResolvedValue('Emails processed successfully');
});

describe('sendWeeklyConstructionSummary', () => {
  it('emails the PDF for the week that just ended', async () => {
    await sendWeeklyConstructionSummary(THREE_AM);

    const week = 'December 20, 2026 - December 26, 2026';
    expect(emailSender).toHaveBeenCalledTimes(1);
    expect(emailSender).toHaveBeenCalledWith(
      MONITOR_CONTACT_CONFIG.EMAIL,
      `Total Construction Summary for ${week}`,
      `<p>Please find attached the Total Construction Summary for ${week}.</p>`,
      [{ ...PDF, contentType: 'application/pdf' }],
    );
  });

  it('sends a week only once', async () => {
    await sendWeeklyConstructionSummary(THREE_AM);
    await sendWeeklyConstructionSummary(FIVE_AM);

    expect(emailSender).toHaveBeenCalledTimes(1);
  });

  it('sends one email when two servers start at the same time', async () => {
    await Promise.all([
      sendWeeklyConstructionSummary(THREE_AM),
      sendWeeklyConstructionSummary(THREE_AM),
    ]);

    expect(emailSender).toHaveBeenCalledTimes(1);
  });

  it('sends the next week again', async () => {
    await sendWeeklyConstructionSummary(THREE_AM);
    await sendWeeklyConstructionSummary(new Date('2027-01-03T11:00:00Z'));

    expect(emailSender).toHaveBeenCalledTimes(2);
  });

  it('sends the week when an earlier try broke off', async () => {
    await Run.create({ _id: '2026-12-20', startedAt: THREE_AM });

    await sendWeeklyConstructionSummary(FIVE_AM);

    expect(emailSender).toHaveBeenCalledTimes(1);
  });

  it('does not start again while a try is still running', async () => {
    await Run.create({ _id: '2026-12-20', startedAt: new Date('2026-12-27T12:40:00Z') });

    await sendWeeklyConstructionSummary(FIVE_AM);

    expect(exportConstructionSummaryPdf).not.toHaveBeenCalled();
  });

  it('sends nothing when the export fails, and the next try sends it', async () => {
    exportConstructionSummaryPdf.mockRejectedValueOnce(new Error('No download'));

    await expect(sendWeeklyConstructionSummary(THREE_AM)).rejects.toThrow('No download');
    expect(emailSender).not.toHaveBeenCalled();

    await sendWeeklyConstructionSummary(THREE_AM);
    expect(emailSender).toHaveBeenCalledTimes(1);
  });

  it('tries the week again when the email could not be sent', async () => {
    emailSender.mockRejectedValueOnce(new Error('Email failed to send after retries'));

    await expect(sendWeeklyConstructionSummary(THREE_AM)).rejects.toThrow('Email failed to send');

    await sendWeeklyConstructionSummary(THREE_AM);
    expect(emailSender).toHaveBeenCalledTimes(2);
  });

  it('does not count a week as sent when email sending is switched off', async () => {
    emailSender.mockResolvedValueOnce('EMAIL_SENDING_DISABLED');

    await expect(sendWeeklyConstructionSummary(THREE_AM)).rejects.toThrow('EMAIL_SENDING_DISABLED');

    await sendWeeklyConstructionSummary(THREE_AM);
    expect(emailSender).toHaveBeenCalledTimes(2);
  });

  it('does not hide other database errors', async () => {
    jest.spyOn(Run, 'updateOne').mockRejectedValueOnce(new Error('No connection'));

    await expect(sendWeeklyConstructionSummary(THREE_AM)).rejects.toThrow('No connection');
    expect(exportConstructionSummaryPdf).not.toHaveBeenCalled();
  });
});

describe('startWeeklyConstructionSummaryJob', () => {
  afterEach(() => delete process.env.WEEKLY_CONSTRUCTION_SUMMARY_EMAIL_ENABLED);

  it('is off until the server switches it on', () => {
    startWeeklyConstructionSummaryJob();

    expect(cron.schedule).not.toHaveBeenCalled();
  });

  it('runs on Sunday at 3, 5 and 7 AM Pacific and logs a failed try', async () => {
    process.env.WEEKLY_CONSTRUCTION_SUMMARY_EMAIL_ENABLED = 'true';
    const error = new Error('No download');
    exportConstructionSummaryPdf.mockRejectedValueOnce(error);

    startWeeklyConstructionSummaryJob();

    const [schedule, run, options] = cron.schedule.mock.calls[0];
    expect(schedule).toBe('0 3,5,7 * * 0');
    expect(options).toEqual({ timezone: 'America/Los_Angeles' });
    await run();
    expect(logger.logException).toHaveBeenCalledWith(error, expect.any(String));
  });
});
