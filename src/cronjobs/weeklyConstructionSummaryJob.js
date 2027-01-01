const cron = require('node-cron');
const moment = require('moment-timezone');
const { MONITOR_CONTACT_CONFIG } = require('../config/monitorContactConfig');
const Run = require('../models/weeklyConstructionSummaryRun');
const { getRunKey } = require('../services/weeklyOrgSummary/periods');
const logger = require('../startup/logger');
const { exportConstructionSummaryPdf } = require('../utilities/constructionSummaryPdf');
const emailSender = require('../utilities/emailSender');

const TIMEZONE = 'America/Los_Angeles';
// Sunday 3 AM. The tries at 5 and 7 AM only send if the earlier ones failed
const SCHEDULE = '0 3,5,7 * * 0';
const ONE_HOUR_MS = 3600000;
const DATE_FORMAT = 'MMMM D, YYYY';
const DUPLICATE_KEY = 11000;

// Returns false when the week is already sent or another server is sending it
const claimWeek = async (weekStart, now) => {
  const anHourAgo = new Date(now - ONE_HOUR_MS);
  try {
    // Adds the record for this week, or takes over a try that broke off (server restart)
    await Run.updateOne(
      { _id: weekStart, sentAt: null, startedAt: { $lt: anHourAgo } },
      { startedAt: now },
      { upsert: true },
    );
    return true;
  } catch (err) {
    if (err.code === DUPLICATE_KEY) return false;
    throw err;
  }
};

const emailSummary = async (weekStart) => {
  const weekEnd = moment(weekStart).endOf('week');
  const week = `${moment(weekStart).format(DATE_FORMAT)} - ${weekEnd.format(DATE_FORMAT)}`;
  const pdf = await exportConstructionSummaryPdf();
  const result = await emailSender(
    MONITOR_CONTACT_CONFIG.EMAIL,
    `Total Construction Summary for ${week}`,
    `<p>Please find attached the Total Construction Summary for ${week}.</p>`,
    [{ ...pdf, contentType: 'application/pdf' }],
  );
  // emailSender doesn't fail when email sending is switched off
  if (String(result).startsWith('EMAIL_SENDING_DISABLED')) throw new Error(result);
};

const sendWeeklyConstructionSummary = async (now = new Date()) => {
  const weekStart = getRunKey(now, TIMEZONE);
  if (!(await claimWeek(weekStart, now))) return;

  try {
    await emailSummary(weekStart);
    await Run.updateOne({ _id: weekStart }, { sentAt: new Date() });
  } catch (err) {
    // Lets the next try send this week
    await Run.deleteOne({ _id: weekStart });
    throw err;
  }
};

const startWeeklyConstructionSummaryJob = () => {
  // Off by default, so test servers and local copies don't send it
  if (process.env.WEEKLY_CONSTRUCTION_SUMMARY_EMAIL_ENABLED !== 'true') return;

  cron.schedule(
    SCHEDULE,
    async () => {
      try {
        await sendWeeklyConstructionSummary();
      } catch (err) {
        logger.logException(err, 'Weekly Construction Summary email');
      }
    },
    { timezone: TIMEZONE },
  );
};

module.exports = { sendWeeklyConstructionSummary, startWeeklyConstructionSummaryJob };
