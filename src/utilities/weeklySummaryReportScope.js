const moment = require('moment-timezone');
const { COMPANY_TZ } = require('../constants/company');

/**
 * Shared rules for "which weekly summaries count" so the Weekly Summaries
 * Report and the Total Org Summary report agree on the numbers.
 */

/**
 * Users the Weekly Summaries Report lists for a period: everyone active,
 * plus users who left (not paused) during the period so their final week
 * still shows. Paused users are excluded because they are expected to return.
 *
 * @param {Date} periodStart Start of the period (inclusive).
 * @param {Date} periodEnd End of the period (inclusive).
 * @returns {object} A MongoDB $match filter for userProfiles.
 */
const getReportUserMatch = (periodStart, periodEnd) => ({
  $or: [
    { isActive: true },
    {
      isActive: false,
      inactiveReason: { $ne: 'Paused' },
      endDate: { $gte: periodStart, $lte: periodEnd },
    },
  ],
});

/**
 * Converts YYYY-MM-DD calendar dates into the full Pacific-time days they
 * describe: start of the first day to the last millisecond of the last day.
 * Using the company time zone (instead of a fixed UTC offset) keeps the range
 * correct on both sides of daylight saving time.
 *
 * @param {string} startDate YYYY-MM-DD
 * @param {string} endDate YYYY-MM-DD
 * @returns {{ start: Date, end: Date }}
 */
const getCompanyDayRange = (startDate, endDate) => ({
  start: moment.tz(startDate, 'YYYY-MM-DD', true, COMPANY_TZ).startOf('day').toDate(),
  end: moment.tz(endDate, 'YYYY-MM-DD', true, COMPANY_TZ).endOf('day').toDate(),
});

/**
 * Aggregation condition: a weekly summary entry has text and belongs to a
 * week (by dueDate) inside the period. This is the same entry the Weekly
 * Summaries Report shows for that week.
 *
 * @param {string} entryVar Aggregation variable for the entry, e.g. '$$summary'.
 * @param {Date} periodStart
 * @param {Date} periodEnd
 * @returns {object}
 */
const getSubmittedSummaryCondition = (entryVar, periodStart, periodEnd) => ({
  $and: [
    { $gte: [`${entryVar}.dueDate`, periodStart] },
    { $lte: [`${entryVar}.dueDate`, periodEnd] },
    { $gt: [{ $strLenCP: { $trim: { input: { $ifNull: [`${entryVar}.summary`, ''] } } } }, 0] },
  ],
});

module.exports = {
  getReportUserMatch,
  getCompanyDayRange,
  getSubmittedSummaryCondition,
};
