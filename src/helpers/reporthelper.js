/* eslint-disable max-lines-per-function */
/* eslint-disable quotes */
const moment = require('moment-timezone');
const userProfile = require('../models/userProfile');
const { getFinalWeekIndex } = require('../utilities/finalWeekIndex');

const ISO_DATE_LENGTH = 10;

/**
 *
 * @param {*} dateOfWork
 * @param {*} pstEnd
 * @returns The absolute value of the difference in weeks between the two input dates.
 */
const absoluteDifferenceInWeeks = (dateOfWork, pstEnd) => {
  // Align BOTH sides to America/Los_Angeles so week boundaries match the UI tabs
  const dowLA = moment(dateOfWork).tz('America/Los_Angeles').endOf('week');
  const pstEndLA = moment(pstEnd).tz('America/Los_Angeles').endOf('week');
  return Math.abs(dowLA.diff(pstEndLA, 'weeks'));
};

const BIO_MIN_TANGIBLE_HOURS = 80;
const BIO_MIN_VALID_SUMMARIES = 8;

const isQualifiedForBio = (summary) => {
  if (!summary) return false;

  // weeklySummariesCount can arrive as a string from the report payload.
  const tangibleHrs = Number(summary.totalTangibleHrs);
  const validSummaries = Number(summary.weeklySummariesCount);

  return (
    tangibleHrs >= BIO_MIN_TANGIBLE_HOURS &&
    validSummaries >= BIO_MIN_VALID_SUMMARIES &&
    summary.bioPosted !== 'posted'
  );
};

