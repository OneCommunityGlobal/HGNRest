/* eslint-disable no-plusplus */
/* eslint-disable quotes */
/* eslint-disable no-use-before-define */
/* eslint-disable no-restricted-syntax */
/* eslint-disable guard-for-in */
/* eslint-disable no-unused-vars */
const moment = require('moment');
const MapLocation = require('../models/mapLocation');
const Team = require('../models/team');
const UserProfile = require('../models/userProfile');
const {
  getReportUserMatch,
  getCompanyDayRange,
  getSubmittedSummaryCondition,
} = require('../utilities/weeklySummaryReportScope');
const TimeEntries = require('../models/timeentry');
const Task = require('../models/task');
const Project = require('../models/project');

function calculateGrowthPercentage(current, prev) {
  // Handles undefined cases
  if (prev === undefined || prev === null || prev === 0) {
    return current === 0 ? 0 : 'No Comparison Data';
  }

  const percentage = (current - prev) / prev;
  return Math.round(percentage * 100) / 100;
}

/**
 * Validates date parameters for pie chart functions
 * @param {string|Date} startDate - Start date to validate
 * @param {string|Date} endDate - End date to validate
 * @param {string|Date} comparisonStartDate - Comparison start date (optional)
 * @param {string|Date} comparisonEndDate - Comparison end date (optional)
 * @returns {Object} - { isValid: boolean, error: string|null }
 */
function validateDateParameters(
  startDate,
  endDate,
  comparisonStartDate = null,
  comparisonEndDate = null,
) {
  // Check if dates are provided
  if (!startDate || !endDate) {
    return {
      isValid: false,
      error: 'Start date and end date are required',
    };
  }

  // Validate start date
  const startMoment = moment(startDate);
  if (!startMoment.isValid()) {
    return {
      isValid: false,
      error: `Invalid start date format: ${startDate}. Please use a valid date format (YYYY-MM-DD, ISO string, or Date object)`,
    };
  }

  // Validate end date
  const endMoment = moment(endDate);
  if (!endMoment.isValid()) {
    return {
      isValid: false,
      error: `Invalid end date format: ${endDate}. Please use a valid date format (YYYY-MM-DD, ISO string, or Date object)`,
    };
  }

  // Check if start date is after end date
  if (startMoment.isAfter(endMoment)) {
    return {
      isValid: false,
      error: `Start date (${startDate}) cannot be after end date (${endDate})`,
    };
  }

  // Validate comparison dates if provided
  if (comparisonStartDate && comparisonEndDate) {
    const comparisonStartMoment = moment(comparisonStartDate);
    if (!comparisonStartMoment.isValid()) {
      return {
        isValid: false,
        error: `Invalid comparison start date format: ${comparisonStartDate}. Please use a valid date format (YYYY-MM-DD, ISO string, or Date object)`,
      };
    }

    const comparisonEndMoment = moment(comparisonEndDate);
    if (!comparisonEndMoment.isValid()) {
      return {
        isValid: false,
        error: `Invalid comparison end date format: ${comparisonEndDate}. Please use a valid date format (YYYY-MM-DD, ISO string, or Date object)`,
      };
    }

    if (comparisonStartMoment.isAfter(comparisonEndMoment)) {
      return {
        isValid: false,
        error: `Comparison start date (${comparisonStartDate}) cannot be after comparison end date (${comparisonEndDate})`,
      };
    }
  } else if (comparisonStartDate || comparisonEndDate) {
    return {
      isValid: false,
      error: 'Both comparison start date and comparison end date must be provided together',
    };
  }

  return { isValid: true, error: null };
}

/** Count distinct volunteer countries, including profiles without map coordinates. */
async function getCountryCounts(manualLocations) {
  const historicalLocations =
    manualLocations ?? (await MapLocation.find({}, { 'location.country': 1 }).lean());
  const profiles = await UserProfile.find(
    {},
    {
      isActive: 1,
      'location.country': 1,
      'location.coords.lat': 1,
      'location.coords.lng': 1,
      'homeCountry.country': 1,
    },
  ).lean();

  const allTime = new Set();
  const active = new Set();

  const aliases = new Map([
    ['united states of america', 'united states'],
    ['usa', 'united states'],
    ['u.s.a.', 'united states'],
    ['uk', 'united kingdom'],
    ['reino unido', 'united kingdom'],
  ]);

  const normalizeCountry = (country) => {
    if (typeof country !== 'string') return '';

    const normalized = country.trim().replace(/\s+/g, ' ').toLowerCase();
    return aliases.get(normalized) || normalized;
  };

  profiles.forEach((profile) => {
    const countryKey =
      normalizeCountry(profile.location?.country) || normalizeCountry(profile.homeCountry?.country);

    if (!countryKey) return;

    allTime.add(countryKey);

    const { lat, lng } = profile.location?.coords || {};

    if (
      profile.isActive === true &&
      lat !== null &&
      lat !== undefined &&
      lng !== null &&
      lng !== undefined
    ) {
      active.add(countryKey);
    }
  });

  // Include historical contributors recorded before HGN data collection.
  historicalLocations.forEach((profile) => {
    const countryKey = normalizeCountry(profile.location?.country);

    if (countryKey) {
      allTime.add(countryKey);
    }
  });

  return {
    allTime: allTime.size,
    active: active.size,
    allTimeCountries: [...allTime].sort((a, b) => a.localeCompare(b)),
    activeCountries: [...active].sort((a, b) => a.localeCompare(b)),
  };
}

/** aggregates role distribution statistics
 * counts total number of volunteers that fall within each of the different roles
 * NOTE: This shows ALL active users regardless of createdDate to provide
 * a complete picture of current role distribution in the organization
 */
async function getRoleDistributionStats() {
  // Always match only active users, ignore date filters for role distribution
  // This ensures all current roles are displayed, not just recently created users.
  // Role distribution is a live snapshot, not a time-series metric, so comparison
  // periods do not apply here — always return a flat array of {_id: role, count}.
  const matchStage = { isActive: true };
  const result = await UserProfile.aggregate([
    { $match: matchStage },
    { $group: { _id: '$role', count: { $sum: 1 } } },
  ]);

  return result;
}