const reporthelper = function () {
  /**
   * Get an array of objects, each containing selected fields from
   * the userProfile collection relative to the weekly summaries.
   *
   * @param {integer} startWeekIndex The start week index, eg. 0 for this week.
   * @param {integer} endWeekIndex The end week index, eg. 1 for last week.
   */
  const weeklySummaries = async (startWeekIndex, endWeekIndex) => {
    const pstStart = moment()
      .tz('America/Los_Angeles')
      .startOf('week')
      .subtract(startWeekIndex, 'week')
      .toDate();
    const pstEnd = moment()
      .tz('America/Los_Angeles')
      .endOf('week')
      .subtract(endWeekIndex, 'week')
      .toDate();

    const pstStartStr = moment(pstStart).tz('America/Los_Angeles').format('YYYY-MM-DD');
    const pstEndStr = moment(pstEnd).tz('America/Los_Angeles').format('YYYY-MM-DD');

    // Badge earnedDate values are stored as an array of date strings.
    // Build the valid date strings for the requested week so each earned
    // date can be checked individually.
    const badgeEarnedDatesInRange = [];
    const badgeDateCursor = moment(pstStart).tz('America/Los_Angeles').startOf('day');
    const badgeDateEnd = moment(pstEnd).tz('America/Los_Angeles').startOf('day');

    while (badgeDateCursor.isSameOrBefore(badgeDateEnd, 'day')) {
      // Both padded and unpadded days exist in saved badge histories.
      badgeEarnedDatesInRange.push(
        badgeDateCursor.format('MMM-DD-YY'),
        badgeDateCursor.format('MMM-D-YY'),
        badgeDateCursor.format('YYYY-MM-DD'),
      );
      badgeDateCursor.add(1, 'day');
    }

    const results = await userProfile.aggregate([
      {
        // Active users, plus users who left during the requested weeks so
        // their final week can still be reported. Paused users are
        // excluded because they are expected to return.
        $match: {
          $or: [
            { isActive: true },
            {
              isActive: false,
              inactiveReason: { $ne: 'Paused' },
              endDate: { $gte: pstStart, $lte: pstEnd },
            },
          ],
        },
      },
      {
        $lookup: {
          from: 'timeEntries',
          localField: '_id',
          foreignField: 'personId',
          as: 'timeEntries',
        },
      },
      {
        $set: { totalTangibleHrs: { $objectToArray: '$hoursByCategory' } },
      },
      {
        $project: {
          timeEntries: {
            $filter: {
              input: '$timeEntries',
              as: 'timeEntry',
              cond: {
                $and: [
                  { $gte: ['$$timeEntry.dateOfWork', pstStartStr] },
                  { $lte: ['$$timeEntry.dateOfWork', pstEndStr] },
                ],
              },
            },
          },
          isActive: 1,
          firstName: 1,
          lastName: 1,
          role: 1,
          email: 1,
          mediaUrl: 1,
          createdDate: 1,
          endDate: 1,
          weeklycommittedHours: 1,
          weeklycommittedHoursHistory: 1,
          weeklySummaryNotReq: 1,
          weeklySummaryOption: 1,
          adminLinks: 1,
          filterColor: {
            $cond: {
              if: { $isArray: '$filterColor' },
              then: '$filterColor',
              else: {
                $cond: {
                  if: { $eq: [{ $type: '$filterColor' }, 'string'] },
                  then: ['$filterColor'],
                  else: [],
                },
              },
            },
          },
          bioPosted: 1,
          toggleTrophyIcon: 1,
          // Aggregations bypass Mongoose defaults, so legacy profiles may not
          // have startDate even though the model defaults it to createdDate.
          startDate: { $ifNull: ['$startDate', '$createdDate'] },
          trophyFollowedUp: 1,
          badgeCollection: {
            $filter: {
              input: '$badgeCollection',
              as: 'badge',
              cond: {
                $or: [
                  {
                    $anyElementTrue: {
                      $map: {
                        input: {
                          $cond: [{ $isArray: '$$badge.earnedDate' }, '$$badge.earnedDate', []],
                        },
                        as: 'earnedDate',
                        in: {
                          $or: [
                            { $in: ['$$earnedDate', badgeEarnedDatesInRange] },
                            {
                              $let: {
                                vars: {
                                  earnedTimestamp: {
                                    $convert: {
                                      input: '$$earnedDate',
                                      to: 'date',
                                      onError: null,
                                      onNull: null,
                                    },
                                  },
                                },
                                in: {
                                  $and: [
                                    // Only timestamps use instant comparisons. Date-only values
                                    // above must retain their day instead of being parsed as UTC midnight.
                                    {
                                      $cond: [
                                        { $eq: [{ $type: '$$earnedDate' }, 'string'] },
                                        {
                                          $eq: [
                                            { $substrCP: ['$$earnedDate', ISO_DATE_LENGTH, 1] },
                                            'T',
                                          ],
                                        },
                                        false,
                                      ],
                                    },
                                    { $gte: ['$$earnedTimestamp', pstStart] },
                                    { $lte: ['$$earnedTimestamp', pstEnd] },
                                  ],
                                },
                              },
                            },
                          ],
                        },
                      },
                    },
                  },
                  {
                    $and: [
                      {
                        $gte: ['$$badge.lastModified', pstStart],
                      },
                      {
                        $lte: ['$$badge.lastModified', pstEnd],
                      },
                    ],
                  },
                ],
              },
            },
          },
          teamCode: {
            $ifNull: ['$teamCode', ''],
          },
          teamCodeWarning: {
            $ifNull: ['$teamCodeWarning', false],
          },
          timeOffFrom: {
            $ifNull: ['$timeOffFrom', null],
          },
          timeOffTill: {
            $ifNull: ['$timeOffTill', null],
          },
          // role:1 duplicate entry removed
          weeklySummaries: {
            $filter: {
              input: '$weeklySummaries',
              as: 'ws',
              cond: {
                $and: [
                  {
                    $gte: ['$$ws.dueDate', pstStart],
                  },
                  {
                    $lte: ['$$ws.dueDate', pstEnd],
                  },
                ],
              },
            },
          },
          weeklySummariesCount: 1,
          isTangible: 1,
          totalTangibleHrs: { $sum: '$totalTangibleHrs.v' },
          daysInTeam: {
            $dateDiff: {
              startDate: '$createdDate',
              endDate: new Date(),
              unit: 'day',
              timezone: 'America/Los_Angeles',
            },
          },
        },
      },
    ]);

    // Logic too difficult to do using aggregation.
    results.forEach((result) => {
      // create Array(4) to hold totalSeconds for each week
      result.totalSeconds = [0, 0, 0, 0];
      result.totalTangibleSeconds = [0, 0, 0, 0];

      result.bioQualified = isQualifiedForBio(result);
      // Only users who have already left have a final week. Active users
      // may carry an endDate for a scheduled separation; ignore it.
      // Set before the early return below, so a user who logged no time in
      // their final week still gets an index.
      result.finalWeekIndex = result.isActive ? null : getFinalWeekIndex(result.endDate);

      if (!result.timeEntries || result.timeEntries.length === 0) return;
      const isSingleWeekRequest = startWeekIndex === endWeekIndex;
      result.timeEntries.forEach((entry) => {
        let index;

        if (isSingleWeekRequest) index = startWeekIndex;
        else {
          index =
            startWeekIndex === endWeekIndex
              ? 0
              : absoluteDifferenceInWeeks(entry.dateOfWork, pstEnd);
        }

        if (index >= 0 && index < 4) {
          result.totalSeconds[index] =
            (result.totalSeconds[index] || 0) + (entry.totalSeconds || 0);
          if (entry.isTangible) {
            result.totalTangibleSeconds[index] =
              (result.totalTangibleSeconds[index] || 0) + (entry.totalSeconds || 0);
          }
        }
      });

      result.totalSeconds = result.totalSeconds.map((seconds) =>
        seconds === 0 ? undefined : seconds,
      );
      result.totalTangibleSeconds = result.totalTangibleSeconds.map((seconds) =>
        seconds === 0 ? undefined : seconds,
      );

      delete result.timeEntries;
    });

    return results;
  };

  const getReportReceipents = () => {
    let mappedResults;
    userProfile.find({ getWeeklyReport: true }, { email: 1, _id: 0 }).then((results) => {
      mappedResults = results.map((ele) => ele.email);
      mappedResults.push('onecommunityglobal@gmail.com', 'onecommunityhospitality@gmail.com');
    });
    return mappedResults;
  };
  /**
   * Checks whether a date belongs to a specific week based on week index.
   *
   * @param {string} dueDate The date to check.
   * @param {integer} weekIndex An integer in the range 0 - 3, where 0 (this week),
   *                      1 (last week), 2 (the week before last) or 3 (three weeks ago).
   * @return {boolean} True if match, false otherwise.
   */
  const doesDateBelongToWeek = function (dueDate, weekIndex) {
    const pstStartOfWeek = moment()
      .tz('America/Los_Angeles')
      .startOf('week')
      .subtract(weekIndex, 'week');
    const pstEndOfWeek = moment()
      .tz('America/Los_Angeles')
      .endOf('week')
      .subtract(weekIndex, 'week');
    const fromDate = moment(pstStartOfWeek).toDate();
    const toDate = moment(pstEndOfWeek).toDate();
    return moment(dueDate).isBetween(fromDate, toDate, undefined, '[]');
  };

  /**
   * Get the week index relative to this week, eg. 0 (this week),
   * 1 (last week), 2 (the week before last) or 3 (three weeks ago).
   *
   * @param {string} dueDate The date to check.
   * @return {integer} The week index, -1 if no match.
   */
  const getTheWeek = function (dueDate) {
    if (doesDateBelongToWeek(dueDate, 0)) return 0;
    if (doesDateBelongToWeek(dueDate, 1)) return 1;
    if (doesDateBelongToWeek(dueDate, 2)) return 2;
    if (doesDateBelongToWeek(dueDate, 3)) return 3;
    return -1;
  };

  /**
   * This function will make sure the weeklySummaries' array
   * has its entries always in the right position based on the dueDate.
   * That means that:
   *  - the 1st entry should always have the dueDate for this week.
   *  - the 2nd entry should always have the dueDate for last week.
   *  - the 3rd entry should always have the dueDate for the week before last.
   *  - the 4th entry should always have the dueDate for three weeks ago.
   *
   * @param {Object} results An array of user objects with selected fields.
   * @return {Object} An array of user objects with properly sorted weeklySummaries by due date.
   */
  // refactor that handles any week index without hardcoded cases

  const formatSummaries = function (results) {
    return results.map((user) => {
      const { weeklySummaries: wS } = user;

      if (!Array.isArray(wS) || !wS.length || wS.length >= 3) return user;

      const wSummaries = [];
      wS.forEach((entry) => {
        const weekIndex = getTheWeek(entry.dueDate);
        if (weekIndex >= 0) {
          wSummaries[weekIndex] = { ...entry };
        }
      });

      return { ...user, weeklySummaries: wSummaries };
    });
  };

  return {
    weeklySummaries,
    formatSummaries,
    getReportReceipents,
  };
};

module.exports = reporthelper;