const overviewReportHelper = function () {
  /*
   * Get volunteers completed assigned hours.
   * aggregates the number of volunteers who met their weekly committed hours in the time periods provided
   */
  async function getVolunteersCompletedHours(
    startDate,
    endDate,
    comparisonStartDate,
    comparisonEndDate,
  ) {
    if (comparisonStartDate && comparisonEndDate) {
      const hoursStats = await UserProfile.aggregate([
        {
          $facet: {
            current: [
              {
                $match: {
                  isActive: true,
                },
              },
              {
                $lookup: {
                  from: 'timeEntries', // The collection to join
                  localField: '_id', // Field from the userProfile collection
                  foreignField: 'personId', // Field from the timeEntries collection
                  as: 'timeEntries', // The array field that will contain the joined documents
                },
              },
              {
                $unwind: {
                  path: '$timeEntries',
                  preserveNullAndEmptyArrays: true,
                },
              },
              {
                $match: {
                  $or: [
                    { timeEntries: { $exists: false } },
                    {
                      'timeEntries.dateOfWork': {
                        $gte: moment(startDate).format('YYYY-MM-DD'),
                        $lte: moment(endDate).format('YYYY-MM-DD'),
                      },
                    },
                  ],
                },
              },
              {
                $group: {
                  _id: '$_id',
                  personId: { $first: '$_id' },
                  totalSeconds: { $sum: { $ifNull: ['$timeEntries.totalSeconds', 0] } }, // Sum seconds from timeEntries, handle null as 0
                  weeklycommittedHours: { $first: `$weeklycommittedHours` }, // Include the weeklycommittedHours field
                },
              },
              {
                $project: {
                  totalHours: { $divide: ['$totalSeconds', 3600] }, // Convert seconds to hours
                  weeklycommittedHours: 1, // make sure we include it in the end result
                },
              },
              {
                $project: {
                  metCommitment: { $gte: ['$totalHours', '$weeklycommittedHours'] },
                },
              },
              {
                $match: {
                  metCommitment: true,
                },
              },
              {
                $count: 'metCommitment',
              },
            ],

            comparison: [
              {
                $match: {
                  isActive: true,
                },
              },
              {
                $lookup: {
                  from: 'timeEntries', // The collection to join
                  localField: '_id', // Field from the userProfile collection
                  foreignField: 'personId', // Field from the timeEntries collection
                  as: 'timeEntries', // The array field that will contain the joined documents
                },
              },
              {
                $unwind: {
                  path: '$timeEntries',
                  preserveNullAndEmptyArrays: false,
                },
              },
              {
                $match: {
                  $or: [
                    // { timeEntries: { $exists: false } },
                    {
                      'timeEntries.dateOfWork': {
                        $gte: moment(startDate).format('YYYY-MM-DD'),
                        $lte: moment(endDate).format('YYYY-MM-DD'),
                      },
                    },
                  ],
                },
              },
              {
                $group: {
                  _id: '$_id',
                  personId: { $first: '$_id' },
                  totalSeconds: { $sum: { $ifNull: ['$timeEntries.totalSeconds', 0] } }, // Sum seconds from timeEntries, handle null as 0
                  weeklycommittedHours: { $first: `$weeklycommittedHours` }, // Include the weeklycommittedHours field
                },
              },
              {
                $project: {
                  totalHours: { $divide: ['$totalSeconds', 3600] }, // Convert seconds to hours
                  weeklycommittedHours: 1, // make sure we include it in the end result
                },
              },
              {
                $project: {
                  metCommitment: { $gte: ['$totalHours', '$weeklycommittedHours'] },
                },
              },
              {
                $match: {
                  metCommitment: true,
                },
              },
              {
                $count: 'metCommitment',
              },
            ],
          },
        },
      ]);

      const data = {};
      data.current = hoursStats[0]?.current[0]?.metCommitment || 0;
      data.comparison = hoursStats[0]?.comparison[0]?.metCommitment || 0;
      data.percentage = calculateGrowthPercentage(data.current, data.comparison);

      return data;
    }

    const hoursStats = await UserProfile.aggregate([
      {
        $match: {
          isActive: true,
        },
      },
      {
        $lookup: {
          from: 'timeEntries', // The collection to join
          localField: '_id', // Field from the userProfile collection
          foreignField: 'personId', // Field from the timeEntries collection
          as: 'timeEntries', // The array field that will contain the joined documents
        },
      },
      {
        $unwind: {
          path: '$timeEntries',
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $match: {
          $or: [
            { timeEntries: { $exists: false } },
            {
              'timeEntries.dateOfWork': {
                $gte: moment(startDate).format('YYYY-MM-DD'),
                $lte: moment(endDate).format('YYYY-MM-DD'),
              },
            },
          ],
        },
      },
      {
        $group: {
          _id: '$_id',
          personId: { $first: '$_id' },
          totalSeconds: { $sum: { $ifNull: ['$timeEntries.totalSeconds', 0] } }, // Sum seconds from timeEntries, handle null as 0
          weeklycommittedHours: { $first: `$weeklycommittedHours` }, // Include the weeklycommittedHours field
        },
      },
      {
        $project: {
          totalHours: { $divide: ['$totalSeconds', 3600] }, // Convert seconds to hours
          weeklycommittedHours: 1, // make sure we include it in the end result
        },
      },
      {
        $project: {
          metCommitment: { $gte: ['$totalHours', '$weeklycommittedHours'] },
        },
      },
      {
        $match: {
          metCommitment: true,
        },
      },
      {
        $count: 'metCommitment',
      },
    ]);

    const data = {};
    data.current = hoursStats[0]?.metCommitment || 0;
    return data;
  }

  /**
   * Get volunteer trends by time.
   * Gets the total number of volunteer hours worked per month
   * For now it will be aggregated for the past year
   *
   * @param {Number} timeFrame - must be 1, 2, 3, 5, or 10
   * representing the number of years to cover or 0 to represent all-time.
   */
  async function getVolunteerTrends(timeFrame, offset, customStartDate, customEndDate) {
    const currentDate = moment();
    let startDate;
    let endDate;

    if (!customStartDate && !customEndDate) {
      switch (timeFrame) {
        case '0': {
          // 'All-time' option
          // use the date the oldest user was created
          const [oldestVolunteer] = await UserProfile.aggregate([
            {
              $sort: { createdDate: 1 },
            },
            {
              $limit: 1,
            },
            {
              $project: { createdDate: 1 },
            },
          ]);

          if (oldestVolunteer) {
            startDate = oldestVolunteer.createdDate;
          } else {
            // fallback: no users found, use earliest reasonable date
            startDate = new Date(0); // Unix epoch
          }
          // fallback: no createdDate found, use earliest reasonable date
          startDate = oldestVolunteer?.createdDate ?? new Date(0);
          break;
        }
        case '1':
          // 'This year' option
          startDate = currentDate.clone().startOf('year').toDate();
          break;
        case '2':
          // 'Last 2 years' option
          startDate = currentDate.clone().subtract(2, 'years').startOf('month').toDate();
          break;
        case '3':
          // 'Last 3 years' option
          startDate = currentDate.clone().subtract(3, 'years').startOf('month').toDate();
          break;
        case '5':
          // 'Last 5 years' option
          startDate = currentDate.clone().subtract(5, 'years').startOf('month').toDate();
          break;
        case '10':
          // 'Last 10 years' option
          startDate = currentDate.clone().subtract(10, 'years').startOf('month').toDate();
          break;
        default:
          throw new Error('invalid timeFrame');
      }
      endDate = currentDate.clone().endOf('month').toDate();
    } else {
      startDate = new Date(customStartDate);
      endDate = new Date(customEndDate);
    }

    let data;
    if (offset === 'week') {
      data = TimeEntries.aggregate([
        {
          $match: {
            createdDateTime: { $gte: startDate, $lte: endDate },
          },
        },
        {
          $project: {
            createdYear: { $year: '$createdDateTime' },
            createdWeek: { $week: '$createdDateTime' },
            totalSeconds: 1,
          },
        },
        {
          $group: {
            _id: {
              year: '$createdYear',
              week: '$createdWeek',
            },
            totalHours: { $sum: { $divide: ['$totalSeconds', 3600] } },
          },
        },
        {
          $project: {
            _id: 1,
            totalHours: { $round: ['$totalHours', 2] },
          },
        },
        {
          $sort: { '_id.year': 1, '_id.week': 1 },
        },
      ]);
    } else if (offset === 'month') {
      data = TimeEntries.aggregate([
        {
          $match: {
            createdDateTime: { $gte: startDate, $lte: endDate },
          },
        },
        {
          $project: {
            createdYear: { $year: '$createdDateTime' },
            createdMonth: { $month: '$createdDateTime' },
            totalSeconds: 1,
          },
        },
        {
          $group: {
            _id: {
              year: '$createdYear',
              month: '$createdMonth',
            },
            totalHours: { $sum: { $divide: ['$totalSeconds', 3600] } },
          },
        },
        {
          $project: {
            _id: 1,
            totalHours: { $round: ['$totalHours', 2] },
          },
        },
        {
          $sort: { '_id.year': 1, '_id.month': 1 },
        },
      ]);
    }

    return data;
  }

  /**
   * Get map location statistics
   * Group and count all volunteers  by their lattitude and longitude
   */
  async function getMapLocations() {
    return UserProfile.aggregate([
      {
        $match: {
          isActive: true,
          'location.coords.lat': { $ne: null },
          'location.coords.lng': { $ne: null },
        },
      },
      {
        $group: {
          _id: {
            lat: '$location.coords.lat',
            lng: '$location.coords.lng',
          },
          count: { $sum: 1 },
        },
      },
    ]);
  }

  /**
   * Get the total number of active teams
   * A team is considered active only if:
   * 1. The team is marked as isActive: true
   * 2. At least one team member has logged actual hours within the selected date range
   */
  async function getTotalActiveTeamCount(
    startDate,
    endDate,
    comparisonStartDate,
    comparisonEndDate,
  ) {
    // One definition of "active team", shared with Team Stats: an active team
    // (created by the end date) with at least 2 currently active members.
    // This keeps the Total Active Teams card equal to "N teams with 2+ active members".
    const ACTIVE_TEAM_MIN_MEMBERS = 2;
    const getActiveTeamCount = async (start, end) => {
      const { count } = await getTeamsWithActiveMembers(
        moment(end).endOf('day').toDate(),
        ACTIVE_TEAM_MIN_MEMBERS,
      );
      return count;
    };

    const current = await getActiveTeamCount(startDate, endDate);

    if (comparisonStartDate && comparisonEndDate) {
      const comparison = await getActiveTeamCount(comparisonStartDate, comparisonEndDate);
      return {
        current,
        comparison,
        percentage: calculateGrowthPercentage(current, comparison),
      };
    }

    return { current };
  }

  /**
   * Get the active users whose join anniversary (1, 2, 3... full years after
   * their createdDate) falls within the given dates.
   * @param {Date} isoStartDate
   * @param {Date} isoEndDate
   * @param {Date} [isoComparisonStartDate]
   * @param {Date} [isoComparisonEndDate]
   */
  async function getAnniversaries(
    isoStartDate,
    isoEndDate,
    isoComparisonStartDate,
    isoComparisonEndDate,
  ) {
    /**
     * The same moment, a number of years earlier.
     * Uses UTC, so the server's time zone never changes the result.
     * (In years without a Feb 29, Feb 29 joiners are listed on Feb 28.)
     * @param {Date} date
     * @param {Number} years
     * @returns {Date}
     */
    const yearsBefore = (date, years) => {
      const copy = new Date(date);
      copy.setUTCFullYear(copy.getUTCFullYear() - years);
      return copy;
    };

    // Earliest join date of an active user, so we know how many years to look back for anniversaries
    const firstUser = await UserProfile.findOne(
      { isActive: true, createdDate: { $type: 'date' } },
      { createdDate: 1 },
    )
      .sort({ createdDate: 1 })
      .lean();

    /**
     * Gets the active users who joined on the same days 1, 2, 3... years
     * before the given dates, i.e. whose anniversary falls within them.
     * @param {Date} startDate
     * @param {Date} endDate
     * @returns {Promise<Array<Object>>} Array of user objects
     */
    const getAnniversaryUsers = async (startDate, endDate) => {
      if (!firstUser) return [];
      // One date window per past year: the same days 1, 2, 3... years ago,
      // back to the year the earliest active user joined
      const yearsToCheck = endDate.getUTCFullYear() - firstUser.createdDate.getUTCFullYear();
      const sameDaysInPastYears = [];
      for (let years = 1; years <= yearsToCheck; years += 1) {
        sameDaysInPastYears.push({
          isActive: true,
          createdDate: {
            $gte: yearsBefore(startDate, years),
            $lte: yearsBefore(endDate, years),
          },
        });
      }

      // Nobody can have a full year yet (MongoDB rejects an empty $or)
      if (sameDaysInPastYears.length === 0) return [];

      return UserProfile.aggregate([
        // Each window is a small range on the { isActive, createdDate } index
        {
          $match: {
            $or: sameDaysInPastYears,
          },
        },
        {
          $project: {
            _id: 1,
            firstName: 1,
            lastName: 1,
            email: 1,
            createdDate: 1,
            profilePic: { $ifNull: ['$profilePic', null] },
          },
        },
      ]);
    };

    /**
     * Gets the active users whose 6-month anniversary falls within the given dates.
     * Unlike the 1+ year anniversaries above, this is a one-time milestone
     * (createdDate + 6 months), not a recurring yearly one. Matches the
     * Leaderboard's own definition of a 6-month anniversary
     * (src/utils/anniversaryPermissions.js on the frontend).
     *
     * This computes each user's anniversary date forward (createdDate + 6 months)
     * and filters in JS rather than querying backward (startDate/endDate - 6
     * months) in Mongo: setUTCMonth's day-of-month overflow when the destination
     * month is shorter (e.g. Aug 31 + 6 months lands on Mar 2 or 3, since Feb has
     * no 31st) is not reversible — subtracting 6 months from that same Mar date
     * lands back on Sep, not Aug 31 — so a backward query would silently miss or
     * misplace exactly the users whose join day doesn't exist 6 months later.
     * @param {Date} startDate
     * @param {Date} endDate
     * @returns {Promise<Array<Object>>} Array of user objects
     */
    const getSixMonthAnniversaryUsers = async (startDate, endDate) => {
      const activeUsers = await UserProfile.find(
        { isActive: true, createdDate: { $type: 'date' } },
        { firstName: 1, lastName: 1, email: 1, createdDate: 1, profilePic: 1 },
      ).lean();

      return activeUsers
        .filter((user) => {
          const anniversary = new Date(user.createdDate);
          anniversary.setUTCMonth(anniversary.getUTCMonth() + 6);
          return anniversary >= startDate && anniversary <= endDate;
        })
        .map((user) => ({ ...user, profilePic: user.profilePic ?? null }));
    };

    const [anniversaryUsers, sixMonthAnniversaryUsers] = await Promise.all([
      getAnniversaryUsers(isoStartDate, isoEndDate),
      getSixMonthAnniversaryUsers(isoStartDate, isoEndDate),
    ]);

    const response = {
      // Volunteers whose 6-month anniversary (a one-time milestone) falls in range
      '6Months': {
        users: sixMonthAnniversaryUsers,
      },
      // Everyone with 1, 2, 3... full years (the page shows them under "1 year")
      '1Year': {
        users: anniversaryUsers,
      },
    };

    // The comparison period uses the same rule
    if (isoComparisonStartDate && isoComparisonEndDate) {
      const [comparisonUsers, sixMonthComparisonUsers] = await Promise.all([
        getAnniversaryUsers(isoComparisonStartDate, isoComparisonEndDate),
        getSixMonthAnniversaryUsers(isoComparisonStartDate, isoComparisonEndDate),
      ]);
      response['1Year'].comparisonPercentage = calculateGrowthPercentage(
        anniversaryUsers.length,
        comparisonUsers.length,
      );
      response['6Months'].comparisonPercentage = calculateGrowthPercentage(
        sixMonthAnniversaryUsers.length,
        sixMonthComparisonUsers.length,
      );
    }

    return response;
  }

  /**
   * Get the data for Blue Square infringements between the two input dates.
   * @param {Date} isoStartDate
   * @param {Date} isoEndDate
   * @param {Date} isoComparisonStartDate
   * @param {Date} isoComparisonEndDate
   */
  async function getBlueSquareStats(
    isoStartDate,
    isoEndDate,
    isoComparisonStartDate,
    isoComparisonEndDate,
  ) {
    const getData = async (startDate, endDate) =>
      UserProfile.aggregate([
        {
          $unwind: {
            path: '$infringements',
          },
        },
        {
          $addFields: {
            'infringements.parsedDate': {
              $convert: {
                input: '$infringements.date',
                to: 'date',
                onError: null,
                onNull: null,
              },
            },
          },
        },
        {
          $match: {
            'infringements.parsedDate': {
              $ne: null,
              $gte: startDate,
              $lte: endDate,
            },
          },
        },
        {
          $addFields: {
            'infringements.reason': {
              $switch: {
                branches: [
                  {
                    // Matches when user is on vacation
                    case: {
                      $regexMatch: {
                        input: '$infringements.description',
                        regex: /request for time off/i,
                      },
                    },
                    then: 'vacationTime',
                  },
                  {
                    // Matches "not meeting weekly volunteer time commitment" AND "not submitting a weekly summary"
                    case: {
                      $and: [
                        {
                          $regexMatch: {
                            input: '$infringements.description',
                            regex: /not meeting weekly volunteer time commitment/i,
                          },
                        },
                        {
                          $regexMatch: {
                            input: '$infringements.description',
                            regex: /not submitting a weekly summary/i,
                          },
                        },
                      ],
                    },
                    then: 'missingHoursAndSummary',
                  },
                  {
                    // Matches "not meeting weekly volunteer time commitment" only
                    case: {
                      $regexMatch: {
                        input: '$infringements.description',
                        regex: /not meeting weekly volunteer time commitment/i,
                      },
                    },
                    then: 'missingHours',
                  },
                  {
                    // Matches "not submitting a weekly summary" only
                    case: {
                      $regexMatch: {
                        input: '$infringements.description',
                        regex: /not submitting a weekly summary/i,
                      },
                    },
                    then: 'missingSummary',
                  },
                ],
                default: 'other',
              },
            },
          },
        },
        {
          $group: {
            _id: '$infringements.reason',
            count: { $sum: 1 },
          },
        },
      ]);

    const getTotalBlueSquares = async (startDate, endDate) =>
      UserProfile.aggregate([
        {
          $unwind: {
            path: '$infringements',
          },
        },
        {
          $addFields: {
            'infringements.parsedDate': {
              $convert: {
                input: '$infringements.date',
                to: 'date',
                onError: null,
                onNull: null,
              },
            },
          },
        },
        {
          $match: {
            'infringements.parsedDate': {
              $ne: null,
              $gte: startDate,
              $lte: endDate,
            },
          },
        },
        {
          $count: 'totalBlueSquares',
        },
      ]);

    const currData = await getData(isoStartDate, isoEndDate);
    const currTotalBlueSquares = await getTotalBlueSquares(isoStartDate, isoEndDate);

    const formattedData = currData.reduce((accum, item) => {
      accum[item._id] = { count: item.count };
      return accum;
    }, {});

    const reasons = [
      'missingHours',
      'missingSummary',
      'missingHoursAndSummary',
      'vacationTime',
      'other',
    ];
    reasons.forEach((reason) => {
      if (!formattedData[reason]) {
        formattedData[reason] = { count: 0 };
      }
    });

    formattedData.totalBlueSquares = {
      count: currTotalBlueSquares?.[0]?.totalBlueSquares || 0,
    };

    if (isoComparisonStartDate && isoComparisonEndDate) {
      const comparisonTotalBlueSquares = await getTotalBlueSquares(
        isoComparisonStartDate,
        isoComparisonEndDate,
      );

      formattedData.totalBlueSquares.comparisonPercentage = calculateGrowthPercentage(
        currTotalBlueSquares?.[0]?.totalBlueSquares || 0,
        comparisonTotalBlueSquares?.[0]?.totalBlueSquares || 0,
      );
    }

    return formattedData;
  }

  /**
   *  Get the number of members in team and not in team, with percentage
   */
  async function getTeamMembersCount(isoEndDate, isoComparisonEndDate) {
    // Gets counts for total members and members in team within a given time range
    const getData = async (endDate) => {
      const baseFilters = {
        isActive: true,
        weeklycommittedHours: {
          $gte: 1,
        },
        role: {
          $ne: 'Mentor',
        },
      };

      if (endDate) {
        baseFilters.$or = [
          {
            createdDate: {
              $exists: false,
            },
          },
          {
            createdDate: {
              $lte: endDate,
            },
          },
        ];
      }

      const [data] = await UserProfile.aggregate([
        {
          $match: baseFilters,
        },
        {
          $facet: {
            totalMembers: [
              {
                $count: 'count',
              },
            ],
            inTeam: [
              {
                $match: {
                  teams: {
                    $exists: true,
                  },
                  $expr: {
                    $gt: [
                      {
                        $size: {
                          $ifNull: ['$teams', []],
                        },
                      },
                      0,
                    ],
                  },
                },
              },
              {
                $count: 'count',
              },
            ],
          },
        },
      ]);

      const totalMembers = data.totalMembers[0]?.count || 0;
      const usersInTeam = data.inTeam[0]?.count || 0;
      const usersNotInTeam = totalMembers - usersInTeam;

      return {
        totalMembers,
        usersInTeam,
        usersNotInTeam,
      };
    };

    const {
      totalMembers: currentTotalMembers,
      usersInTeam: currentUsersInTeam,
      usersNotInTeam: currentUsersNotInTeam,
      // Current period: no createdDate filter, so Team Stats counts the same
      // population as the Active Volunteers card (active, non-mentor, >= 1 committed hour).
      // The comparison period below still counts members created by its end date.
    } = await getData(null);

    // Calculate percentages out of total
    const percentageOutOfTotalInTeam =
      Math.round((currentUsersInTeam / currentTotalMembers) * 100) / 100;
    const percentageOutOfTotalNotInTeam =
      Math.round((currentUsersNotInTeam / currentTotalMembers) * 100) / 100;

    // Calculate comparison percentages
    const { usersInTeam: comparisonUsersInTeam, usersNotInTeam: comparisonUsersNotInTeam } =
      await getData(isoComparisonEndDate);
    const comparisonPercentageInTeam = calculateGrowthPercentage(
      currentUsersInTeam,
      comparisonUsersInTeam,
    );
    const comparisonPercentageNotInTeam = calculateGrowthPercentage(
      currentUsersNotInTeam,
      comparisonUsersNotInTeam,
    );

    return {
      inTeam: {
        count: currentUsersInTeam,
        percentageOutOfTotal: percentageOutOfTotalInTeam,
        comparisonPercentage: comparisonPercentageInTeam,
      },
      notInTeam: {
        count: currentUsersNotInTeam,
        percentageOutOfTotal: percentageOutOfTotalNotInTeam,
        comparisonPercentage: comparisonPercentageNotInTeam,
      },
    };
  }

  /**
   * aggregates the total number of hours worked between the 5 categories
   * Food, Energy, Housing, Stewardship, Society, Economics and Other
   */
  async function getWorkDistributionStats(startDate, endDate) {
    // Validate date parameters
    const validation = validateDateParameters(startDate, endDate);
    if (!validation.isValid) {
      return { error: validation.error };
    }

    return Project.aggregate([
      {
        $lookup: {
          from: 'timeEntries',
          localField: '_id',
          foreignField: 'projectId',
          as: 'times',
        },
      },
      {
        $unwind: {
          path: '$times',
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $match: {
          'times.dateOfWork': {
            $gte: moment(startDate).format('YYYY-MM-DD'),
            $lte: moment(endDate).format('YYYY-MM-DD'),
          },
        },
      },
      {
        $group: {
          _id: '$category',
          aggregatedSeconds: { $sum: '$times.totalSeconds' },
        },
      },
      {
        $project: {
          _id: 1,
          totalHours: { $divide: ['$aggregatedSeconds', 3600] },
        },
      },
    ]);
  }

  async function getTasksStats(startDate, endDate, comparisonStartDate, comparisonEndDate) {
    if (comparisonStartDate && comparisonEndDate) {
      const taskStats = await Task.aggregate([
        {
          $facet: {
            current: [
              {
                $match: {
                  modifiedDatetime: { $gte: startDate, $lte: endDate },
                },
              },
              {
                $group: {
                  _id: '$status',
                  count: { $sum: 1 },
                },
              },
            ],
            comparison: [
              {
                $match: {
                  modifiedDatetime: { $gte: comparisonStartDate, $lte: comparisonEndDate },
                },
              },
              {
                $group: {
                  _id: '$status',
                  count: { $sum: 1 },
                },
              },
            ],
          },
        },
      ]);

      if (!taskStats.length) {
        return {
          active: { current: 0, percentage: 0 },
          complete: { current: 0, percentage: 0 },
          raw: { current: [], comparison: [] },
        };
      }

      const currentStats = taskStats[0].current || [];
      const comparisonStats = taskStats[0].comparison || [];

      // In-progress tasks use either 'Active' or 'Started' status.
      // Terminal tasks use 'Complete'. Count both in-progress variants for the Assigned bar.
      const currentActive = currentStats
        .filter((x) => x._id === 'Active' || x._id === 'Started')
        .reduce((sum, x) => sum + x.count, 0);
      const currentComplete = currentStats
        .filter((x) => x._id === 'Complete')
        .reduce((sum, x) => sum + x.count, 0);
      const comparisonActive = comparisonStats
        .filter((x) => x._id === 'Active' || x._id === 'Started')
        .reduce((sum, x) => sum + x.count, 0);
      const comparisonComplete = comparisonStats
        .filter((x) => x._id === 'Complete')
        .reduce((sum, x) => sum + x.count, 0);

      return {
        active: {
          current: currentActive,
          percentage: calculateGrowthPercentage(currentActive, comparisonActive),
        },
        complete: {
          current: currentComplete,
          percentage: calculateGrowthPercentage(currentComplete, comparisonComplete),
        },
        raw: {
          current: currentStats, // full status breakdown in current range
          comparison: comparisonStats, // full status breakdown in comparison range
        },
      };
    }

    // Apply the selected range even when comparison mode is off.
    const taskStats = await Task.aggregate([
      {
        $match: {
          modifiedDatetime: { $gte: startDate, $lte: endDate },
        },
      },
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 },
        },
      },
    ]);

    // In-progress tasks use either 'Active' or 'Started' status.
    // Terminal tasks use 'Complete'. Count both in-progress variants for the Assigned bar.
    const active = taskStats
      .filter((x) => x._id === 'Active' || x._id === 'Started')
      .reduce((sum, x) => sum + x.count, 0);
    const complete = taskStats
      .filter((x) => x._id === 'Complete')
      .reduce((sum, x) => sum + x.count, 0);

    return {
      active: { current: active },
      complete: { current: complete },
      raw: { current: taskStats }, // full status breakdown
    };
  }

  /**
   * Get the volunteer hours stats, it retrieves the number of hours logged by users between the two input dates as well as their weeklycommittedHours.
   * @param {*} startDate
   * @param {*} endDate
   */
  // async function getHoursStats(startDate, endDate) {
  //   const hoursStats = await UserProfile.aggregate([
  //     {
  //       $match: {
  //         isActive: true,
  //       },
  //     },
  //     {
  //       $lookup: {
  //         from: 'timeEntries', // The collection to join
  //         localField: '_id', // Field from the userProfile collection
  //         foreignField: 'personId', // Field from the timeEntries collection
  //         as: 'timeEntries', // The array field that will contain the joined documents
  //       },
  //     },
  //     {
  //       $unwind: {
  //         path: '$timeEntries',
  //         preserveNullAndEmptyArrays: true, // Preserve users with no time entries
  //       },
  //     },
  //     {
  //       $match: {
  //         $or: [
  //           { timeEntries: { $exists: false } },
  //           {
  //             'timeEntries.dateOfWork': {
  //               $gte: moment(startDate).format('YYYY-MM-DD'),
  //               $lte: moment(endDate).format('YYYY-MM-DD'),
  //             },
  //           },
  //         ],
  //       },
  //     },
  //     {
  //       $group: {
  //         _id: '$_id',
  //         personId: { $first: '$_id' },
  //         totalSeconds: { $sum: '$timeEntries.totalSeconds' }, // Sum seconds from timeEntries
  //         weeklycommittedHours: { $first: `$weeklycommittedHours` }, // Include the weeklycommittedHours field
  //       },
  //     },
  //     {
  //       $project: {
  //         totalHours: { $divide: ['$totalSeconds', 3600] }, // Convert seconds to hours
  //         weeklycommittedHours: 1, // make sure we include it in the end result
  //       },
  //     },
  //     {
  //       $bucket: {
  //         groupBy: '$totalHours',
  //         boundaries: [0, 10, 20, 30, 40],
  //         default: 40,
  //         output: {
  //           count: { $sum: 1 },
  //         },
  //       },
  //     },
  //   ]);

  //   for (let i = 0; i < 5; i++) {
  //     if (!hoursStats.find((x) => x._id === i * 10)) {
  //       hoursStats.push({ _id: i * 10, count: 0 });
  //     }
  //   }

  //   return hoursStats;
  // }

  /**
   * Helper function to get user-level hours data for internal use
   * This is used by getVolunteerHoursStats for percentage calculations
   */
  async function getUserHoursData(startDate, endDate) {
    return UserProfile.aggregate([
      {
        $match: {
          isActive: true,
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
        $unwind: {
          path: '$timeEntries',
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $match: {
          $or: [
            { timeEntries: { $exists: false } },
            {
              'timeEntries.dateOfWork': {
                $gte: moment(startDate).format('YYYY-MM-DD'),
                $lte: moment(endDate).format('YYYY-MM-DD'),
              },
            },
          ],
        },
      },
      {
        $group: {
          _id: '$_id',
          personId: { $first: '$_id' },
          totalSeconds: { $sum: { $ifNull: ['$timeEntries.totalSeconds', 0] } },
          weeklycommittedHours: { $first: `$weeklycommittedHours` },
        },
      },
      {
        $project: {
          totalHours: { $divide: ['$totalSeconds', 3600] },
          weeklycommittedHours: 1,
        },
      },
      {
        $match: {
          totalHours: { $gt: 0 },
        },
      },
    ]);
  }

  /**
   * Helper function to check if a week should be counted based on the 4+ days rule
   * @param {Date} weekStart - Start of the week (Sunday)
   * @param {Date} weekEnd - End of the week (Saturday)
   * @param {Date} startDate - Start date of the report period
   * @param {Date} endDate - End date of the report period
   * @param {Date} currentWeekStart - Start of current week
   * @returns {boolean} - True if the week should be counted
   */
  function shouldCountWeek(weekStart, weekEnd, startDate, endDate, currentWeekStart) {
    // If this is the current week, always count it
    if (moment(weekStart).isSame(currentWeekStart, 'day')) {
      return true;
    }

    // Calculate the overlap between the week and the date range
    const overlapStart = moment.max(moment(weekStart), moment(startDate));
    const overlapEnd = moment.min(moment(weekEnd), moment(endDate));

    // Calculate days in the overlap (inclusive)
    const daysInRange = overlapEnd.diff(overlapStart, 'days') + 1;

    // Count the week if there are 4 or more days
    return daysInRange >= 4;
  }

  /**
   * Helper function to assign a user's weekly average to a bucket
   * @param {number} weeklyAverage - The user's weekly average hours
   * @returns {string} - The bucket label
   */
  function assignToBucket(weeklyAverage) {
    if (weeklyAverage <= 10) return '10';
    if (weeklyAverage <= 20) return '20';
    if (weeklyAverage <= 30) return '30';
    if (weeklyAverage <= 40) return '40';
    if (weeklyAverage <= 50) return '50';
    return '50+';
  }

  /**
   * Match users who are active now OR logged time in the period. Hours logged in the
   * selected period still count after the volunteer is deactivated or paused, even
   * though pausing does not record an end date.
   */
  const workedDuringPeriodMatch = async (periodStart, periodEnd) => {
    // Coerce request dates to plain YYYY-MM-DD strings so they can't inject query operators
    const safeStart = moment(String(periodStart)).format('YYYY-MM-DD');
    const safeEnd = moment(String(periodEnd)).format('YYYY-MM-DD');
    const personIds = await TimeEntries.distinct('personId', {
      dateOfWork: { $gte: safeStart, $lte: safeEnd },
    });
    return { $or: [{ isActive: true }, { _id: { $in: personIds } }] };
  };

  /**
   * Get volunteer hours distribution stats based on weekly averages
   * Requirements:
   * - Calculate weekly average only for weeks where user logged time
   * - Week is Sunday to Saturday
   * - Count week only if 4+ days in range (exception: current week always counts)
   * - Round user's average to upper bucket limit
   * - Buckets: 10, 20, 30, 40, 50, 50+
   */
  async function getHoursStats(startDate, endDate, comparisonStartDate, comparisonEndDate) {
    // Validate date parameters
    const validation = validateDateParameters(
      startDate,
      endDate,
      comparisonStartDate,
      comparisonEndDate,
    );
    if (!validation.isValid) {
      return { error: validation.error };
    }

    // Users active at any point in the period (incl. deactivated later), with time entries
    const usersWithTimeEntries = await UserProfile.aggregate([
      {
        $match: {
          ...(await workedDuringPeriodMatch(startDate, endDate)),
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
        $match: {
          'timeEntries.0': { $exists: true }, // Only users with at least one time entry
        },
      },
      {
        $project: {
          _id: 1,
          timeEntries: {
            $filter: {
              input: '$timeEntries',
              as: 'entry',
              cond: {
                $and: [
                  {
                    $gte: ['$$entry.dateOfWork', startDate],
                  },
                  {
                    $lte: ['$$entry.dateOfWork', endDate],
                  },
                ],
              },
            },
          },
        },
      },
    ]);

    // Calculate current week start for comparison
    const currentWeekStart = moment().tz('America/Los_Angeles').startOf('week');
    const reportStartDate = moment(startDate);
    const reportEndDate = moment(endDate);

    // Process each user to calculate their weekly average
    const userBuckets = [];

    for (const user of usersWithTimeEntries) {
      if (!user.timeEntries || user.timeEntries.length === 0) {
        continue; // Skip users with no time entries in the date range
      }

      // Group time entries by week
      const weeklyHours = {};

      for (const entry of user.timeEntries) {
        const entryDate = moment(entry.dateOfWork);
        const weekStart = entryDate.clone().startOf('week'); // Sunday
        const weekEnd = entryDate.clone().endOf('week'); // Saturday
        const weekKey = weekStart.format('YYYY-MM-DD');

        // Check if this week should be counted based on the 4+ days rule
        if (shouldCountWeek(weekStart, weekEnd, reportStartDate, reportEndDate, currentWeekStart)) {
          if (!weeklyHours[weekKey]) {
            weeklyHours[weekKey] = 0;
          }
          weeklyHours[weekKey] += (entry.totalSeconds || 0) / 3600; // Convert to hours
        }
      }

      // Calculate the weekly average (only for weeks with logged time)
      const weeksWithTime = Object.keys(weeklyHours);
      if (weeksWithTime.length > 0) {
        const totalHours = weeksWithTime.reduce((sum, week) => sum + weeklyHours[week], 0);
        const weeklyAverage = totalHours / weeksWithTime.length;

        // Assign to bucket
        const bucket = assignToBucket(weeklyAverage);
        userBuckets.push(bucket);
      }
    }

    // Count users in each bucket
    const bucketCounts = {
      10: 0,
      20: 0,
      30: 0,
      40: 0,
      50: 0,
      '50+': 0,
    };

    for (const bucket of userBuckets) {
      bucketCounts[bucket]++;
    }

    // Format as expected output
    const hoursStats = [
      { _id: '10', count: bucketCounts['10'] },
      { _id: '20', count: bucketCounts['20'] },
      { _id: '30', count: bucketCounts['30'] },
      { _id: '40', count: bucketCounts['40'] },
      { _id: '50', count: bucketCounts['50'] },
      { _id: '50+', count: bucketCounts['50+'] },
    ];

    return hoursStats;
  }

  /**
   * Distribution of active volunteers by their weekly committed hours.
   * Bucket ids are UPPER limits, matching the frontend labels:
   * '10' = 1-10 hrs, '20' = 11-20, '30' = 21-30, '40' = 31-40, '40+' = over 40.
   * Same population as the other volunteer stats: active, committed >= 1, not a Mentor.
   */
  async function getCommittedHoursStats() {
    const users = await UserProfile.find(
      { isActive: true, weeklycommittedHours: { $gte: 1 }, role: { $ne: 'Mentor' } },
      'weeklycommittedHours',
    ).lean();

    const buckets = { 10: 0, 20: 0, 30: 0, 40: 0, '40+': 0 };
    users.forEach(({ weeklycommittedHours: hours }) => {
      if (hours <= 10) buckets[10] += 1;
      else if (hours <= 20) buckets[20] += 1;
      else if (hours <= 30) buckets[30] += 1;
      else if (hours <= 40) buckets[40] += 1;
      else buckets['40+'] += 1;
    });

    return ['10', '20', '30', '40', '40+'].map((id) => ({ _id: id, count: buckets[id] }));
  }

  /**
   * Aggregates total hours worked in the selected date range, matching the leaderboard's
   * getLeaderboard logic:
   * - Uses inclusive YYYY-MM-DD boundaries matching timeEntries.dateOfWork
   * - Includes users of every role and commitment, like the leaderboard
   * - Counts every entryType, including 'person' (individual task entries)
   * - Excludes inactive time entries
   * Unlike the leaderboard (active users only), it also counts users deactivated later who
   * logged time in the period, so past ranges keep their hours (workedDuringPeriodMatch).
   */
  async function getTotalHoursWorked(startDate, endDate) {
    const pdtstart =
      startDate || moment().tz('America/Los_Angeles').startOf('week').format('YYYY-MM-DD');
    const pdtend = endDate || moment().tz('America/Los_Angeles').endOf('week').format('YYYY-MM-DD');

    const data = await UserProfile.aggregate([
      {
        $match: {
          ...(await workedDuringPeriodMatch(pdtstart, pdtend)),
        },
      },
      {
        $lookup: {
          from: 'timeEntries',
          localField: '_id',
          foreignField: 'personId',
          as: 'timeEntryData',
        },
      },
      {
        $project: {
          timeEntryData: {
            $filter: {
              input: '$timeEntryData',
              as: 'timeentry',
              cond: {
                $and: [
                  { $gte: ['$$timeentry.dateOfWork', pdtstart] },
                  { $lte: ['$$timeentry.dateOfWork', pdtend] },
                  { $ne: ['$$timeentry.isActive', false] },
                ],
              },
            },
          },
        },
      },
      { $unwind: { path: '$timeEntryData', preserveNullAndEmptyArrays: true } },
      {
        $project: {
          totalSeconds: {
            $cond: [{ $gte: ['$timeEntryData.totalSeconds', 0] }, '$timeEntryData.totalSeconds', 0],
          },
        },
      },
      {
        $group: {
          _id: '$_id',
          time_hrs: { $sum: { $divide: ['$totalSeconds', 3600] } },
        },
      },
      {
        $group: {
          _id: 0,
          totaltime_hrs: { $sum: '$time_hrs' },
        },
      },
    ]);

    return { current: data[0]?.totaltime_hrs || 0 };
  }

  /**
   * returns the number of:
   * 1. Active volunteers
   * 2. New volunteers
   * 3. Deactivated volunteers
   * all within a given time range.
   *
   * NOTE: The "mentors" field in this function actually represents users with 0 committed hours
   * to match the dashboard's "0 hrs Totals: X Members" display (see Leaderboard.jsx:757).
   * This is NOT a count of users with role='Mentor', but rather users where weeklycommittedHours === 0.
   *
   * @param {Date} startDate
   * @param {Date} endDate
   * @param {Date} comparisonStartDate
   * @param {Date} comparisonEndDate
   */
  const getVolunteerNumberStats = async (
    startDate,
    endDate,
    comparisonStartDate,
    comparisonEndDate,
  ) => {
    const getVolunteerData = async (isoStartDate, isoEndDate) => {
      const data = await UserProfile.aggregate([
        {
          $facet: {
            // Active volunteers: excludes mentors and requires at least 1 hour commitment
            // This matches the dashboard's "HGN Totals" count (see dashboardhelper.js getOrgData)
            activeVolunteers: [
              {
                $match: {
                  isActive: true,
                  role: { $ne: 'Mentor' },
                  weeklycommittedHours: { $gte: 1 }, // Match HGN Totals logic
                  // Removed createdDate filter to match dashboard logic exactly
                },
              },
              { $count: 'count' },
            ],
            // Users with 0 committed hours (labeled as "mentors" for historical reasons)
            // Matches dashboard's "0 hrs Totals: X Members" count (see Leaderboard.jsx:757)
            // Frontend filters: filteredUsers.filter(user => user.weeklycommittedHours === 0)
            mentors: [
              {
                $match: {
                  isActive: true,
                  weeklycommittedHours: 0, // Exact match: users with 0 committed hours (matches dashboard logic)
                },
              },
              { $count: 'count' },
            ],
            // New volunteers: users created within the date range who are currently active
            newVolunteers: [
              {
                $match: {
                  createdDate: {
                    $gte: isoStartDate,
                    $lte: isoEndDate,
                  },
                  isActive: true,
                  weeklycommittedHours: { $gte: 1 }, // Match HGN Totals logic
                  role: { $ne: 'Mentor' }, // Exclude mentors from new volunteers count
                },
              },
              { $count: 'count' },
            ],
            // Deactivated volunteers: inactive users whose final day falls within the date range
            deactivatedVolunteers: [
              {
                $match: {
                  isActive: false,
                  endDate: { $gte: isoStartDate, $lte: isoEndDate },
                },
              },
              { $count: 'count' },
            ],
          },
        },
      ]);

      const activeVolunteers = data[0].activeVolunteers[0]?.count || 0;
      const mentors = data[0].mentors[0]?.count || 0; // Actually users with 0 committed hours
      const newVolunteers = data[0].newVolunteers[0]?.count || 0;
      const deactivatedVolunteers = data[0].deactivatedVolunteers[0]?.count || 0;

      const totalVolunteers = activeVolunteers + deactivatedVolunteers;

      return {
        activeVolunteers,
        mentors,
        newVolunteers,
        deactivatedVolunteers,
        totalVolunteers,
      };
    };

    // Get data for the current time range
    const {
      activeVolunteers: currentActiveVolunteers,
      mentors: currentMentors,
      newVolunteers: currentNewVolunteers,
      deactivatedVolunteers: currentDeactivatedVolunteers,
      totalVolunteers: currentTotalVolunteers,
    } = await getVolunteerData(startDate, endDate);

    // Calculate existing active volunteers (active - new)
    // This represents volunteers who were active before the current period
    const currentExistingActive = currentActiveVolunteers - currentNewVolunteers;

    const res = {
      activeVolunteers: {
        count: currentActiveVolunteers,
        percentageOutOfTotal:
          currentTotalVolunteers > 0
            ? Math.round((currentActiveVolunteers / currentTotalVolunteers) * 100) / 100
            : 0,
      },
      mentors: {
        count: currentMentors,
        percentageOutOfTotal:
          currentTotalVolunteers > 0
            ? Math.round((currentMentors / currentTotalVolunteers) * 100) / 100
            : 0,
      },
      newVolunteers: {
        count: currentNewVolunteers,
        percentageOutOfTotal:
          currentTotalVolunteers > 0
            ? Math.round((currentNewVolunteers / currentTotalVolunteers) * 100) / 100
            : 0,
      },
      deactivatedVolunteers: {
        count: currentDeactivatedVolunteers,
        percentageOutOfTotal:
          currentTotalVolunteers > 0
            ? Math.round((currentDeactivatedVolunteers / currentTotalVolunteers) * 100) / 100
            : 0,
      },
      totalVolunteers: { count: currentTotalVolunteers },
      donutChartData: {
        existingActive: {
          count: currentExistingActive,
          percentageOutOfTotal:
            Math.round((currentExistingActive / currentTotalVolunteers) * 100) / 100,
        },
        newActive: {
          count: currentNewVolunteers,
          percentageOutOfTotal:
            Math.round((currentNewVolunteers / currentTotalVolunteers) * 100) / 100,
        },
        deactivated: {
          count: currentDeactivatedVolunteers,
          percentageOutOfTotal:
            Math.round((currentDeactivatedVolunteers / currentTotalVolunteers) * 100) / 100,
        },
      },
    };

    // Add comparison percentage if comparison dates are provided
    if (comparisonStartDate && comparisonEndDate) {
      const {
        activeVolunteers: comparisonActiveVolunteers,
        mentors: comparisonMentors,
        newVolunteers: comparisonNewVolunteers,
        deactivatedVolunteers: comparisonDeactivatedVolunteers,
        totalVolunteers: comparisonTotalVolunteers,
      } = await getVolunteerData(comparisonStartDate, comparisonEndDate);

      // Calculate comparison existing active volunteers
      const comparisonExistingActive = comparisonActiveVolunteers - comparisonNewVolunteers;

      // Add comparison percentage using calculateGrowthPercentage function
      res.activeVolunteers.comparisonPercentage = calculateGrowthPercentage(
        currentActiveVolunteers,
        comparisonActiveVolunteers,
      );
      res.mentors.comparisonPercentage = calculateGrowthPercentage(
        currentMentors,
        comparisonMentors,
      );
      res.newVolunteers.comparisonPercentage = calculateGrowthPercentage(
        currentNewVolunteers,
        comparisonNewVolunteers,
      );
      res.deactivatedVolunteers.comparisonPercentage = calculateGrowthPercentage(
        currentDeactivatedVolunteers,
        comparisonDeactivatedVolunteers,
      );
      res.totalVolunteers.comparisonPercentage = calculateGrowthPercentage(
        currentTotalVolunteers,
        comparisonTotalVolunteers,
      );

      // Add comparison percentages for donutChartData
      res.donutChartData.existingActive.comparisonPercentage = calculateGrowthPercentage(
        currentExistingActive,
        comparisonExistingActive,
      );
      res.donutChartData.newActive.comparisonPercentage = calculateGrowthPercentage(
        currentNewVolunteers,
        comparisonNewVolunteers,
      );
      res.donutChartData.deactivated.comparisonPercentage = calculateGrowthPercentage(
        currentDeactivatedVolunteers,
        comparisonDeactivatedVolunteers,
      );
    }

    return res;
  };

  /**
   * returns mentor counts for the provided date range
   * mirrors volunteer stats but filters strictly on Mentor role
   * @param {Date} startDate
   * @param {Date} endDate
   * @param {Date} comparisonStartDate
   * @param {Date} comparisonEndDate
   */
  const getMentorNumberStats = async (
    startDate,
    endDate,
    comparisonStartDate,
    comparisonEndDate,
  ) => {
    const getMentorData = async (isoStartDate, isoEndDate) => {
      const data = await UserProfile.aggregate([
        {
          $facet: {
            activeMentors: [
              {
                $match: {
                  isActive: true,
                  role: 'Mentor',
                  createdDate: { $lte: isoEndDate },
                },
              },
              { $count: 'count' },
            ],
            newMentors: [
              {
                $match: {
                  role: 'Mentor',
                  createdDate: {
                    $gte: isoStartDate,
                    $lte: isoEndDate,
                  },
                },
              },
              { $count: 'count' },
            ],
            deactivatedMentors: [
              {
                $match: {
                  $and: [
                    { lastModifiedDate: { $gte: isoStartDate } },
                    { lastModifiedDate: { $lte: isoEndDate } },
                    { isActive: false },
                    { role: 'Mentor' },
                  ],
                },
              },
              { $count: 'count' },
            ],
          },
        },
      ]);

      const activeMentors = data[0].activeMentors[0]?.count || 0;
      const newMentors = data[0].newMentors[0]?.count || 0;
      const deactivatedMentors = data[0].deactivatedMentors[0]?.count || 0;
      const totalMentors = activeMentors + deactivatedMentors;

      return {
        activeMentors,
        newMentors,
        deactivatedMentors,
        totalMentors,
      };
    };

    const {
      activeMentors: currentActiveMentors,
      newMentors: currentNewMentors,
      deactivatedMentors: currentDeactivatedMentors,
      totalMentors: currentTotalMentors,
    } = await getMentorData(startDate, endDate);

    // Calculate existing active mentors (active - new)
    const currentExistingActive = currentActiveMentors - currentNewMentors;

    const mentorStats = {
      activeMentors: {
        count: currentActiveMentors,
        percentageOutOfTotal: Math.round((currentActiveMentors / currentTotalMentors) * 100) / 100,
      },
      newMentors: {
        count: currentNewMentors,
        percentageOutOfTotal: Math.round((currentNewMentors / currentTotalMentors) * 100) / 100,
      },
      deactivatedMentors: {
        count: currentDeactivatedMentors,
        percentageOutOfTotal:
          Math.round((currentDeactivatedMentors / currentTotalMentors) * 100) / 100,
      },
      totalMentors: { count: currentTotalMentors },
      donutChartData: {
        existingActive: {
          count: currentExistingActive,
          percentageOutOfTotal:
            Math.round((currentExistingActive / currentTotalMentors) * 100) / 100,
        },
        newActive: {
          count: currentNewMentors,
          percentageOutOfTotal: Math.round((currentNewMentors / currentTotalMentors) * 100) / 100,
        },
        deactivated: {
          count: currentDeactivatedMentors,
          percentageOutOfTotal:
            Math.round((currentDeactivatedMentors / currentTotalMentors) * 100) / 100,
        },
      },
    };

    if (comparisonStartDate && comparisonEndDate) {
      const {
        activeMentors: comparisonActiveMentors,
        newMentors: comparisonNewMentors,
        deactivatedMentors: comparisonDeactivatedMentors,
        totalMentors: comparisonTotalMentors,
      } = await getMentorData(comparisonStartDate, comparisonEndDate);

      // Calculate comparison existing active mentors
      const comparisonExistingActive = comparisonActiveMentors - comparisonNewMentors;

      mentorStats.activeMentors.comparisonPercentage = calculateGrowthPercentage(
        currentActiveMentors,
        comparisonActiveMentors,
      );
      mentorStats.newMentors.comparisonPercentage = calculateGrowthPercentage(
        currentNewMentors,
        comparisonNewMentors,
      );
      mentorStats.deactivatedMentors.comparisonPercentage = calculateGrowthPercentage(
        currentDeactivatedMentors,
        comparisonDeactivatedMentors,
      );
      mentorStats.totalMentors.comparisonPercentage = calculateGrowthPercentage(
        currentTotalMentors,
        comparisonTotalMentors,
      );
      mentorStats.donutChartData.existingActive.comparisonPercentage = calculateGrowthPercentage(
        currentExistingActive,
        comparisonExistingActive,
      );
      mentorStats.donutChartData.newActive.comparisonPercentage = calculateGrowthPercentage(
        currentNewMentors,
        comparisonNewMentors,
      );
      mentorStats.donutChartData.deactivated.comparisonPercentage = calculateGrowthPercentage(
        currentDeactivatedMentors,
        comparisonDeactivatedMentors,
      );
    }

    return mentorStats;
  };

  /**
   *
   * @returns The number of teams with 4 or more members.
   */
  async function getFourPlusMembersTeamCount() {
    // check if members array has 4 or more members
    return Team.countDocuments({ 'members.4': { $exists: true } });
  }

  /**
   * Get the total number of badges awarded between the two input dates.
   * @param {*} startDate
   * @param {*} endDate
   * @returns The total number of badges awarded between the two input dates.
   */
  async function getTotalBadgesAwardedCount(
    startDate,
    endDate,
    comparisonStartDate,
    comparisonEndDate,
  ) {
    if (comparisonStartDate && comparisonEndDate) {
      const res = await UserProfile.aggregate([
        {
          $facet: {
            current: [
              {
                $unwind: '$badgeCollection',
              },
              {
                $match: {
                  'badgeCollection.earnedDate': {
                    $gte: startDate,
                    $lte: endDate,
                  },
                },
              },
              {
                $count: 'badgeCollection',
              },
            ],
            comparison: [
              {
                $unwind: '$badgeCollection',
              },
              {
                $match: {
                  'badgeCollection.earnedDate': {
                    $gte: moment(comparisonStartDate).format('YYYY-MM-DD'),
                    $lte: moment(comparisonEndDate).format('YYYY-MM-DD'),
                  },
                },
              },
              {
                $count: 'badgeCollection',
              },
            ],
          },
        },
      ]);

      const data = {};
      data.current = res[0].current[0].badgeCollection;
      data.comparison = res[0].comparison[0].badgeCollection;
      data.percentage = calculateGrowthPercentage(data.current, data.comparison);
      return data;
    }
    const res = await UserProfile.aggregate([
      { $unwind: '$badgeCollection' },
      { $unwind: '$badgeCollection.earnedDate' },
      {
        $addFields: {
          earnedDateString: {
            $convert: {
              input: '$badgeCollection.earnedDate',
              to: 'string',
              onError: '',
              onNull: '',
            },
          },
        },
      },
      {
        $addFields: {
          fixedDateString: {
            $cond: {
              if: {
                $regexMatch: {
                  input: '$earnedDateString',
                  regex: /^[A-Z][a-z]{2}-\d{2}-\d{2}$/,
                },
              },
              then: {
                $concat: [
                  { $substr: ['$earnedDateString', 0, 6] },
                  '-20',
                  { $substr: ['$earnedDateString', 7, 2] },
                ],
              },
              else: '$earnedDateString',
            },
          },
        },
      },
      {
        $addFields: {
          earnedDateParsed: {
            $switch: {
              branches: [
                {
                  case: {
                    $regexMatch: {
                      input: '$fixedDateString',
                      regex: /T\d{2}:/,
                    },
                  },
                  then: { $toDate: '$fixedDateString' },
                },
                {
                  case: {
                    $regexMatch: {
                      input: '$fixedDateString',
                      regex: /^[A-Z][a-z]{2}-\d{2}-20\d{2}$/,
                    },
                  },
                  then: {
                    $dateFromString: {
                      dateString: '$fixedDateString',
                      format: '%b-%d-%Y',
                      onError: null,
                      onNull: null,
                    },
                  },
                },
              ],
              default: null,
            },
          },
        },
      },
      {
        $match: {
          earnedDateParsed: { $gte: new Date(startDate), $lte: new Date(endDate) },
        },
      },
      {
        $project: {
          _id: 0,
          badgeId: '$badgeCollection.badge',
          earnedDate: '$badgeCollection.earnedDate',
          earnedDateParsed: 1,
        },
      },
    ]);

    return { count: res.length, badges: res };
  }

  /**
   *  Get the number of users celebrating their anniversary between the two input dates.
   * @param {*} startDate
   * @param {*} endDate
   * @returns  The number of users celebrating their anniversary between the two input dates.
   */
  async function getAnniversaryCount(startDate, endDate) {
    return UserProfile.aggregate([
      {
        $addFields: {
          createdMonthDay: { $dateToString: { format: '%m-%d', date: '$createdDate' } },
        },
      },
      {
        $match: {
          createdMonthDay: {
            $gte: new Date(startDate).toISOString().substring(5, 10),
            $lte: new Date(endDate).toISOString().substring(5, 10),
          },
        },
      },
      {
        $count: 'anniversaryCount',
      },
    ]);
  }

  /**
   * Get the role and count of users.
   * @returns The role and count of users.
   */
  async function getRoleCount() {
    return UserProfile.aggregate([
      {
        $group: {
          _id: '$role',
          count: { $sum: 1 },
        },
      },
    ]);
  }

  /**
   * Get the number of active and inactive users.
   */
  async function getActiveInactiveUsersCount() {
    const activeUsers = await UserProfile.countDocuments({ isActive: true });
    const inactiveUsers = await UserProfile.countDocuments({ isActive: false });

    return {
      activeUsers,
      inactiveUsers,
    };
  }

  /**
   * Groups users based off of hours logged and the percentage of hours logged divided by their weeklycommittedHours for the current week and last week.
   * @param {*} startDate
   * @param {*} endDate
   */
  async function getVolunteerHoursStats(startDate, endDate, lastWeekStartDate, lastWeekEndDate) {
    // Validate date parameters
    const currentWeekValidation = validateDateParameters(startDate, endDate);
    if (!currentWeekValidation.isValid) {
      return { error: currentWeekValidation.error };
    }

    const lastWeekValidation = validateDateParameters(lastWeekStartDate, lastWeekEndDate);
    if (!lastWeekValidation.isValid) {
      return { error: lastWeekValidation.error };
    }

    const currentWeekStats = await getUserHoursData(startDate, endDate);
    const lastWeekStats = await getUserHoursData(lastWeekStartDate, lastWeekEndDate);

    const volunteerHoursStats = {
      numberOfUsers: currentWeekStats.length,
    };

    //
    const percentageWorkedStats = {
      thisWeek: { '<100': 0, '100-109': 0, '110-149': 0, '150-199': 0, '200+': 0 },
      lastWeek: { '<100': 0, '100-109': 0, '110-149': 0, '150-199': 0, '200+': 0 },
    };

    for (let i = 0; i < 6; i++) {
      const group = i * 10;
      volunteerHoursStats[`${group}-${group + 9}`] = 0;
    }
    volunteerHoursStats['60+'] = 0;

    // Group users by the number of hours logged as well as percentage of weeklycommittedHours worked
    currentWeekStats.forEach((user) => {
      if (user.totalHours >= 60) {
        volunteerHoursStats['60+'] = volunteerHoursStats['60+']
          ? volunteerHoursStats['60+'] + 1
          : 1;
      } else {
        const group = Math.floor(user.totalHours / 10) * 10;
        volunteerHoursStats[`${group}-${group + 9}`] += 1;
      }

      const percentage = user.totalHours / user.weeklycommittedHours;

      if (percentage < 1) {
        percentageWorkedStats.thisWeek['<100'] += 1;
      } else if (percentage < 1.1) {
        percentageWorkedStats.thisWeek['100-109'] += 1;
      } else if (percentage < 1.5) {
        percentageWorkedStats.thisWeek['110-149'] += 1;
      } else if (percentage < 2) {
        percentageWorkedStats.thisWeek['150-199'] += 1;
      } else {
        percentageWorkedStats.thisWeek['200+'] += 1;
      }
    });

    // now we need to group last weeks statistics by percentage of weeklycommittedHours worked
    lastWeekStats.forEach((user) => {
      const percentage = user.totalHours / user.weeklycommittedHours;
      if (percentage < 1) {
        percentageWorkedStats.lastWeek['<100'] += 1;
      } else if (percentage < 1.1) {
        percentageWorkedStats.lastWeek['100-109'] += 1;
      } else if (percentage < 1.5) {
        percentageWorkedStats.lastWeek['110-149'] += 1;
      } else if (percentage < 2) {
        percentageWorkedStats.lastWeek['150-199'] += 1;
      } else {
        percentageWorkedStats.lastWeek['200+'] += 1;
      }
    });

    return { volunteerHoursStats, percentageWorkedStats };
  }

  /**
   * 1. Total hours logged in tasks
   * 2. Total hours logged in projects
   * 3. Comparison data for task and project hours
   * 4. Percentage for submitted-to-committed hours for Tasks and Projects
   *
   * (REVIEW: The remaining 3 pieces of data may be dead code; check for relevance)
   * 5. Number of member with tasks assigned
   * 6. Number of member without tasks assigned
   * 7. Number of tasks with due date within the date range
   *
   * All parameters are in the format 'YYYY-MM-DD'
   * @param {string} startDate
   * @param {string} endDate
   * @param {string} comparisonStartDate
   * @param {string} comparisonEndDate
   */
  async function getTaskAndProjectStats(
    startDate,
    endDate,
    comparisonStartDate,
    comparisonEndDate,
  ) {
    // 1. Retrieves the total hours logged to tasks for a given date range.
    // Tasks are entries where entryType is NOT 'person', 'team', or 'project' (defaulting to 'default')
    const getTaskHours = async (start, end) => {
      const taskHours = await TimeEntries.aggregate([
        {
          $match: {
            dateOfWork: { $gte: start, $lte: end },
            isTangible: { $eq: true },
            isActive: { $ne: false }, // Only include active entries
            entryType: { $in: ['default', 'person', null] }, // Task entries: matches pattern used elsewhere (e.g. line ~1043)
          },
        },
        {
          $group: {
            _id: null,
            totalSeconds: { $sum: '$totalSeconds' },
          },
        },
        {
          $project: {
            totalHours: { $divide: ['$totalSeconds', 3600] },
          },
        },
      ]);
      return taskHours[0]?.totalHours;
    };
    let taskHours = await getTaskHours(startDate, endDate);
    taskHours = taskHours ? Number(taskHours.toFixed(2)) : 0;

    // 2. Retrieves the total hours logged to projects for a given date range.
    // Projects are entries where entryType is explicitly 'project'
    const getProjectHours = async (start, end) => {
      const projectHours = await TimeEntries.aggregate([
        {
          $match: {
            dateOfWork: { $gte: start, $lte: end },
            projectId: { $exists: true, $type: 'objectId' },
            taskId: { $not: { $type: 'objectId' } }, // exclude entries where taskId is an ObjectId
            isTangible: { $eq: true },
          },
        },
        {
          $group: {
            _id: null,
            totalSeconds: { $sum: '$totalSeconds' },
          },
        },
        {
          $project: {
            totalHours: { $divide: ['$totalSeconds', 3600] },
          },
        },
      ]);
      return projectHours[0]?.totalHours;
    };
    let projectHours = await getProjectHours(startDate, endDate);
    projectHours = projectHours ? Number(projectHours.toFixed(2)) : 0;

    // 3. Calculates comparison percentages for task and project hours
    let tasksComparisonPercentage;
    let projectsComparisonPercentage;
    let hoursSubmittedToTasksComparisonPercentage;
    if (comparisonStartDate && comparisonEndDate) {
      const comparisonTaskHours = await getTaskHours(comparisonStartDate, comparisonEndDate);
      const comparisonProjectHours = await getProjectHours(comparisonStartDate, comparisonEndDate);
      tasksComparisonPercentage = calculateGrowthPercentage(taskHours, comparisonTaskHours);
      projectsComparisonPercentage = calculateGrowthPercentage(
        projectHours,
        comparisonProjectHours,
      );
      const comparisonTotal = comparisonTaskHours + comparisonProjectHours;
      hoursSubmittedToTasksComparisonPercentage =
        comparisonTotal > 0
          ? Number(((comparisonTaskHours / comparisonTotal) * 100).toFixed(2))
          : 0;
    }

    // Calculates the number of weeks, rounded up, for a given time range.
    function weeksBetweenDates(startDateStr, endDateStr) {
      const start = new Date(startDateStr);
      const end = new Date(endDateStr);
      const timeDifferenceInMilliseconds = end - start;
      const weeksDifference = timeDifferenceInMilliseconds / (1000 * 60 * 60 * 24 * 7);
      return Math.ceil(weeksDifference);
    }
    const numberOfWeeks = weeksBetweenDates(startDate, endDate);

    // 4. Retrieves the total committed hours that should have been completed for the given date range.
    const getTotalCommittedHours = await UserProfile.aggregate([
      {
        $match: {
          weeklycommittedHoursHistory: { $exists: true },
        },
      },
      {
        $project: {
          weeklyCommittedHoursHistoryBeforeEndDate: {
            $filter: {
              input: '$weeklycommittedHoursHistory',
              as: 'history',
              cond: { $lte: ['$$history.dateChanged', new Date(endDate)] },
            },
          },
        },
      },
      {
        $match: {
          $expr: { $gt: [{ $size: '$weeklyCommittedHoursHistoryBeforeEndDate' }, 1] },
        },
      },
      {
        $project: {
          committedHours: {
            $let: {
              vars: {
                sortedHistory: {
                  $sortArray: {
                    input: '$weeklyCommittedHoursHistoryBeforeEndDate',
                    sortBy: { dateChanged: -1 },
                  },
                },
              },
              in: { $multiply: [{ $arrayElemAt: ['$$sortedHistory.hours', 0] }, numberOfWeeks] },
            },
          },
        },
      },
      {
        $group: {
          _id: null,
          totalCommittedHours: { $sum: '$committedHours' },
        },
      },
      {
        $project: {
          totalCommittedHours: { $round: ['$totalCommittedHours', 2] },
        },
      },
    ]);
    const totalCommittedHours =
      getTotalCommittedHours.length > 0 ? Number(getTotalCommittedHours[0].totalCommittedHours) : 0;

    // 5. Number of member with tasks assigned
    const membersWithTasks = await Task.distinct('resources.userID', {
      'resources.userID': { $exists: true },
      completedTask: { $ne: true },
    });

    // 6. Number of member without tasks assigned
    const membersWithoutTasks = await UserProfile.countDocuments({
      _id: { $nin: membersWithTasks },
    });

    // 7. Number of tasks with due date within the date range
    const tasksDueWithinDate = await Task.countDocuments({
      dueDatetime: { $gte: startDate, $lte: endDate },
    });

    // Calculate total tangible hours for percentage distribution
    const totalTangibleHours = taskHours + projectHours;
    const taskPercentage =
      totalTangibleHours > 0 ? Number(((taskHours / totalTangibleHours) * 100).toFixed(2)) : 0;
    const projectPercentage =
      totalTangibleHours > 0 ? Number(((projectHours / totalTangibleHours) * 100).toFixed(2)) : 0;

    const taskAndProjectStats = {
      taskHours: {
        count: taskHours,
        submittedToCommittedHoursPercentage: Number((taskHours / totalCommittedHours).toFixed(2)),
        comparisonPercentage: tasksComparisonPercentage,
        percentageOfTotal: taskPercentage,
      },
      projectHours: {
        count: projectHours,
        submittedToCommittedHoursPercentage: Number(
          (projectHours / totalCommittedHours).toFixed(2),
        ),
        comparisonPercentage: projectsComparisonPercentage,
        percentageOfTotal: projectPercentage,
      },
      // percentage of tangible hours that were logged as tasks (0-100)
      hoursSubmittedToTasksPercentage: taskPercentage,
      // comparison loses meaning when projectHours = 0 (avoid NaN)
      hoursSubmittedToTasksComparisonPercentage,
      // distribution label for bar chart display (unchanged)
      hoursDistributionLabel: `${taskPercentage}% Tasks | ${projectPercentage}% Projects (Total = 100%)`,
      totalTangibleHours,

      membersWithTasks: membersWithTasks.length,
      membersWithoutTasks,
      tasksDueThisWeek: tasksDueWithinDate,
    };

    return taskAndProjectStats;
  }

  /**
   * Gets the total number of teams with a minimum number of active members
   * within a given end date.
   * @param {Date} isoEndDate
   * @param {Number} activeMembersMinimum
   */
  async function getTeamsWithActiveMembers(isoEndDate, activeMembersMinimum) {
    const result = await Team.aggregate([
      {
        $match: {
          isActive: true,
          createdDatetime: { $lte: isoEndDate },
        },
      },
      {
        $unwind: '$members',
      },
      // Access user profile details
      {
        $lookup: {
          from: 'userProfiles',
          localField: 'members.userId',
          foreignField: '_id',
          as: 'userDetails',
        },
      },
      // Filter for only active team members
      {
        $match: {
          userDetails: {
            $elemMatch: { isActive: true },
          },
        },
      },
      // Group members in the same team back together and count its number of active members
      {
        $group: {
          _id: '$_id',
          activeMembersCount: { $sum: 1 },
        },
      },
      // Filter for teams who have an active member count >= activeMembersNum
      {
        $match: {
          activeMembersCount: { $gte: activeMembersMinimum },
        },
      },
      {
        $count: 'totalTeams',
      },
    ]);

    const totalTeams = result[0]?.totalTeams ? result[0].totalTeams : 0;

    return { count: totalTeams };
  }

  async function getCurrentTeamCodes(minActiveMembers = 1) {
    const results = await UserProfile.aggregate([
      { $match: { isActive: true, teamCode: { $nin: [null, ''] } } },
      { $group: { _id: '$teamCode', activeCount: { $sum: 1 } } },
      { $match: { activeCount: { $gte: minActiveMembers } } },
      { $project: { _id: 0, code: '$_id', activeCount: 1 } },
      { $sort: { code: 1 } },
    ]).allowDiskUse(true);

    // return results.map(r => r.code);

    return results; // [{ code: 'Zn2CODE', activeCount: 5 }, ...]
  }

  async function getVolunteersOverAssignedTime(isoStartDate, isoEndDate) {
    const volunteersOverAssignedTime = await UserProfile.aggregate([
      {
        $match: {
          isActive: true, // Only active users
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
        $unwind: {
          path: '$timeEntries',
          preserveNullAndEmptyArrays: false, // Exclude users with no time entries
        },
      },
      {
        $match: {
          'timeEntries.createdDateTime': {
            $gte: isoStartDate,
            $lte: isoEndDate,
          },
        },
      },
      {
        $group: {
          _id: '$_id',
          totalSeconds: { $sum: '$timeEntries.totalSeconds' }, // Total time in seconds
          weeklycommittedHours: { $first: '$weeklycommittedHours' }, // Assigned weekly hours
        },
      },
      {
        $project: {
          totalHours: { $divide: ['$totalSeconds', 3600] }, // Convert total time to hours
          weeklycommittedHours: 1,
          hoursOverCommitment: {
            $subtract: [{ $divide: ['$totalSeconds', 3600] }, '$weeklycommittedHours'], // Calculate hours over commitment
          },
        },
      },
      {
        $match: {
          weeklycommittedHours: { $gte: 10 }, // Exclude volunteers with < 10 committed hours
          hoursOverCommitment: { $gte: 1 }, // Include only volunteers over by 1 hour or more
        },
      },
      {
        $count: 'volunteersOverAssignedTime', // Count matching volunteers
      },
    ]);

    return { count: volunteersOverAssignedTime[0]?.volunteersOverAssignedTime || 0 };
  }

  /**
   * For the current week, matches the Leaderboard's own definition of "completed assigned
   * hours" (the green dot / star indicator in dashboardhelper.js's getLeaderboard): active
   * users only (deactivated users never appear on the Leaderboard), counting only tangible
   * time (isTangible: true) against their weekly commitment plus missedHours (Core Team
   * carried-over make-up hours). Past weeks are historical and must stay stable regardless
   * of later pauses or missedHours changes, so they instead keep deactivated-but-worked
   * volunteers (workedDuringPeriodMatch) and leave missedHours out of the comparison.
   */
  async function getVolunteersCompletedAssignedHours(
    isoStartDate,
    isoEndDate,
    isoComparisonStartDate,
    isoComparisonEndDate,
  ) {
    // Helper function to get count of volunteers meeting their commitment.
    const getCompletedHoursData = async (start, end) => {
      const startStr = moment(start).format('YYYY-MM-DD');
      const endStr = moment(end).format('YYYY-MM-DD');

      // The Leaderboard only ever shows the current week, so its isActive-only population
      // and missedHours carryover only apply there. Past weeks must keep deactivated
      // volunteers who worked in the period (workedDuringPeriodMatch) and leave missedHours
      // out of the comparison, since it's a live balance the weekly job overwrites, not a
      // historical snapshot.
      const currentWeekStart = moment()
        .tz('America/Los_Angeles')
        .startOf('week')
        .format('YYYY-MM-DD');
      const isCurrentWeek = endStr >= currentWeekStart;

      const hoursStats = await UserProfile.aggregate([
        {
          $match: isCurrentWeek
            ? { isActive: true }
            : await workedDuringPeriodMatch(startStr, endStr),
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
          $project: {
            weeklycommittedHours: 1,
            missedHours: 1,
            timeEntries: {
              $filter: {
                input: '$timeEntries',
                as: 'entry',
                cond: {
                  $and: [
                    { $gte: ['$$entry.dateOfWork', startStr] },
                    { $lte: ['$$entry.dateOfWork', endStr] },
                    { $ne: ['$$entry.isActive', false] },
                  ],
                },
              },
            },
          },
        },
        {
          $addFields: {
            tangibleSeconds: {
              $sum: {
                $map: {
                  input: {
                    $filter: {
                      input: '$timeEntries',
                      as: 'entry',
                      cond: { $eq: ['$$entry.isTangible', true] },
                    },
                  },
                  as: 'tangibleEntry',
                  in: '$$tangibleEntry.totalSeconds',
                },
              },
            },
          },
        },
        {
          $project: {
            weeklycommittedHours: 1,
            metCommitment: {
              $gte: [
                { $divide: ['$tangibleSeconds', 3600] },
                {
                  $add: [
                    '$weeklycommittedHours',
                    isCurrentWeek ? { $ifNull: ['$missedHours', 0] } : 0,
                  ],
                },
              ],
            },
          },
        },
        {
          $match: { weeklycommittedHours: { $gte: 1 } },
        },
      ]);

      const metCommitment = hoursStats.filter((user) => user.metCommitment);
      const metCommitmentCount = metCommitment.length;
      return metCommitmentCount;
    };

    const currentCount = await getCompletedHoursData(isoStartDate, isoEndDate);

    if (isoComparisonStartDate && isoComparisonEndDate) {
      const comparisonCount = await getCompletedHoursData(
        isoComparisonStartDate,
        isoComparisonEndDate,
      );
      const comparisonPercentage = calculateGrowthPercentage(currentCount, comparisonCount);

      return {
        count: currentCount,
        comparisonPercentage,
      };
    }

    return { count: currentCount };
  }

  /**
   * Counts weekly summaries submitted for the weeks in a date range, using the
   * same rules as the Weekly Summaries Report so the two pages match:
   * - a summary belongs to the week it was written for (its dueDate), not the
   *   day it was uploaded, so late or edited summaries stay in their week;
   * - only users the report lists are counted (active users, plus users who
   *   left during the range; paused users are excluded);
   * - dates are full Pacific-time days, correct across daylight saving time.
   *
   * @param {string} startDate YYYY-MM-DD
   * @param {string} endDate YYYY-MM-DD
   * @param {string} [comparisonStartDate] YYYY-MM-DD
   * @param {string} [comparisonEndDate] YYYY-MM-DD
   */
  const getTotalSummariesSubmitted = async (
    startDate,
    endDate,
    comparisonStartDate,
    comparisonEndDate,
  ) => {
    const getSummariesCount = async (rangeStart, rangeEnd) => {
      const { start, end } = getCompanyDayRange(rangeStart, rangeEnd);

      const result = await UserProfile.aggregate([
        { $match: getReportUserMatch(start, end) },
        {
          $project: {
            summaryCount: {
              $size: {
                $filter: {
                  input: { $ifNull: ['$weeklySummaries', []] },
                  as: 'summary',
                  cond: getSubmittedSummaryCondition('$$summary', start, end),
                },
              },
            },
          },
        },
        { $group: { _id: null, totalSummaries: { $sum: '$summaryCount' } } },
      ]);

      return result[0]?.totalSummaries || 0;
    };

    const totalCurrentSummaries = await getSummariesCount(startDate, endDate);

    if (comparisonStartDate && comparisonEndDate) {
      const totalComparisonSummaries = await getSummariesCount(
        comparisonStartDate,
        comparisonEndDate,
      );

      return {
        count: totalCurrentSummaries,
        comparisonPercentage: calculateGrowthPercentage(
          totalCurrentSummaries,
          totalComparisonSummaries,
        ),
      };
    }

    return { count: totalCurrentSummaries };
  };

  return {
    getVolunteerTrends,
    getMapLocations,
    getCountryCounts,
    getTotalActiveTeamCount,
    getAnniversaries,
    getRoleDistributionStats,
    getVolunteerNumberStats,
    getMentorNumberStats,
    getTasksStats,
    getWorkDistributionStats,
    getTotalHoursWorked,
    getHoursStats,
    getCommittedHoursStats,
    getFourPlusMembersTeamCount,
    getTotalBadgesAwardedCount,
    getAnniversaryCount,
    getRoleCount,
    getBlueSquareStats,
    getTeamMembersCount,
    getActiveInactiveUsersCount,
    getVolunteerHoursStats,
    getTaskAndProjectStats,
    getVolunteersCompletedHours,
    getTeamsWithActiveMembers,
    getCurrentTeamCodes,
    getVolunteersOverAssignedTime,
    getVolunteersCompletedAssignedHours,
    getTotalSummariesSubmitted,
  };
};

module.exports = overviewReportHelper;
