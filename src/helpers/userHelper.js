/* eslint-disable quotes */
/* eslint-disable no-continue */
/* eslint-disable no-await-in-loop */
/* eslint-disable no-console */
/* eslint-disable consistent-return  */
/* eslint-disable no-unused-vars */
/* eslint-disable no-shadow */
/* eslint-disable prefer-destructuring */
/* eslint-disable no-use-before-define */
/* eslint-disable no-unsafe-optional-chaining */
/* eslint-disable no-restricted-syntax */

const fs = require('fs');
const cheerio = require('cheerio');
const axios = require('axios');
const sharp = require('sharp');
const mongoose = require('mongoose');
const moment = require('moment-timezone');
const _ = require('lodash');
const { v4: uuidv4 } = require('uuid');
const userProfile = require('../models/userProfile');
const timeEntries = require('../models/timeentry');
const badge = require('../models/badge');
const currentWarnings = require('../models/currentWarnings');
const myTeam = require('./helperModels/myTeam');
const dashboardHelper = require('./dashboardhelper')();
const reportHelper = require('./reporthelper')();
const warningsHelper = require('./warningsHelper');
const emailSender = require('../utilities/emailSender');
const logger = require('../startup/logger');
const token = require('../models/profileInitialSetupToken');
const BlueSquareEmailAssignment = require('../models/BlueSquareEmailAssignment');
const cache = require('../utilities/nodeCache')();
const { activeFields } = require('./userStatusFields');
const timeOffRequest = require('../models/timeOffRequest');
const notificationService = require('../services/notificationService');
const { NEW_USER_BLUE_SQUARE_NOTIFICATION_MESSAGE } = require('../constants/message');
const timeUtils = require('../utilities/timeUtils');
const Team = require('../models/team');

const DEFAULT_CC_EMAILS = ['onecommunityglobal@gmail.com', 'jae@onecommunityglobal.org'];
const DEFAULT_BCC_EMAILS = ['onecommunityhospitality@gmail.com'];
const { COMPANY_TZ } = require('../constants/company');
const { MONITOR_CONTACT_CONFIG } = require('../config/monitorContactConfig');

const delay = (ms) =>
  new Promise((resolve) => {
    setTimeout(() => resolve(), ms);
  });

function mergeHours(array1, array2) {
  const tempHours = [...array1, ...array2];
  return tempHours;
}

const userHelper = function () {
  // Update format to "MMM-DD-YY" from "YYYY-MMM-DD" (Confirmed with Jae)
  const earnedDateBadge = () => {
    const currentDate = new Date(Date.now());
    return moment(currentDate).tz(COMPANY_TZ).format('MMM-DD-YY');
  };

  const getTeamMembers = function (user) {
    const userId = mongoose.Types.ObjectId(user._id);
    // var teamid = userdetails.teamId;
    return myTeam.findById(userId).select({
      'myTeam._id': 0,
      'myTeam.role': 0,
      'myTeam.fullName': 0,
      _id: 0,
    });
  };

  async function getActiveTeamCodes(excludeUserId) {
    if (!mongoose.Types.ObjectId.isValid(excludeUserId)) {
      return [];
    }

    // Quick Setup team codes can be out of sync with recorded team memberships.
    const result = await userProfile.aggregate([
      {
        $match: {
          isActive: true,
          _id: { $ne: mongoose.Types.ObjectId(excludeUserId) },
        },
      },
      { $project: { teamCode: 1 } },
    ]);

    return result
      .map(({ teamCode }) => (typeof teamCode === 'string' ? teamCode.trim() : ''))
      .filter(Boolean);
  }

  async function checkTeamCodeMismatch(user) {
    try {
      if (!user) {
        return false;
      }

      const userCode = typeof user.teamCode === 'string' ? user.teamCode.trim() : '';
      if (userCode.length < 3) {
        return false;
      }
      const userSuffix = userCode.slice(-3);

      const otherActiveCodes = await getActiveTeamCodes(user._id);
      return otherActiveCodes.some((code) => code.endsWith(userSuffix) && code !== userCode);
    } catch (error) {
      logger.logException(error);
      return false;
    }
  }

  const getTeamMembersForBadge = async function (user) {
    try {
      const results = await Team.aggregate([
        {
          $match: {
            'members.userId': mongoose.Types.ObjectId(user._id),
          },
        },
        { $unwind: '$members' }, // Deconstructs the 'members' array to get each member as a separate document
        {
          $lookup: {
            from: 'userProfiles', // Joining with 'userProfiles' collection
            localField: 'members.userId',
            foreignField: '_id',
            as: 'userProfile',
          },
        },
        { $unwind: { path: '$userProfile', preserveNullAndEmptyArrays: true } }, // Preserves members even if they have no profile
        {
          $project: {
            team_id: '$_id', // Keeping team ID
            _id: '$members.userId', // Member ID
            role: '$userProfile.role', // Role from user profile
            firstName: '$userProfile.firstName', // First name from user profile
            lastName: '$userProfile.lastName', // Last name from user profile
            fullName: '$userProfile.fullName',
            addDateTime: '$members.addDateTime', // Date they joined the team
            teamName: '$teamName', // Team name
          },
        },
      ]);
      return results;
    } catch (error) {
      return error;
    }
  };

  const getTeamManagementEmail = function (teamId) {
    const parsedTeamId = mongoose.Types.ObjectId(teamId);
    return userProfile
      .find(
        {
          isActive: true,
          teams: {
            $in: [parsedTeamId],
          },
          role: {
            $in: ['Manager', 'Administrator'],
          },
        },
        'email role',
      )
      .exec();
  };

  // helper to get the team members admin emails
  async function getUserRoleByEmail(user) {
    const recipients = ['jae@onecommunityglobal.org'];

    for (const teamId of user.teams) {
      // eslint-disable-next-line no-await-in-loop
      const managementEmails = await getTeamManagementEmail(teamId);
      if (Array.isArray(managementEmails) && managementEmails.length > 0) {
        managementEmails.forEach((management) => {
          recipients.push(management.email);
        });
      }
    }

    return [...new Set(recipients)];
  }

  const getUserName = async function (userId) {
    const userid = mongoose.Types.ObjectId(userId);
    return userProfile.findById(userid, 'firstName lastName');
  };

  const validateProfilePic = function (profilePic) {
    // if it is a url
    if (typeof profilePic !== 'string') {
      return {
        result: false,
        errors: 'Invalid image',
      };
    }
    if (profilePic.startsWith('http') || profilePic.startsWith('https')) {
      return {
        result: true,
        errors: 'Valid image',
      };
    }

    const picParts = profilePic.split(',');
    let result = true;
    const errors = [];

    if (picParts.length < 2) {
      return {
        result: false,
        errors: 'Invalid image',
      };
    }

    // validate size
    const imageSize = picParts[1].length;
    const sizeInBytes = (Math.ceil(imageSize / 4) * 3) / 1024;
    if (sizeInBytes > 50) {
      errors.push('Image size should not exceed 50KB');
      result = false;
    }

    const imageType = picParts[0].split('/')[1].split(';')[0];
    if (imageType !== 'jpeg' && imageType !== 'png' && imageType !== 'svg+xml') {
      errors.push('Image type shoud be either jpeg or png.');
      result = false;
    }

    return {
      result,
      errors,
    };
  };

  const isClosingOut = (user) => !!(user && user.endDate);

  const CLOSING_OUT_LABEL = '<span style="color: red;"><b>(Closing Out)</b></span>';

  const getInfringementEmailBody = function (
    firstName,
    lastName,
    infringement,
    totalInfringements,
    timeRemaining,
    coreTeamExtraHour,
    requestForTimeOffEmailBody,
    administrativeContent,
    weeklycommittedHours,
  ) {
    let finalParagraph = '';
    let descrInfringement = '';
    if (timeRemaining === undefined) {
      finalParagraph =
        '<p>Life happens and we understand that. That’s why we allow 5 of them before taking action. This action usually includes removal from our team though, so please let your direct supervisor know what happened and do your best to avoid future blue squares if you are getting close to 5 and wish to avoid termination. Each blue square drops off after a year.</p>';
      descrInfringement = `<p><b>Total Infringements:</b> This is your <b>${moment
        .localeData()
        .ordinal(totalInfringements)}</b> blue square of 5.</p>`;
    } else {
      let hrThisweek = weeklycommittedHours || 0 + coreTeamExtraHour;
      const remainHr = timeRemaining || 0;
      hrThisweek += remainHr;
      finalParagraph = `Please complete ALL owed time this week (${
        hrThisweek + totalInfringements - 5
      } hours) to avoid receiving another blue square. If you have any questions about any of this, please see the <a href="https://www.onecommunityglobal.org/policies-and-procedures/">"One Community Core Team Policies and Procedures"</a> page.`;
      descrInfringement = `<p><b>Total Infringements:</b> This is your <b>${moment
        .localeData()
        .ordinal(
          totalInfringements,
        )}</b> blue square of 5 and that means you have ${totalInfringements - 5} hour(s) added to your
          requirement this week. This is in addition to any hours missed for last week:
          ${weeklycommittedHours} hours commitment + ${remainHr} hours owed for last week + ${totalInfringements - 5} hours
          owed for this being your <b>${moment
            .localeData()
            .ordinal(
              totalInfringements,
            )} blue square = ${hrThisweek + totalInfringements - 5} hours required for this week.
          .</p>`;
    }
    // bold description for 'System auto-assigned infringement for two reasons ....' and 'not submitting a weekly summary' and logged hrs
    let emailDescription = requestForTimeOffEmailBody;
    if (!requestForTimeOffEmailBody && infringement.description) {
      const sentences = infringement.description.split('.');
      if (sentences[0].includes('System auto-assigned infringement for two reasons')) {
        sentences[0] = sentences[0].replace(
          /(not meeting weekly volunteer time commitment as well as not submitting a weekly summary)/gi,
          '<b>$1</b>',
        );
        emailDescription = sentences.join('.');
        emailDescription = emailDescription.replace(
          /logged (\d+(\.\d+)?\s*hours)/i,
          'logged <b>$1</b>',
        );
      } else if (
        sentences[0].includes('System auto-assigned infringement for editing your time entries')
      ) {
        sentences[0] = sentences[0].replace(
          /time entries <(\d+)>\s*times/i,
          'time entries <b>$1 times</b>',
        );
        emailDescription = sentences.join('.');
      } else if (sentences[0].includes('System auto-assigned infringement')) {
        sentences[0] = sentences[0].replace(/(not submitting a weekly summary)/gi, '<b>$1</b>');
        sentences[0] = sentences[0].replace(
          /(not meeting weekly volunteer time commitment)/gi,
          '<b>$1</b>',
        );
        emailDescription = sentences.join('.');
        emailDescription = emailDescription.replace(
          /logged (\d+(\.\d+)?\s*hours)/i,
          'logged <b>$1</b>',
        );
      } else {
        emailDescription = `<b>${infringement.description}<b>`;
      }
    }
    // add administrative content
    const text = `Dear <b>${firstName}</b>,
        <p>Oops, it looks like something happened and you’ve managed to get a blue square.</p>
        <p><b>Date Assigned:</b> ${moment(new Date(infringement.date)).format('M-D-YYYY')}</p>\
        <p><b>Description:</b> ${emailDescription}</p>
        ${descrInfringement}
        ${finalParagraph}
        <p>With Gratitude,<p>
        <p>One Community Admin Team</p>
        <!-- Adding multiple non-breaking spaces -->
          &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
        <hr style="border-top: 1px dashed #000;"/>
        <p><b>ADMINISTRATIVE DETAILS:</b></p>
        <p><b>Start Date:</b> ${administrativeContent.startDate}</p>
        <p><b>Name:</b> ${administrativeContent.isClosingOut ? `${CLOSING_OUT_LABEL} ` : ''}${firstName} ${lastName}</p>
        <p><b>Role:</b> ${administrativeContent.role}</p>
        <p><b>Title:</b> ${administrativeContent.userTitle || 'Volunteer'} </p>
        <p><b>Previous Blue Square Reasons: </b></p>
        ${administrativeContent.historyInfringements}`;

    return text;
  };

  /**
   * This function will send out an email listing all users that have a summary provided for a specific week.
   * A week is represented by an weekIndex: 0, 1, 2 or 3, where 0 is the most recent and 3 the oldest.
   * It relies on the function weeklySummaries(startWeekIndex, endWeekIndex) to get the weekly summaries for the specific week.
   * In this case both the startWeekIndex and endWeekIndex are set to 1 to get the last weeks' summaries for all users.
   *
   * @param {int} [weekIndex=1] Numbered representation of a week where 0 is the most recent and 3 the oldest.
   *
   * @return {void}
   */
  const emailWeeklySummariesForAllUsers = async (weekIndex = 1) => {
    const currentFormattedDate = moment().tz(COMPANY_TZ).format();
    /* eslint-disable no-undef */
    logger.logInfo(
      `Job for emailing all users' weekly summaries starting at ${currentFormattedDate}`,
    );

    const emails = [];
    let mappedResults; // this contains the emails

    try {
      const results = await reportHelper.weeklySummaries(weekIndex, weekIndex);
      // checks for userProfiles who are eligible to receive the weeklySummary Reports
      await userProfile
        .find({ getWeeklyReport: true }, { email: 1, teamCode: 1, _id: 0 })
        // eslint-disable-next-line no-shadow
        .then((results) => {
          mappedResults = results.map((ele) => ele.email);
          mappedResults.push('onecommunityglobal@gmail.com', 'onecommunityhospitality@gmail.com');
          mappedResults = mappedResults.toString();
        });

      let emailBody = '<h2>Weekly Summaries for all active users:</h2>';

      const weeklySummaryNotProvidedMessage =
        '<div><b>Weekly Summary:</b> <span style="color: red;"> Not provided! </span> </div>';

      const weeklySummaryNotRequiredMessage =
        '<div><b>Weekly Summary:</b> <span style="color: green;"> Not required for this user </span></div>';

      results.sort((a, b) =>
        `${a.firstName} ${a.lastName}`.localeCompare(`${b.firstName} ${b.lastName}`),
      );

      // After:
      for (const result of results) {
        const {
          firstName,
          lastName,
          email,
          weeklySummaries,
          mediaUrl,
          adminLinks,
          weeklySummariesCount,
          weeklycommittedHours,
          weeklySummaryOption,
          teamCode,
        } = result;

        if (email !== undefined && email !== null) {
          emails.push(email);
        }

        const hoursLogged = result.totalSeconds[0] / 3600 || 0;

        const mediaUrlLink = mediaUrl ? `<a href="${mediaUrl}">${mediaUrl}</a>` : 'Not provided!';
        const teamCodeStr = teamCode ? `${teamCode}` : 'X-XXX';
        const googleDocLinkValue =
          adminLinks?.length > 0
            ? adminLinks.find((link) => link.Name === 'Google Doc' && link.Link)
            : null;

        const googleDocLink = googleDocLinkValue
          ? `<a href="${googleDocLinkValue.Link}">${googleDocLinkValue.Link}</a>`
          : null;

        let weeklySummaryMessage = weeklySummaryNotProvidedMessage;
        const colorStyle = (() => {
          switch (weeklySummaryOption) {
            case 'Team':
              return 'style="color: magenta;"';
            case 'Not Required':
              return 'style="color: green"';
            case 'Required':
              return '';
            default:
              return result.weeklySummaryNotReq ? 'style="color: green"' : '';
          }
        })();

        if (Array.isArray(weeklySummaries) && weeklySummaries[0]) {
          const { dueDate, summary } = weeklySummaries[0];
          if (summary) {
            weeklySummaryMessage = `
        <div>
          <b>Weekly Summary</b>
          (for the week ending on <b>${moment(dueDate).tz(COMPANY_TZ).format('YYYY-MMM-DD')}</b>):
        </div>
        <div data-pdfmake="{&quot;margin&quot;:[20,0,20,0]}" ${colorStyle}>
          ${summary}
        </div>
      `;
          } else if (
            weeklySummaryOption === 'Not Required' ||
            (!weeklySummaryOption && result.weeklySummaryNotReq)
          ) {
            weeklySummaryMessage = weeklySummaryNotRequiredMessage;
          }
        }

        emailBody += `
        \n
        <div style="padding: 20px 0; margin-top: 5px; border-bottom: 1px solid #828282;">
          <b>Name:</b> ${firstName} ${lastName}
          <p><b>Team Code:</b> ${teamCodeStr || 'X-XXX'}</p>
          <p><b>Media URL:</b> ${mediaUrlLink || '<span style="color: red;">Not provided!</span>'}</p>
          <p><b>Google Doc Link:</b> ${googleDocLink || '<span style="color: red;">Not provided!</span>'}</p>
          ${
            weeklySummariesCount === 8
              ? `<p style="color: blue;"><b>Total Valid Weekly Summaries: ${weeklySummariesCount}</b></p>`
              : `<p><b>Total Valid Weekly Summaries</b>: ${weeklySummariesCount || 'No valid submissions yet!'}</p>`
          }
          ${
            hoursLogged >= weeklycommittedHours
              ? `<p><b>Hours logged</b>: ${hoursLogged.toFixed(2)} / ${weeklycommittedHours}</p>`
              : `<p style="color: red;"><b>Hours logged</b>: ${hoursLogged.toFixed(2)} / ${weeklycommittedHours}</p>`
          }
          ${weeklySummaryMessage}
        </div>`;
      }

      // Necessary because our version of node is outdated
      // and doesn't have String.prototype.replaceAll
      let emailString = [...new Set(emails)].toString();
      while (emailString.includes(',')) {
        emailString = emailString.replace(',', '\n');
      }
      while (emailString.includes('\n')) {
        emailString = emailString.replace('\n', ', ');
      }

      emailBody += `\n
        <div>
          <h3>Emails</h3>
          <p>
            ${emailString}
          </p>
        </div>
      `;

      const mailList = mappedResults;

      emailSender(
        mailList,
        'Weekly Summaries for all active users...',
        emailBody,
        null,
        null,
        emailString,
      );
    } catch (err) {
      logger.logException(err);
    }
  };

  /**
   * This function will process the weeklySummaries array in the following way:
   *  1 ) Push a new (blank) summary at the beginning of the array.
   *  2 ) Always maintains 4 items in the array where each item represents a summary for a given week.
   *
   * @param {ObjectId} personId This is mongoose.Types.ObjectId object.
   */
  const processWeeklySummariesByUserId = function (personId) {
    userProfile
      .findByIdAndUpdate(personId, {
        $push: {
          weeklySummaries: {
            $each: [
              {
                dueDate: moment().tz(COMPANY_TZ).endOf('week'),
                summary: '',
              },
            ],
            $position: 0,
            $slice: 4,
          },
        },
      })
      .catch((error) => logger.logException(error));
  };

  /**
   * This function is called by a cron job to do 3 things to all active users:
   *  1 ) Determine whether there's been an infringement for the weekly summary for last week.
   *  2 ) Determine whether there's been an infringement for the time not met for last week.
   *  3 ) Call the processWeeklySummariesByUserId(personId) to process the weeklySummaries array.
   */
  // ─── Helper: build history infringements HTML ───────────────────────────────
  const buildHistoryInfringements = (oldInfringements) => {
    if (!oldInfringements.length) return 'No Previous Infringements.';

    return oldInfringements
      .map((item, index) => {
        let enhancedDescription;
        if (item.description) {
          let sentences = item.description.split('.');
          const dateRegex =
            /in the week starting Sunday (\d{4})-(\d{2})-(\d{2}) and ending Saturday (\d{4})-(\d{2})-(\d{2})/g;
          sentences = sentences.map((sentence) =>
            sentence.replace(dateRegex, (match, year1, month1, day1, year2, month2, day2) => {
              const startDate = moment(`${year1}-${month1}-${day1}`, 'YYYY-MM-DD').format(
                'M-D-YYYY',
              );
              const endDate = moment(`${year2}-${month2}-${day2}`, 'YYYY-MM-DD').format('M-D-YYYY');
              return `in the week starting Sunday ${startDate} and ending Saturday ${endDate}`;
            }),
          );
          if (sentences[0].includes('System auto-assigned infringement for two reasons')) {
            sentences[0] = sentences[0].replace(
              /(not meeting weekly volunteer time commitment as well as not submitting a weekly summary)/gi,
              '<span style="color: blue;"><b>$1</b></span>',
            );
            enhancedDescription = sentences.join('.');
            enhancedDescription = enhancedDescription.replace(
              /logged (\d+(\.\d+)?\s*hours)/i,
              'logged <span style="color: blue;"><b>$1</b></span>',
            );
          } else if (
            sentences[0].includes('System auto-assigned infringement for editing your time entries')
          ) {
            sentences[0] = sentences[0].replace(
              /time entries <(\d+)>\s*times/i,
              'time entries <b>$1 times</b>',
            );
            enhancedDescription = sentences.join('.');
          } else if (sentences[0].includes('System auto-assigned infringement')) {
            sentences[0] = sentences[0].replace(
              /(not submitting a weekly summary)/gi,
              '<span style="color: blue;"><b>$1</b></span>',
            );
            sentences[0] = sentences[0].replace(
              /(not meeting weekly volunteer time commitment)/gi,
              '<span style="color: blue;"><b>$1</b></span>',
            );
            enhancedDescription = sentences.join('.');
            enhancedDescription = enhancedDescription.replace(
              /logged (\d+(\.\d+)?\s*hours)/i,
              'logged <span style="color: blue;"><b>$1</b></span>',
            );
          } else {
            enhancedDescription = `<span style="color: blue;"><b>${item.description}</b></span>`;
          }
        }
        return `<p>${index + 1}. Date: <span style="color: blue;"><b>${moment(item.date).format('M-D-YYYY')}</b></span>, Description: ${enhancedDescription}</p>`;
      })
      .join('');
  };

  // ─── Helper: determine if user is new ───────────────────────────────────────
  const checkIsNewUser = (person, timeSpent, pdtStartOfLastWeek, pdtEndOfLastWeek) => {
    const userStartDate = moment(person.startDate);

    if (
      person.totalTangibleHrs === 0 &&
      person.totalIntangibleHrs === 0 &&
      timeSpent === 0 &&
      userStartDate.isAfter(pdtStartOfLastWeek) &&
      timeUtils.getDayOfWeekStringFromUTC(person.startDate) > 2 // only Wednesday+ gets a pass
    ) {
      return true;
    }

    if (
      userStartDate.isAfter(pdtEndOfLastWeek) ||
      (userStartDate.isAfter(pdtStartOfLastWeek) &&
        userStartDate.isBefore(pdtEndOfLastWeek) &&
        timeUtils.getDayOfWeekStringFromUTC(person.startDate) > 2) // ← > 2 means after Tuesday
    ) {
      return true;
    }

    return false;
  };

  // ─── Helper: build infringement description ──────────────────────────────────
  const buildInfringementDescription = (
    person,
    timeNotMet,
    hasWeeklySummary,
    hasTimeOffRequest,
    requestForTimeOffreason,
    timeSpent,
    weeklycommittedHours,
    coreTeamExtraHour,
    oldInfringements,
    pdtStartOfLastWeek,
    pdtEndOfLastWeek,
  ) => {
    if (hasTimeOffRequest) return requestForTimeOffreason;

    const startStr = pdtStartOfLastWeek.format('dddd M-D-YYYY');
    const endStr = pdtEndOfLastWeek.format('dddd M-D-YYYY');
    const loggedStr = timeSpent.toFixed(2);
    const ordinal = moment.localeData().ordinal(oldInfringements.length + 1);

    if (timeNotMet && !hasWeeklySummary) {
      if (person.role === 'Core Team') {
        return `System auto-assigned infringement for two reasons: not meeting weekly volunteer time commitment as well as not submitting a weekly summary. In the week starting ${startStr} and ending ${endStr}, you logged ${loggedStr} hours against a committed effort of ${person.weeklycommittedHours} hours + ${person.missedHours ?? 0} hours owed for last week + ${coreTeamExtraHour} hours owed for this being your ${ordinal} blue square. So you should have completed ${weeklycommittedHours + coreTeamExtraHour} hours and you completed ${loggedStr} hours.`;
      }
      return `System auto-assigned infringement for two reasons: not meeting weekly volunteer time commitment as well as not submitting a weekly summary. For the hours portion, you logged ${loggedStr} hours against a committed effort of ${weeklycommittedHours} hours in the week starting ${startStr} and ending ${endStr}.`;
    }

    if (timeNotMet) {
      if (person.role === 'Core Team') {
        return `System auto-assigned infringement for not meeting weekly volunteer time commitment. In the week starting ${startStr} and ending ${endStr}, you logged ${loggedStr} hours against a committed effort of ${person.weeklycommittedHours} hours + ${person.missedHours ?? 0} hours owed for last week + ${coreTeamExtraHour} hours owed for this being your ${ordinal} blue square. So you should have completed ${weeklycommittedHours + coreTeamExtraHour} hours and you completed ${loggedStr} hours.`;
      }
      return `System auto-assigned infringement for not meeting weekly volunteer time commitment. You logged ${loggedStr} hours against a committed effort of ${weeklycommittedHours} hours in the week starting ${startStr} and ending ${endStr}.`;
    }

    return `System auto-assigned infringement for not submitting a weekly summary for the week starting ${startStr} and ending ${endStr}.`;
  };

  // ─── Helper: update category tangible hours ──────────────────────────────────
  const updateCategoryTangibleHrs = async (personId, categories) => {
    if (!Array.isArray(categories) || categories.length === 0) return false;

    await userProfile.findOneAndUpdate(
      { _id: personId, categoryTangibleHrs: { $exists: false } },
      { $set: { categoryTangibleHrs: [] } },
    );

    for (const elem of categories) {
      if (elem._id == null) elem._id = 'Other';

      const updated = await userProfile.findOneAndUpdate(
        { _id: personId, 'categoryTangibleHrs.category': elem._id },
        { $inc: { 'categoryTangibleHrs.$.hrs': elem.timeSpent_hrs } },
        { new: true },
      );

      if (!updated) {
        await userProfile.findOneAndUpdate(
          { _id: personId, 'categoryTangibleHrs.category': { $ne: elem._id } },
          { $addToSet: { categoryTangibleHrs: { category: elem._id, hrs: elem.timeSpent_hrs } } },
        );
      }
    }
    return true;
  };

  // ─── Helper: process a single user ───────────────────────────────────────────
  const processUserForBlueSquare = async (
    user,
    pdtStartOfLastWeek,
    pdtEndOfLastWeek,
    emailsCCs,
    emailsBCCs,
    emailQueue,
    usersRequiringBlueSqNotification,
  ) => {
    const person = user;
    const personId = mongoose.Types.ObjectId(user._id);

    // Check weekly summary before it gets shifted
    const hasWeeklySummaryInitial =
      Array.isArray(user.weeklySummaries) &&
      user.weeklySummaries.length > 0 &&
      !!user.weeklySummaries[0].summary;

    await processWeeklySummariesByUserId(personId);

    const results = await dashboardHelper.laborthisweek(
      personId,
      pdtStartOfLastWeek,
      pdtEndOfLastWeek,
    );
    if (!Array.isArray(results) || results.length === 0) {
      console.log(`⚠️ No laborThisWeek results for user ${personId}`);
    }
    const timeSpent = results?.[0]?.timeSpent_hrs ?? 0;
    const weeklycommittedHours = user.weeklycommittedHours + (user.missedHours ?? 0);
    const timeNotMet = timeSpent < weeklycommittedHours;
    const timeRemaining = weeklycommittedHours - timeSpent;
    const isNewUser = checkIsNewUser(person, timeSpent, pdtStartOfLastWeek, pdtEndOfLastWeek);

    const updateResult = await userProfile.findByIdAndUpdate(
      personId,
      {
        $inc: { totalTangibleHrs: timeSpent || 0 },
        $max: { personalBestMaxHrs: timeSpent || 0 },
        $push: { savedTangibleHrs: { $each: [timeSpent || 0], $slice: -200 } },
        $set: { lastWeekTangibleHrs: timeSpent || 0 },
      },
      { new: true },
    );

    const hasWeeklySummary =
      hasWeeklySummaryInitial ||
      updateResult?.weeklySummaryOption === 'Not Required' ||
      !!updateResult?.weeklySummaryNotReq;

    // Collect recent infringements (within last year)
    const cutOffDate = moment().subtract(1, 'year');
    const oldInfringements = [];
    for (const inf of updateResult?.infringements ?? []) {
      if (moment(inf.date).diff(cutOffDate) >= 0) {
        oldInfringements.push(inf);
      } else {
        continue;
      }
    }

    if (oldInfringements.length) {
      await userProfile.findByIdAndUpdate(
        personId,
        { $push: { oldInfringements: { $each: oldInfringements, $slice: -10 } } },
        { new: true },
      );
    }

    const historyInfringements = buildHistoryInfringements(oldInfringements);
    const coreTeamExtraHour = Math.max(0, oldInfringements.length + 1 - 5);

    const utcStartMoment = moment(pdtStartOfLastWeek).add(1, 'second');
    const utcEndMoment = moment(pdtEndOfLastWeek).subtract(1, 'day').subtract(1, 'second');

    const requestsForTimeOff = await timeOffRequest.find({
      requestFor: personId,
      startingDate: { $lte: utcStartMoment },
      endingDate: { $gte: utcEndMoment },
    });

    const hasTimeOffRequest = requestsForTimeOff.length > 0;
    let requestForTimeOffreason;
    let requestForTimeOffEmailBody;

    if (hasTimeOffRequest) {
      const requestForTimeOff = requestsForTimeOff[0];
      const startingDateStr = moment(requestForTimeOff.startingDate).format('dddd M-D-YYYY');
      const endingDateStr = moment(requestForTimeOff.endingDate).format('dddd  M-D-YYYY');
      requestForTimeOffreason = requestForTimeOff.reason;
      requestForTimeOffEmailBody = `<span style="color: blue;">You had scheduled time off From ${startingDateStr}, To ${endingDateStr}, due to: <b>${requestForTimeOffreason}</b></span>`;
    }

    if (timeNotMet || !hasWeeklySummary) {
      const description = buildInfringementDescription(
        person,
        timeNotMet,
        hasWeeklySummary,
        hasTimeOffRequest,
        requestForTimeOffreason,
        timeSpent,
        weeklycommittedHours,
        coreTeamExtraHour,
        oldInfringements,
        pdtStartOfLastWeek,
        pdtEndOfLastWeek,
      );

      const infringement = {
        date: moment().utc().format('YYYY-MM-DD'),
        description,
        createdDate: hasTimeOffRequest
          ? moment(requestsForTimeOff[0].createdAt).format('YYYY-MM-DD')
          : null,
      };

      if (!isNewUser) {
        const status = await userProfile.findByIdAndUpdate(
          personId,
          { $push: { infringements: infringement } },
          { new: true },
        );

        const administrativeContent = {
          startDate: moment(person.startDate).utc().format('M-D-YYYY'),
          role: status.role,
          userTitle: status.jobTitle?.[0] ?? 'N/A',
          historyInfringements,
          isClosingOut: isClosingOut(status),
        };

        const emailBody =
          person.role === 'Core Team' && timeRemaining > 0
            ? getInfringementEmailBody(
                status.firstName,
                status.lastName,
                infringement,
                status.infringements.length,
                timeRemaining,
                coreTeamExtraHour,
                requestForTimeOffEmailBody,
                administrativeContent,
                weeklycommittedHours,
              )
            : getInfringementEmailBody(
                status.firstName,
                status.lastName,
                infringement,
                status.infringements.length,
                undefined,
                null,
                requestForTimeOffEmailBody,
                administrativeContent,
              );

        emailQueue.push({
          to: status.email,
          subject: 'New Infringement Assigned',
          body: emailBody,
          cc: emailsCCs,
          replyTo: status.email,
          bcc: emailsBCCs,
          startDate: person.startDate,
          recipientUserId: String(status._id),
          weekStart: pdtStartOfLastWeek.format('YYYY-MM-DD'),
        });
      } else if (!timeNotMet && !hasWeeklySummary) {
        usersRequiringBlueSqNotification.push(personId);
      }

      const categories = await dashboardHelper.laborThisWeekByCategory(
        personId,
        pdtStartOfLastWeek,
        pdtEndOfLastWeek,
      );
      await updateCategoryTangibleHrs(personId, categories);
    }

    if (cache.hasCache(`user-${personId}`)) {
      cache.removeCache(`user-${personId}`);
    }
  };

  // ─── Main function (now lean orchestrator) ───────────────────────────────────
  const assignBlueSquareForTimeNotMet = async (emailConfig = {}) => {
    const t0 = Date.now();
    console.log('[BlueSquare] start');
    try {
      const currentFormattedDate = moment().tz(COMPANY_TZ).format();
      logger.logInfo(
        `Job for assigning blue square for commitment not met starting at ${currentFormattedDate}`,
      );

      const pdtStartOfLastWeek = moment().tz(COMPANY_TZ).startOf('week').subtract(1, 'week');
      const pdtEndOfLastWeek = moment().tz(COMPANY_TZ).endOf('week').subtract(1, 'week');

      const query = emailConfig.targetUserId
        ? { _id: emailConfig.targetUserId }
        : { isActive: true };
      const users = await userProfile.find(
        query,
        '_id weeklycommittedHours weeklySummaries missedHours startDate role totalTangibleHrs totalIntangibleHrs',
      );

      const resolvedCCs = resolveCCs(emailConfig);

      const resolvedBCCs = await resolveBCCs(emailConfig);

      console.log('Email BCCs for blue square assignment:', resolvedBCCs);

      const emailQueue = [];
      const usersRequiringBlueSqNotification = [];

      for (let i = 0; i < users.length; i += 1) {
        if (i % 50 === 0) {
          console.log(
            `[BlueSquare] processed ${i}/${users.length} users in ${(Date.now() - t0) / 1000}s`,
          );
        }
        await processUserForBlueSquare(
          users[i],
          pdtStartOfLastWeek,
          pdtEndOfLastWeek,
          resolvedCCs,
          resolvedBCCs,
          emailQueue,
          usersRequiringBlueSqNotification,
        );
      }

      emailQueue.sort((a, b) => new Date(a.startDate) - new Date(b.startDate));
      for (const email of emailQueue) {
        await emailSender(
          email.to,
          email.subject,
          email.body,
          email.attachments ?? null,
          email.cc,
          email.replyTo,
          email.bcc,
          {
            type: 'blue_square_assignment',
            recipientUserId: email.recipientUserId,
            weekStart: email.weekStart,
          },
        );
      }

      if (usersRequiringBlueSqNotification.length > 0) {
        const senderId = await userProfile.findOne({ role: 'Owner', isActive: true }, '_id');
        await notificationService.createNotification(
          senderId._id,
          usersRequiringBlueSqNotification,
          NEW_USER_BLUE_SQUARE_NOTIFICATION_MESSAGE,
          true,
          false,
        );
      }
    } catch (err) {
      logger.logException(err);
    }

    // Process weekly summaries for inactive users
    if (!emailConfig.targetUserId) {
      try {
        const inactiveUsers = await userProfile.find({ isActive: false }, '_id');
        for (const user of inactiveUsers) {
          await processWeeklySummariesByUserId(mongoose.Types.ObjectId(user._id), false);
        }
      } catch (err) {
        logger.logException(err);
      }
    }
  };

  const applyMissedHourForCoreTeam = async () => {
    try {
      const currentDate = moment().tz(COMPANY_TZ).format();

      logger.logInfo(
        `Job for applying missed hours for Core Team members starting at ${currentDate}`,
      );

      const startOfLastWeek = moment()
        .tz(COMPANY_TZ)
        .startOf('week')
        .subtract(1, 'week')
        .format('YYYY-MM-DD');

      const endOfLastWeek = moment()
        .tz(COMPANY_TZ)
        .endOf('week')
        .subtract(1, 'week')
        .format('YYYY-MM-DD');

      const missedHours = await userProfile.aggregate(
        [
          {
            $match: {
              role: 'Core Team',
              isActive: true,
            },
          },
          {
            $lookup: {
              from: 'timeEntries',
              localField: '_id',
              foreignField: 'personId',
              pipeline: [
                {
                  $match: {
                    $expr: {
                      $and: [
                        { $eq: ['$isTangible', true] },
                        { $gte: ['$dateOfWork', startOfLastWeek] },
                        { $lte: ['$dateOfWork', endOfLastWeek] },
                      ],
                    },
                  },
                },
              ],
              as: 'timeEntries',
            },
          },
          {
            $project: {
              _id: 1,
              missedHours: {
                $let: {
                  vars: {
                    baseMissedHours: {
                      $max: [
                        {
                          $subtract: [
                            {
                              $sum: [{ $ifNull: ['$missedHours', 0] }, '$weeklycommittedHours'],
                            },
                            {
                              $divide: [
                                {
                                  $sum: {
                                    $map: {
                                      input: '$timeEntries',
                                      in: '$$this.totalSeconds',
                                    },
                                  },
                                },
                                3600,
                              ],
                            },
                          ],
                        },
                        0,
                      ],
                    },
                    infringementsAdjustment: {
                      $cond: [
                        {
                          $and: [
                            { $gt: ['$infringements', null] },
                            { $gt: [{ $size: '$infringements' }, 5] },
                          ],
                        },
                        { $subtract: [{ $size: '$infringements' }, 5] },
                        0,
                      ],
                    },
                    hasWeeklySummary: {
                      $cond: {
                        if: {
                          $and: [
                            { $isArray: '$weeklySummaries' },
                            { $gt: [{ $size: '$weeklySummaries' }, 0] },
                            {
                              $gt: [
                                { $strLenCP: { $ifNull: [{ $arrayElemAt: ['$weeklySummaries.summary', 0] }, ''] } },
                                0,
                              ],
                            },
                          ],
                        },
                        then: true,
                        else: false,
                      },
                    },
                  },
                  in: {
                    $cond: [
                      { 
                        $or: [
                          { $gt: ['$$baseMissedHours', 0] }, 
                          { $eq: ['$$hasWeeklySummary', false] }
                        ] 
                      },
                      { $add: ['$$baseMissedHours', '$$infringementsAdjustment'] },
                      '$$baseMissedHours',
                    ],
                  },
                },
              },
            },
          },
        ]
        

      );
      console.log(missedHours);
      const bulkOps = [];

      missedHours.forEach((obj) => {
        bulkOps.push({
          updateOne: {
            filter: { _id: obj._id },
            update: { missedHours: obj.missedHours },
          },
        });
      });

      await userProfile.bulkWrite(bulkOps);
    } catch (err) {
      logger.logException(err);
    }
  };

  const deleteBlueSquareAfterYear = async () => {
    const nowLA = moment().tz(COMPANY_TZ);
    logger.logInfo(`Job for deleting blue squares older than 1 year starting at ${nowLA.format()}`);
    const cutOffDate = nowLA.clone().subtract(1, 'year').format('YYYY-MM-DD');

    try {
      // Step 1: For active users, move expired infringements to oldInfringements before deleting
      const usersWithExpired = await userProfile.find(
        {
          isActive: true,
          infringements: { $elemMatch: { date: { $lte: cutOffDate } } },
        },
        '_id infringements',
      );

      for (const user of usersWithExpired) {
        const expired = user.infringements.filter((inf) => inf.date <= cutOffDate);
        if (expired.length === 0) continue;
        await userProfile.findByIdAndUpdate(user._id, {
          $push: { oldInfringements: { $each: expired } },
        });
      }

      // Step 2: Pull expired infringements from all users
      const results = await userProfile.updateMany(
        {},
        {
          $pull: {
            infringements: { date: { $lte: cutOffDate } },
          },
        },
      );

      logger.logInfo(
        `Job deleting blue squares older than 1 year finished at ${moment()
          .tz(COMPANY_TZ)
          .format()} \nResult: ${JSON.stringify(results)}`,
      );
    } catch (err) {
      logger.logException(err);
    }
  };

  const missedSummaryTemplate = (firstname) =>
    `<div style="font-family: Arial, sans-serif;">
    Good Morning ${firstname},
    <div><br></div>
    <div>When you read this, please input your summary into the software. When you do, please be sure to put it in using the tab for "Last Week".</div>
    <div><br></div>
    <div>If you also forgot to submit your weekly media files, be sure to fix that too.</div>
    <div><br></div>
    <div><strong>Reply all</strong> to this email once you've done this, so I know to review what you've submitted. Do this before tomorrow (Monday) at 3 PM (Pacific Time) and I'll remove this blue square.</div>
    <div><br></div>
    <p>With Gratitude,<p>
    <p>One Community Admin Team</p>
  </div>`;

  /**
   * Returns de-duped BCC list: override if provided, else from DB or defaults.
   */
  const resolveBCCs = async (emailConfig) => {
    if (emailConfig.bccOverride) return emailConfig.bccOverride;
    const blueSquareBCCs = await BlueSquareEmailAssignment.find().populate('assignedTo').exec();
    const fromDB =
      blueSquareBCCs.length > 0
        ? blueSquareBCCs.filter((b) => b.assignedTo?.isActive).map((b) => b.email)
        : DEFAULT_BCC_EMAILS;
    return [...new Set(fromDB)];
  };

  /**
   * Returns CC list: override if provided, else defaults.
   */
  const resolveCCs = (emailConfig) => {
    if (emailConfig.ccOverride) return emailConfig.ccOverride;
    return DEFAULT_CC_EMAILS;
  };

  /**
   * Sends a blue-square reply email with standard subject/cc/bcc.
   */
  const sendBlueSquareEmail = async (emailConfig, user, weekStart, bodyHtml, resolvedBCCs) => {
    await emailSender(
      emailConfig.emailOverride || user.email,
      `Re: New Infringement Assigned - Week of ${moment(weekStart).format('MM/DD/YYYY')}`,
      bodyHtml,
      null,
      emailConfig.ccOverride || ['jae@onecommunityglobal.org', 'onecommunityglobal@gmail.com'],
      'jae@onecommunityglobal.org',
      resolvedBCCs,
      {
        type: 'blue_square_assignment',
        recipientUserId: String(user._id),
        weekStart: moment(weekStart).format('YYYY-MM-DD'),
      },
    );
  };

  /**
   * Returns { pdtStartOfLastWeek, pdtEndOfLastWeek } for the previous PDT week.
   */
  const getLastWeekRange = () => ({
    pdtStartOfLastWeek: moment().tz(COMPANY_TZ).startOf('week').subtract(1, 'week'),
    pdtEndOfLastWeek: moment().tz(COMPANY_TZ).endOf('week').subtract(1, 'week'),
  });

  /**
   * Returns how many full months the user has been on the team (PDT-aware).
   */
  const getNumMonthsOnTeam = (user) => {
    const currentDate = moment().tz(COMPANY_TZ);
    const startDate = moment(user.startDate).tz(COMPANY_TZ);
    const startOfMonth = startDate.clone().startOf('month');
    const currentMonthStart = currentDate.clone().startOf('month');
    const daysIntoStart = startDate.diff(startOfMonth, 'days');
    const daysIntoCurrent = currentDate.diff(currentMonthStart, 'days');
    return daysIntoStart > daysIntoCurrent
      ? currentMonthStart.diff(startOfMonth, 'months') - 1
      : currentMonthStart.diff(startOfMonth, 'months');
  };

  /**
   * Returns true if user has a time-off request covering the entire last week.
   */
  const userHasTimeOff = async (userId, pdtStartOfLastWeek, pdtEndOfLastWeek) => {
    const utcStart = moment(pdtStartOfLastWeek).add(1, 'second');
    const utcEnd = moment(pdtEndOfLastWeek).subtract(1, 'day').subtract(1, 'second');
    const requests = await timeOffRequest.find({
      requestFor: userId,
      startingDate: { $lte: utcStart },
      endingDate: { $gte: utcEnd },
    });
    return requests.length > 0;
  };

  /**
   * Returns hours logged by a user in [start, end], defaulting to 0.
   */
  const getUserTimeSpent = async (userId, start, end) => {
    const results = await dashboardHelper.laborthisweek(userId, start, end);
    return results?.[0]?.timeSpent_hrs ?? 0;
  };

  const completeHoursAndMissedSummary = async (emailConfig = {}) => {
    try {
      const query = emailConfig.targetUserId
        ? { _id: emailConfig.targetUserId }
        : { isActive: true };
      const users = await userProfile.find(
        query,
        '_id weeklycommittedHours weeklySummaries missedHours email firstName weeklySummaryOption weeklySummaryNotReq',
      );

      const { pdtStartOfLastWeek, pdtEndOfLastWeek } = getLastWeekRange();
      const resolvedBCCs = await resolveBCCs(emailConfig);

      for (const user of users) {
        // 1. Does the user have a summary for last week?
        const hasWeeklySummary =
          user?.weeklySummaryOption === 'Not Required' ||
          user?.weeklySummaryNotReq ||
          (Array.isArray(user.weeklySummaries) &&
            user.weeklySummaries.length > 1 &&
            !!user.weeklySummaries[1].summary);

        if (hasWeeklySummary) continue;

        // 2. Did they meet their hours?
        const timeSpent = await getUserTimeSpent(user._id, pdtStartOfLastWeek, pdtEndOfLastWeek);
        const weeklycommittedHours = user.weeklycommittedHours + (user.missedHours ?? 0);
        if (timeSpent < weeklycommittedHours) continue;

        // 3. Do they have time off covering the week?
        if (await userHasTimeOff(user._id, pdtStartOfLastWeek, pdtEndOfLastWeek)) continue;

        await sendBlueSquareEmail(
          emailConfig,
          user,
          pdtStartOfLastWeek,
          missedSummaryTemplate(user.firstName),
          resolvedBCCs,
        );
      }
      return 'success';
    } catch (err) {
      console.error(err);
      return 'error';
    }
  };

  /**
   * Single unified auto-reply function implementing Jae's priority hierarchy.
   * Replaces inCompleteHoursEmailFunction + weeklyBlueSquareReminderFunction.
   * Sends at most ONE email per user, using the highest-priority matching template.
   *
   * Priority order:
   * 1. Met hours, missed summary → handled by completeHoursAndMissedSummary (separate)
   * 2. 4th blue square → 4TH_BLUE_SQUARE / SCHEDULED_TIME_OFF_AND_4TH_BLUE_SQUARE
   * 3. Scheduled Time Off → SCHEDULED_TIME_OFF
   * 4. 85–99% hours → MISSED_HOURS_BY_<15%
   * 5. 3rd BS, < 2 months → <2MON_THREE_BLUESQUARE
   * 6. 2nd BS, < 2 months → <2MON_TWO_BLUESQUARE
   * 7. 2nd BS, < 1 month → <1MON_TWO_BLUESQUARE
   * 8. 1st BS, < 1 month → <1MON_ONE_BLUESQUARE
   * 9. 65–84.9% hours → COMPLETED_HOURS_65%_84.9%
   * 10. 25–64.9% hours, 2+ months → COMPLETED_HOURS_25%_64.9%
   */
  const weeklyAutoReplyEmailFunction = async (emailConfig = {}) => {
    try {
      const query = emailConfig.targetUserId
        ? { _id: emailConfig.targetUserId }
        : { isActive: true };
      const users = await userProfile.find(
        query,
        '_id weeklycommittedHours missedHours email firstName lastName teams infringements startDate weeklySummaries weeklySummaryOption weeklySummaryNotReq warnings',
      );

      const currentWarningDescriptions = await currentWarnings
        .find({ activeWarning: true }, { warningTitle: 1, _id: 1, abbreviation: 1, order: 1 })
        .sort({ order: 1 });

      const { pdtStartOfLastWeek, pdtEndOfLastWeek } = getLastWeekRange();
      // Compute once — all blue squares from this Sunday's assignment run share this date
      const assignmentDate = moment().tz(COMPANY_TZ).startOf('week').format('YYYY-MM-DD');
      const resolvedBCCs = await resolveBCCs(emailConfig);

      for (const user of users) {
        const timeSpent = await getUserTimeSpent(user._id, pdtStartOfLastWeek, pdtEndOfLastWeek);
        const weeklycommittedHours = user.weeklycommittedHours + (user.missedHours ?? 0);

        // Skip users who already received a priority-1 email from
        // completeHoursAndMissedSummary() — they met hours but missed summary.
        const metHours = weeklycommittedHours > 0 && timeSpent >= weeklycommittedHours;
        const hasSummary =
          user?.weeklySummaryOption === 'Not Required' ||
          user?.weeklySummaryNotReq ||
          (Array.isArray(user.weeklySummaries) &&
            user.weeklySummaries.length > 1 &&
            !!user.weeklySummaries[1].summary);
        if (metHours && !hasSummary) continue; // handled by completeHoursAndMissedSummary

        const numMonths = getNumMonthsOnTeam(user);
        const hasTimeOff = await userHasTimeOff(user._id, pdtStartOfLastWeek, pdtEndOfLastWeek);
        const hasTodayBlueSquare = user.infringements.some(
          (inf) => inf.date === assignmentDate && inf.manuallyAssigned === false,
        );

        const templateKey = resolveAutoReplyTemplate(
          timeSpent,
          weeklycommittedHours,
          numMonths,
          user.infringements.length,
          hasTodayBlueSquare,
          hasTimeOff,
        );

        if (!templateKey) continue;

        console.log(`[autoReply] ${user.email} → ${templateKey}`);

        // Remove the blue square from the database if hours were close enough
        if (templateKey === 'MISSED_HOURS_BY_<15%' && hasSummary) {
          const WARNING_DESC = 'Blu Sq Rmvd - Hrs Close Enoug';

          const occurrence =
            (user.warnings?.filter((w) => w.description === WARNING_DESC).length ?? 0) + 1;

          let color = 'blue';
          if (occurrence === 3) color = 'yellow';
          else if (occurrence >= 4) color = 'red';
          const issueBlueSquare = occurrence >= 4;

          const newWarning = {
            _id: new mongoose.Types.ObjectId(),
            iconId: uuidv4(),
            color,
            date: assignmentDate,
            description: WARNING_DESC,
            warningId: currentWarningDescriptions.find((w) => w.warningTitle === WARNING_DESC)?._id,
          };

          const replacementSquares = issueBlueSquare
            ? [
                {
                  _id: new mongoose.Types.ObjectId(),
                  date: assignmentDate,
                  description: `Issued a blue square for an Admin having to remove past blue squares ${occurrence} times for "completing most of your hours but not all".`,
                  createdDate: moment().tz(COMPANY_TZ).format('YYYY-MM-DD'),
                  manuallyAssigned: false,
                  reason: 'missingHours',
                  reasons: ['time not met'],
                  editedBy: [],
                },
              ]
            : [];

          const updatedUser = await userProfile.findOneAndUpdate(
            {
              _id: user._id,
              // system square for this week must still exist
              infringements: {
                $elemMatch: { date: assignmentDate, manuallyAssigned: { $ne: true } },
              },
              // and this week's warning must not have been recorded yet
              warnings: {
                $not: { $elemMatch: { description: WARNING_DESC, date: assignmentDate } },
              },
            },
            [
              {
                $set: {
                  infringements: {
                    $concatArrays: [
                      {
                        $filter: {
                          input: { $ifNull: ['$infringements', []] },
                          cond: {
                            $not: {
                              $and: [
                                { $eq: ['$$this.date', assignmentDate] },
                                { $ne: ['$$this.manuallyAssigned', true] },
                              ],
                            },
                          },
                        },
                      },
                      replacementSquares, // empty unless 4th+ offense
                    ],
                  },
                  warnings: { $concatArrays: [{ $ifNull: ['$warnings', []] }, [newWarning]] },
                },
              },
              { $set: { infringementCount: { $size: '$infringements' } } },
            ],
            { new: true },
          );

          // Another run (cron/manual) already claimed this user/week, or nothing to remove
          if (!updatedUser) continue;

          // ---- State is fully committed. Emails below can fail without corrupting data ----
          try {
            const { sendEmail, size } = warningsHelper.filterWarnings(
              currentWarningDescriptions,
              updatedUser.warnings,
              newWarning.iconId,
              color,
            );
            if (sendEmail !== null) {
              const adminEmails = await getUserRoleByEmail(user);
              await warningsHelper.sendEmailToUser(
                sendEmail,
                'Removed Blue Square for Hours Close Enough',
                { firstName: user.firstName, lastName: user.lastName, email: user.email },
                {
                  firstName: MONITOR_CONTACT_CONFIG.FIRST_NAME,
                  lastName: MONITOR_CONTACT_CONFIG.LAST_NAME,
                  email: MONITOR_CONTACT_CONFIG.EMAIL,
                },
                size,
                adminEmails,
              );
            }
          } catch (err) {
            console.error(`[autoReply] warning email failed for ${user.email}:`, err);
          }

          if (issueBlueSquare) {
            try {
              await notifyInfringements(
                user.infringements || [],
                updatedUser.infringements,
                updatedUser.firstName,
                updatedUser.lastName,
                updatedUser.email,
                updatedUser.role,
                updatedUser.startDate,
                updatedUser.jobTitle ? updatedUser.jobTitle[0] : 'Member',
                updatedUser.weeklycommittedHours,
                undefined, // cc list
                updatedUser.endDate,
              );
            } catch (err) {
              console.error(`[autoReply] infringement email failed for ${user.email}:`, err);
            }
            continue; // skip the "close enough" template on a 4th+ offense
          }
        }

        await sendBlueSquareEmail(
          emailConfig,
          user,
          pdtStartOfLastWeek,
          WeeklyReminderEmailBody(templateKey, user.firstName),
          resolvedBCCs,
        );
      }
    } catch (error) {
      console.error('Error in weeklyAutoReplyEmailFunction:', error);
    }
  };

  /**
   * Picks the single highest-priority template for a user, or null if none applies.
   */
  const resolveAutoReplyTemplate = (
    timeSpent,
    weeklycommittedHours,
    numMonths,
    infringementCount,
    hasTodayBlueSquare,
    hasTimeOff,
  ) => {
    const pct = weeklycommittedHours > 0 ? timeSpent / weeklycommittedHours : 0;
    const nearMiss = pct >= 0.85 && pct < 1.0; // 85–99%
    const mediumMiss = pct >= 0.65 && pct < 0.85; // 65–84.9%
    const lowHours = pct >= 0.25 && pct < 0.65; // 25–64.9%
    const metHours = pct >= 1.0;

    // Priority 1: Met hours + missed summary → handled entirely by
    // completeHoursAndMissedSummary(). Skip those users here to avoid
    // double-emailing. They will have metHours=true and no blue square today.
    if (metHours) return null;

    // Priority 2: 4th blue square (beats all lower priorities regardless of hours bucket)
    if (infringementCount === 4 && hasTodayBlueSquare) {
      return hasTimeOff ? 'SCHEDULED_TIME_OFF_AND_4TH_BLUE_SQUARE' : '4TH_BLUE_SQUARE';
    }

    // Priority 3: Scheduled Time Off
    if (hasTimeOff && hasTodayBlueSquare) {
      return 'SCHEDULED_TIME_OFF';
    }

    // Priority 4: 85–99% hours, got a blue square today, fewer than 4 total
    if (nearMiss && hasTodayBlueSquare && infringementCount < 4) {
      return 'MISSED_HOURS_BY_<15%';
    }

    // Priorities 5–8: early-team-member patterns.
    // Only applies when a blue square was received today, no time off,
    // and not a near/medium miss (those have their own emails below).
    if (hasTodayBlueSquare && !hasTimeOff && !nearMiss && !mediumMiss) {
      // Order matters: more specific (shorter tenure) checked first
      if (infringementCount === 3 && numMonths < 2) return '<2MON_THREE_BLUESQUARE'; // P4
      if (infringementCount === 2 && numMonths < 1) return '<1MON_TWO_BLUESQUARE'; // P6 (narrower, so first)
      if (infringementCount === 2 && numMonths < 2) return '<2MON_TWO_BLUESQUARE'; // P5
      if (infringementCount === 1 && numMonths < 1) return '<1MON_ONE_BLUESQUARE'; // P7
    }

    // Priority 8: 65–84.9% hours, got a blue square today
    if (mediumMiss && hasTodayBlueSquare) {
      return 'COMPLETED_HOURS_65%_84.9%';
    }

    // Priority 9: 25–64.9% hours, 2+ months on team, got a blue square today
    if (lowHours && hasTodayBlueSquare && numMonths >= 2) {
      return 'COMPLETED_HOURS_25%_64.9%';
    }

    return null;
  };

  const WeeklyReminderEmailBody = (templateNo, firstName) => {
    switch (templateNo) {
      case 'MISSED_HOURS_BY_<15%':
        return `<div style="font-family: Arial, sans-serif;">
            Good Morning ${firstName},
            <div><br></div>
            <div>You completed close enough to your total hours for us to remove this blue square. Please be sure to complete the minimum or more of your hours from now on though.</div>
            <div><br></div>
            <p>With Gratitude,</p>
            <p>One Community Admin Team</p>
          </div>`;
      case 'COMPLETED_HOURS_65%_84.9%':
        return `<div style="font-family: Arial, sans-serif;">
            Good Morning ${firstName},
            <div><br></div>
            <div>We're checking in to see if everything is ok with you. You completed most but not all of your hours this last week. Is everything ok?</div>
            <div><br></div>
            <div>Please <strong>reply all</strong> to let us know.</div>
            <div><br></div>
            <p>With Gratitude,<p>
            <p>One Community Admin Team</p>
          </div>`;
      case 'COMPLETED_HOURS_25%_64.9%':
        return `<div style="font-family: Arial, sans-serif;">
            Good Morning ${firstName},
            <div><br></div>
            <div>This email is checking in to see if everything is ok with you. You completed some but not all of your hours this last week. Is everything ok? Is there a reason you didn't use the blue square scheduler on your Profile Page to schedule the week off?</div>
            <div><br></div>
            <div>Please <strong>reply all</strong> to let us know.</div>
            <div><br></div>
            <p>With Gratitude,</p>
            <p>One Community Admin Team</p>
          </div>`;
      case '<1MON_ONE_BLUESQUARE':
        return `<div style="font-family: Arial, sans-serif;">
            Good Morning ${firstName},
            <div><br></div>
            <div>It's very unusual for someone to get a blue square in their first few weeks on the team. This email is to check in with you to see if everything is ok and if you are still wanting to volunteer with us.</div>
            <div><br></div>
            <div>Please <strong>reply all</strong> to let us know.</div>
            <div><br></div>
            <p>With Gratitude,</p>
            <p>One Community Admin Team</p>
          </div>`;
      case '<2MON_TWO_BLUESQUARE':
        return `<div style="font-family: Arial, sans-serif;">
            Good Morning ${firstName},
            <div><br></div>
            <div>We noticed that you've received <strong>two blue squares</strong> within your first couple of months on the team, which is somewhat unusual. We're reaching out to check in, understand what happened, and see if this role still aligns with your interests, availability, and energy.</div>
            <div><br></div>
            <div>Please <strong>reply all</strong> to let us know.</div>
            <div><br></div>
            <div>Looking forward to your response.</div>
            <div><br></div>
            <p>With Gratitude,</p>
            <p>One Community Admin Team</p>
          </div>`;
      case '<1MON_TWO_BLUESQUARE':
        return `<div style="font-family: Arial, sans-serif;">
            Good Morning ${firstName},
            <div><br></div>
            <div>We noticed that you've received <strong>two blue squares</strong> within your first few weeks on the team, which is quite unusual. When this happens, we start to wonder whether this position is the right fit for you and if you still wish to continue volunteering with us.</div>
            <div><br></div>
            <div>Do you still feel this role aligns with your interests, availability, and energy? If so, what steps will you take to meet the requirements of being a One Community team member moving forward?</div>
            <div><br></div>
            <div>Please <strong>reply all</strong> to let us know your thoughts.</div>
            <div><br></div>
            <div>Looking forward to your response.</div>
            <div><br></div>
            <p>With Gratitude,</p>
            <p>One Community Admin Team</p>
          </div>`;
      case '<2MON_THREE_BLUESQUARE':
        return `<div style="font-family: Arial, sans-serif;">
            Good Morning ${firstName},
            <div><br></div>
            <div>It's very unusual for people to get 3 blue squares in less than 2 months on the team. We're writing to check in with you to see if A) everything is OK and B) if you still have the time and desire to continue with us?</div>
            <div><br></div>
            <div>Please <strong>reply all</strong> to let us know what happened and your desire/intent for continuing.</div>
            <div><br></div>
            <div>Looking forward to your response.</div>
            <div><br></div>
            <p>Sincerely,</p>
            <p>One Community Admin Team</p>
          </div>`;
      case '4TH_BLUE_SQUARE':
        return `<div style="font-family: Arial, sans-serif;">
            Good Morning ${firstName},
            <div><br></div>
            <div>We wanted to reach out because you've received <strong>four blue squares</strong>. As you may know, we allow a maximum of <strong>five</strong>, so we want to ensure you're aware that you are nearing the limit.</div>
            <div><br></div>
            <div>We appreciate your contributions and hope to see you avoiding any further blue squares. Please let us know if you have any concerns or need support in this.</div>
            <div><br></div>
            <p>With Gratitude,</p>
            <p>One Community Admin Team</p>
          </div>`;
      case 'SCHEDULED_TIME_OFF':
        return `<div style="font-family: Arial, sans-serif;">
            Good Morning ${firstName},
            <div><br></div>
            <div>Thank you for scheduling off the time you needed. Advanced notice like this is helpful and appreciated.</div>
            <div><br></div>
            <p>With Gratitude,</p>
            <p>One Community Admin Team</p>
          </div>`;
      case 'SCHEDULED_TIME_OFF_AND_4TH_BLUE_SQUARE':
        return `<div style="font-family: Arial, sans-serif;">
            Good Morning ${firstName},
            <div><br></div>
            <div>Thank you for scheduling off the time you needed. Advanced notice like this is helpful and appreciated. And as you may know, we allow a maximum of <strong>five</strong> blue squares.</div>
            <div><br></div>
            <div>This is your <strong>fourth</strong> blue square, so we want to ensure you're aware that you are nearing the limit. This means you won't be able to schedule any more time off, and you should take special care to not receive an additional blue square.</div>
            <div><br></div>
            <div>We appreciate your contributions, please let us know if you have any concerns or need support in this.</div>
            <div><br></div>
            <p>With Gratitude,<p>
            <p>One Community Admin Team</p>
          </div>`;
      default:
        console.error(`Unknown email template: ${templateNo}`);
        return null;
    }
  };

  // Will be removed once the combined function WeeklyAutoReplyEmailFunction is fully working in production

  // const inCompleteHoursEmailFunction = async (emailConfig = {}) => {
  //   try {
  //     const query = emailConfig.targetUserId
  //       ? { _id: emailConfig.targetUserId }
  //       : { isActive: true };
  //     const users = await userProfile.find(
  //       query,
  //       '_id weeklycommittedHours missedHours email firstName infringements startDate',
  //     );

  //     const { pdtStartOfLastWeek, pdtEndOfLastWeek } = getLastWeekRange();
  //     const todayDate = moment().tz(COMPANY_TZ).format('YYYY-MM-DD');
  //     const resolvedBCCs = await resolveBCCs(emailConfig);

  //     for (const user of users) {
  //       const timeSpent = await getUserTimeSpent(user._id, pdtStartOfLastWeek, pdtEndOfLastWeek);
  //       const weeklycommittedHours = user.weeklycommittedHours + (user.missedHours ?? 0);
  //       const numMonths = getNumMonthsOnTeam(user);
  //       const hasTodayBlueSquare = user.infringements.some((inf) => inf.date === todayDate);

  //       const templateKey = resolveIncompleteHoursTemplate(
  //         timeSpent,
  //         weeklycommittedHours,
  //         numMonths,
  //         user.infringements.length,
  //         hasTodayBlueSquare,
  //       );
  //       if (!templateKey) continue;

  //       await sendBlueSquareEmail(
  //         emailConfig,
  //         user,
  //         pdtStartOfLastWeek,
  //         WeeklyReminderEmailBody(templateKey, user.firstName),
  //         resolvedBCCs,
  //       );
  //     }
  //   } catch (error) {
  //     console.error('Error in inCompleteHoursEmailFunction:', error);
  //   }
  // };

  /**
   * Pure helper — picks the right template key for inCompleteHoursEmailFunction,
   * or returns null if no email should be sent.
   * Extracted to reduce cognitive complexity of the parent function.
   */
  const resolveIncompleteHoursTemplate = (
    timeSpent,
    weeklycommittedHours,
    numMonths,
    infringementCount,
    hasTodayBlueSquare,
  ) => {
    const pct = timeSpent / weeklycommittedHours;
    if (pct >= 0.85 && pct < 1 && infringementCount < 4 && hasTodayBlueSquare) {
      return 'MISSED_HOURS_BY_<15%';
    }
    if (pct >= 0.65 && pct <= 0.849) {
      return 'COMPLETED_HOURS_65%_84.9%';
    }
    if (pct >= 0.25 && pct <= 0.649 && numMonths >= 2) {
      return 'COMPLETED_HOURS_25%_64.9%';
    }
    return null;
  };

  // Will be removed once the combined function WeeklyAutoReplyEmailFunction is fully working in production

  // const weeklyBlueSquareReminderFunction = async (emailConfig = {}) => {
  //   try {
  //     const query = emailConfig.targetUserId
  //       ? { _id: emailConfig.targetUserId }
  //       : { isActive: true };
  //     const users = await userProfile.find(
  //       query,
  //       '_id weeklycommittedHours missedHours email firstName infringements startDate',
  //     );

  //     const { pdtStartOfLastWeek, pdtEndOfLastWeek } = getLastWeekRange();
  //     const todayDate = moment().tz(COMPANY_TZ).format('YYYY-MM-DD');
  //     const resolvedBCCs = await resolveBCCs(emailConfig);

  //     for (const user of users) {
  //       const timeSpent = await getUserTimeSpent(user._id, pdtStartOfLastWeek, pdtEndOfLastWeek);
  //       if (timeSpent == null) continue;

  //       const weeklycommittedHours = user.weeklycommittedHours + (user.missedHours ?? 0);
  //       const numMonths = getNumMonthsOnTeam(user);
  //       const hasTimeOff = await userHasTimeOff(user._id, pdtStartOfLastWeek, pdtEndOfLastWeek);
  //       const hasTodayBlueSquare = user.infringements.some((inf) => inf.date === todayDate);

  //       const templateKey = resolveReminderTemplate(
  //         timeSpent,
  //         weeklycommittedHours,
  //         numMonths,
  //         user.infringements.length,
  //         hasTodayBlueSquare,
  //         hasTimeOff,
  //       );
  //       if (!templateKey) continue;

  //       console.log(`Entered ${templateKey} part`);
  //       await sendBlueSquareEmail(
  //         emailConfig,
  //         user,
  //         pdtStartOfLastWeek,
  //         WeeklyReminderEmailBody(templateKey, user.firstName),
  //         resolvedBCCs,
  //       );
  //     }
  //   } catch (error) {
  //     console.error('Error in weeklyBlueSquareReminderFunction:', error);
  //   }
  // };

  /**
   * Pure helper — picks the right template key for weeklyBlueSquareReminderFunction,
   * or returns null if no email should be sent.
   * Extracted to reduce cognitive complexity of the parent function.
   */
  const resolveReminderTemplate = (
    timeSpent,
    weeklycommittedHours,
    numMonths,
    infringementCount,
    hasTodayBlueSquare,
    hasTimeOff,
  ) => {
    const pct = timeSpent / weeklycommittedHours;
    const nearMiss = pct >= 0.85 && pct < 1;
    const mediumMiss = pct >= 0.65 && pct <= 0.849;

    if (!hasTodayBlueSquare) return null;

    // 4th blue square: send regardless of time-off status, but vary the template
    if (infringementCount === 4) {
      if (nearMiss || mediumMiss) return null;
      return hasTimeOff ? 'SCHEDULED_TIME_OFF_AND_4TH_BLUE_SQUARE' : '4TH_BLUE_SQUARE';
    }

    // All other cases: skip if time-off or near/medium miss
    if (hasTimeOff || nearMiss || mediumMiss) return null;

    if (infringementCount === 1 && numMonths < 1) return '<1MON_ONE_BLUESQUARE';
    if (infringementCount === 2 && numMonths < 1) return '<1MON_TWO_BLUESQUARE';
    if (infringementCount === 2 && numMonths < 2) return '<2MON_TWO_BLUESQUARE';
    if (infringementCount === 3 && numMonths < 2) return '<2MON_THREE_BLUESQUARE';
    return null;
  };

  /**
   * Daily job: bring paused users back on the date they were paused until.
   *
   * The manual Resume button and this job have to agree about what "active"
   * means, so the fields written here mirror the ACTIVATE branch of
   * userProfileController exactly. Leaving any of them behind has real
   * consequences: a stale `reactivationDate` permanently excludes the user
   * from finalizeUserEndDates, which deliberately skips anyone who still looks
   * paused, so they could never be separated afterwards.
   */
  const reactivateUser = async () => {
    logger.logInfo(
      `Job for activating users based on scheduled re-activation date starting at ${moment()
        .tz(COMPANY_TZ)
        .format()}`,
    );

    let users;
    try {
      users = await userProfile.find(
        { isActive: false, reactivationDate: { $ne: null } },
        '_id firstName lastName email deactivatedAt reactivationDate',
      );
    } catch (err) {
      logger.logException(err, 'reactivateUser: could not load paused users');
      return;
    }

    const now = moment().tz(COMPANY_TZ);

    for (let i = 0; i < users.length; i += 1) {
      const user = users[i];

      // Per user, so one unreadable record cannot stop everybody else from
      // being reactivated.
      try {
        const reactivateOn = moment(user.reactivationDate).tz(COMPANY_TZ);
        if (!reactivateOn.isValid()) {
          logger.logInfo(`reactivateUser: skipping user ${user._id}, unreadable reactivationDate.`);
          continue;
        }

        // The date is stored as the start of the day in company time and this
        // job runs just after midnight, so "on that day" is an inclusive
        // comparison rather than a strict one.
        if (now.isBefore(reactivateOn)) continue;

        // Read before the update, because the email reports the date they were
        // paused on and the update clears it.
        const pausedOn = user.deactivatedAt;
        const recipients = await getEmailRecipientsForStatusChange(user._id);

        // The same fields the Resume button and the lifecycle Activate action
        // write, as an update document: everything except inactiveReason, which
        // is removed rather than set.
        const { inactiveReason, ...activate } = activeFields();

        // Only if the user is still in the state this job read. The list was
        // loaded before the awaits above, and an admin may have resumed,
        // re-paused or separated the user in between; matching on `_id` alone
        // would overwrite that newer change with this stale one.
        const reactivated = await userProfile.findOneAndUpdate(
          { _id: user._id, isActive: false, reactivationDate: user.reactivationDate },
          {
            $set: activate,
            $unset: { inactiveReason: '' },
          },
          { new: true },
        );

        if (!reactivated) {
          logger.logInfo(
            `reactivateUser: skipping user ${user._id}, status changed since the job started.`,
          );
          continue;
        }

        logger.logInfo(
          `User with id: ${user._id} was reactivated at ${moment().tz(COMPANY_TZ).format()}.`,
        );

        sendUserResumedEmail({
          firstName: user.firstName,
          lastName: user.lastName,
          email: user.email,
          recipients,
          pausedOn,
        });
      } catch (err) {
        logger.logException(err, `reactivateUser: failed for user ${user._id}`);
      }
    }
  };

  const notifyInfringements = async (
    original,
    current,
    firstName,
    lastName,
    emailAddress,
    role,
    startDate,
    jobTitle,
    weeklycommittedHours,
    infringementCCList,
    endDate,
  ) => {
    if (!current) return;
    const newOriginal = original.toObject();
    const newCurrent = current.toObject();
    const totalInfringements = newCurrent.length;
    let newInfringements = [];
    let historyInfringements = 'No Previous Infringements.';
    if (original.length) {
      const sortedForHistory = [...original].sort((a, b) => new Date(b.date) - new Date(a.date));

      historyInfringements = sortedForHistory
        .map((item, index) => {
          let enhancedDescription;
          if (item.description) {
            let sentences = item.description.split('.');
            const dateRegex =
              /in the week starting Sunday (\d{4})-(\d{2})-(\d{2}) and ending Saturday (\d{4})-(\d{2})-(\d{2})/g;
            sentences = sentences.map((sentence) =>
              sentence.replace(dateRegex, (match, year1, month1, day1, year2, month2, day2) => {
                const startDate = moment(`${year1}-${month1}-${day1}`, 'YYYY-MM-DD').format(
                  'M-D-YYYY',
                );
                const endDate = moment(`${year2}-${month2}-${day2}`, 'YYYY-MM-DD').format(
                  'M-D-YYYY',
                );
                return `in the week starting Sunday ${startDate} and ending Saturday ${endDate}`;
              }),
            );
            if (sentences[0].includes('System auto-assigned infringement for two reasons')) {
              sentences[0] = sentences[0].replace(
                /(not meeting weekly volunteer time commitment as well as not submitting a weekly summary)/gi,
                '<span style="color: blue;"><b>$1</b></span>',
              );
              enhancedDescription = sentences.join('.');
              enhancedDescription = enhancedDescription.replace(
                /logged (\d+(\.\d+)?\s*hours)/i,
                'logged <span style="color: blue;"><b>$1</b></span>',
              );
            } else if (
              sentences[0].includes(
                'System auto-assigned infringement for editing your time entries',
              )
            ) {
              sentences[0] = sentences[0].replace(
                /time entries <(\d+)>\s*times/i,
                'time entries <b>$1 times</b>',
              );
              enhancedDescription = sentences.join('.');
            } else if (sentences[0].includes('System auto-assigned infringement')) {
              sentences[0] = sentences[0].replace(
                /(not submitting a weekly summary)/gi,
                '<span style="color: blue;"><b>$1</b></span>',
              );
              sentences[0] = sentences[0].replace(
                /(not meeting weekly volunteer time commitment)/gi,
                '<span style="color: blue;"><b>$1</b></span>',
              );
              enhancedDescription = sentences.join('.');
              enhancedDescription = enhancedDescription.replace(
                /logged (\d+(\.\d+)?\s*hours)/i,
                'logged <span style="color: blue;"><b>$1</b></span>',
              );
            } else {
              enhancedDescription = `<span style="color: blue;"><b>${item.description}</b></span>`;
            }
          }
          return `<p>${index + 1}. Date: <span style="color: blue;"><b>${moment(new Date(item.date)).format('M-D-YYYY')}</b></span>, Description: ${enhancedDescription}</p>`;
        })
        .join('');
    }
    const administrativeContent = {
      startDate: moment(startDate).utc().format('M-D-YYYY'),
      role,
      userTitle: jobTitle,
      historyInfringements,
      isClosingOut: isClosingOut({ endDate }),
    };
    newInfringements = _.differenceWith(newCurrent, newOriginal, (arrVal, othVal) =>
      arrVal._id.equals(othVal._id),
    );

    const assignments = await BlueSquareEmailAssignment.find().populate('assignedTo').exec();
    const bccEmails = assignments.map((a) => a.email);

    const combinedCCList = [...new Set([...(infringementCCList || []), ...DEFAULT_CC_EMAILS])];
    const combinedBCCList = [...new Set([...(bccEmails || []), ...DEFAULT_BCC_EMAILS])];

    newInfringements.forEach((element) => {
      emailSender(
        emailAddress,
        'New Infringement Assigned',
        getInfringementEmailBody(
          firstName,
          lastName,
          element,
          totalInfringements,
          undefined,
          undefined,
          undefined,
          administrativeContent,
        ),
        null,
        combinedCCList,
        emailAddress,
        combinedBCCList,
        { type: 'blue_square_assignment' },
      );
    });
  };

  const replaceBadge = async function (personId, oldBadgeId, newBadgeId) {
    userProfile.updateOne(
      { _id: personId, 'badgeCollection.badge': oldBadgeId },
      {
        $set: {
          'badgeCollection.$.badge': newBadgeId,
          'badgeCollection.$.lastModified': Date.now().toString(),
          'badgeCollection.$.count': 1,
          'badgeCollection.$.earnedDate': [earnedDateBadge()],
        },
      },
      (err) => {
        if (err) {
          throw new Error(err);
        }
      },
    );
  };

  const increaseBadgeCount = async function (personId, badgeId) {
    userProfile.updateOne(
      { _id: personId, 'badgeCollection.badge': badgeId },
      {
        $inc: { 'badgeCollection.$.count': 1 },
        $set: { 'badgeCollection.$.lastModified': Date.now().toString() },
        $push: { 'badgeCollection.$.earnedDate': earnedDateBadge() },
      },
      (err) => {
        if (err) {
          // Error handled silently
        }
      },
    );
  };

  const decreaseBadgeCount = async function (personId, badgeId) {
    try {
      const result = await userProfile.updateOne(
        { _id: personId, 'badgeCollection.badge': badgeId },
        {
          $inc: { 'badgeCollection.$.count': -1 },
          $set: { 'badgeCollection.$.lastModified': Date.now().toString() },
        },
      );
    } catch (error) {
      console.error('Error decrementing badge count:', error);
    }
  };

  const addBadge = async function (personId, badgeId, count = 1, featured = false) {
    userProfile.findByIdAndUpdate(
      personId,
      {
        $push: {
          badgeCollection: {
            badge: badgeId,
            count,
            earnedDate: [earnedDateBadge()],
            featured,
            lastModified: Date.now().toString(),
          },
        },
      },
      (err) => {
        if (err) {
          throw new Error(err);
        }
      },
    );
  };

  const removeDupBadge = async function (personId, badgeId) {
    await userProfile.findByIdAndUpdate(
      personId,
      {
        $pull: {
          badgeCollection: { badge: mongoose.Types.ObjectId(badgeId) },
        },
      },
      { new: true },
      (err) => {
        if (err) {
          throw new Error(err);
        }
      },
    );
  };

  const changeBadgeCount = async function (personId, badgeId, count) {
    if (count === 0) {
      removeDupBadge(personId, badgeId);
    } else if (count) {
      // Process exisiting earned date to match the new count
      try {
        const userInfo = await userProfile.findById(personId);
        let newEarnedDate = [];
        const recordToUpdate = userInfo.badgeCollection.find(
          (item) => item.badge._id.toString() === badgeId.toString(),
        );
        if (!recordToUpdate) {
          throw new Error(
            `Failed to update badge for ${personId}. Badge not found ${badgeId.toString()}`,
          );
        }
        // If the count is the same, do nothing
        if (recordToUpdate.count === count) {
          return;
        }
        const copyOfEarnedDate = recordToUpdate.earnedDate;
        // Update: We refrain from automatically correcting the mismatch problem as we intend to preserve the original
        // earned date even when a badge is deleted. This approach ensures that a record of badges earned is maintained,
        // preventing oversight of any mismatches caused by bugs.
        if (recordToUpdate.count < count) {
          let dateToAdd = count - recordToUpdate.count;
          // if the EarnedDate count is less than the new count, add a earned date to the end of the collection
          while (dateToAdd > 0) {
            copyOfEarnedDate.push(earnedDateBadge());
            dateToAdd -= 1;
          }
        }
        newEarnedDate = [...copyOfEarnedDate];
        userProfile.updateOne(
          { _id: personId, 'badgeCollection.badge': badgeId },
          {
            $set: {
              'badgeCollection.$.count': count,
              'badgeCollection.$.lastModified': Date.now().toString(),
              'badgeCollection.$.earnedDate': newEarnedDate,
              'badgeCollection.$.hasBadgeDeletionImpact': recordToUpdate.count > count, // badge deletion impact set to true if the new count is less than the old count
            },
          },
          (err) => {
            if (err) {
              throw new Error(err);
            }
          },
        );
      } catch (err) {
        logger.logException(err);
      }
    }
  };

  // remove the last badge you earned on this streak(not including 1)

  const removePrevHrBadge = async function (personId, user, badgeCollection, hrs, weeks) {
    // Check each Streak Greater than One to check if it works
    if (weeks < 2) {
      return;
    }
    let removed = false;
    await badge
      .aggregate([
        {
          $match: {
            type: 'X Hours for X Week Streak',
            weeks: { $gt: 0, $lt: weeks },
            totalHrs: hrs,
          },
        },
        { $sort: { weeks: -1, totalHrs: -1 } },
        {
          $group: {
            _id: '$weeks',
            badges: {
              $push: { _id: '$_id', hrs: '$totalHrs', weeks: '$weeks' },
            },
          },
        },
      ])
      .then((results) => {
        results.forEach((streak) => {
          streak.badges.every((bdge) => {
            for (let i = 0; i < badgeCollection.length; i += 1) {
              if (
                badgeCollection[i].badge?.type === 'X Hours for X Week Streak' &&
                badgeCollection[i].badge?.weeks === bdge.weeks &&
                badgeCollection[i].badge?.totalHrs === hrs &&
                !removed
              ) {
                changeBadgeCount(
                  personId,
                  badgeCollection[i].badge._id,
                  badgeCollection[i].count - 1,
                );
                removed = true;
                return false;
              }
            }
            return true;
          });
        });
      });
  };

  //   'No Infringement Streak',
  const checkNoInfringementStreak = async function (personId, user, badgeCollection) {
    let badgeOfType;
    for (let i = 0; i < badgeCollection.length; i += 1) {
      if (badgeCollection[i].badge?.type === 'No Infringement Streak') {
        if (badgeOfType && badgeOfType.months <= badgeCollection[i].badge.months) {
          removeDupBadge(personId, badgeOfType._id);
          badgeOfType = badgeCollection[i].badge;
        } else if (badgeOfType && badgeOfType.months > badgeCollection[i].badge.months) {
          removeDupBadge(personId, badgeCollection[i].badge._id);
        } else if (!badgeOfType) {
          badgeOfType = badgeCollection[i].badge;
        }
      }
    }
    await badge
      .find({ type: 'No Infringement Streak' })
      .sort({ months: -1 })
      .then((results) => {
        if (!Array.isArray(results) || !results.length) {
          return;
        }

        results.every((elem) => {
          // Cannot account for time paused yet

          if (elem.months <= 12) {
            if (moment().diff(moment(user.createdDate), 'months', true) >= elem.months) {
              if (
                user.infringements.length === 0 ||
                Math.abs(
                  moment().diff(
                    moment(
                      // eslint-disable-next-line no-unsafe-optional-chaining
                      user.infringements[user.infringements?.length - 1].date,
                    ),
                    'months',
                    true,
                  ),
                ) >= elem.months
              ) {
                if (badgeOfType) {
                  if (badgeOfType._id.toString() !== elem._id.toString()) {
                    replaceBadge(
                      personId,
                      mongoose.Types.ObjectId(badgeOfType._id),
                      mongoose.Types.ObjectId(elem._id),
                    );
                  }
                  return false;
                }
                addBadge(personId, mongoose.Types.ObjectId(elem._id));
                return false;
              }
            }
          } else if (user?.infringements?.length === 0) {
            if (moment().diff(moment(user.createdDate), 'months', true) >= elem.months) {
              if (
                user.oldInfringements.length === 0 ||
                Math.abs(
                  moment().diff(
                    moment(
                      // eslint-disable-next-line no-unsafe-optional-chaining
                      user.oldInfringements[user.oldInfringements?.length - 1].date,
                    ),
                    'months',
                    true,
                  ),
                ) >=
                  elem.months - 12
              ) {
                if (badgeOfType) {
                  if (badgeOfType._id.toString() !== elem._id.toString()) {
                    replaceBadge(
                      personId,
                      mongoose.Types.ObjectId(badgeOfType._id),
                      mongoose.Types.ObjectId(elem._id),
                    );
                  }
                  return false;
                }
                addBadge(personId, mongoose.Types.ObjectId(elem._id));
                return false;
              }
            }
          }
          return true;
        });
      });
  };

  // 'Minimum Hours Multiple',
  const checkMinHoursMultiple = async function (personId, user, badgeCollection) {
    const ratio = user.lastWeekTangibleHrs / user.weeklycommittedHours;

    const badgesOfType = badgeCollection
      .map((obj) => obj.badge)
      .filter((badge) => badge.type === 'Minimum Hours Multiple');

    const availableBadges = await badge
      .find({ type: 'Minimum Hours Multiple' })
      .sort({ multiple: -1 }); // Higher multiples come first

    if (!availableBadges.length) {
      return;
    }

    for (const candidateBadge of availableBadges) {
      if (ratio < candidateBadge.multiple) {
        continue;
      }

      const alreadyHasBadge = badgesOfType.some(
        (b) => b._id.toString() === candidateBadge._id.toString(),
      );

      if (alreadyHasBadge) {
        return increaseBadgeCount(personId, mongoose.Types.ObjectId(candidateBadge._id));
      }

      // Find lowest badge lower than candidate
      const lowerBadges = badgesOfType.filter((b) => b.multiple < candidateBadge.multiple);
      const lowestLowerBadge = lowerBadges.sort((a, b) => a.multiple - b.multiple)[0];

      if (lowestLowerBadge) {
        const entry = badgeCollection.find(
          (entry) => entry.badge._id.toString() === lowestLowerBadge._id.toString(),
        );

        if (entry?.count > 1) {
          await decreaseBadgeCount(personId, mongoose.Types.ObjectId(lowestLowerBadge._id));
        } else {
          await removeDupBadge(personId, mongoose.Types.ObjectId(lowestLowerBadge._id));
        }

        return addBadge(personId, mongoose.Types.ObjectId(candidateBadge._id));
      }

      return addBadge(personId, mongoose.Types.ObjectId(candidateBadge._id));
    }
  };

  const getAllWeeksData = async (personId, user) => {
    const userId = mongoose.Types.ObjectId(personId);
    const weeksData = [];
    const currentDate = moment().tz('America/Los_Angeles');
    const startDate = moment(user.createdDate).tz('America/Los_Angeles');
    const numWeeks = Math.ceil(currentDate.diff(startDate, 'days') / 7);

    // iterate through weeks to get hours of each week
    for (let week = 1; week <= numWeeks; week += 1) {
      const pdtstart = startDate
        .clone()
        .add(week - 1, 'weeks')
        .startOf('week')
        .format('YYYY-MM-DD');
      const pdtend = startDate.clone().add(week, 'weeks').subtract(1, 'days').format('YYYY-MM-DD');
      try {
        const results = await dashboardHelper.laborthisweek(userId, pdtstart, pdtend);
        const { timeSpent_hrs: timeSpent } = results[0];
        weeksData.push(timeSpent);
      } catch (error) {
        console.error(error);
        throw error;
      }
    }
    return weeksData;
  };

  const updatePersonalMax = async (personId, user) => {
    //
    try {
      const weeksData = await getAllWeeksData(personId, user);
      const savedHours = user.savedTangibleHrs;
      const result = mergeHours(savedHours, weeksData);
      const MaxHrs = Math.max(...result);
      user.personalBestMaxHrs = MaxHrs;
      await user.save();
    } catch (error) {
      console.error(error);
    }
  };

  // 'Personal Max',
  const checkPersonalMax = async function (personId, user, badgeCollection) {
    const currentDate = moment().tz('America/Los_Angeles').format('MMM-DD-YY');
    const lastWeek = user.lastWeekTangibleHrs;

    const masterBadges = await badge.find({ type: 'Personal Max' });
    if (!masterBadges.length) return;

    const masterBadgeId = masterBadges[0]._id;

    // Collect all Personal Max badges from the user's collection
    const personalMaxBadges = badgeCollection.filter((b) => b.badge?.type === 'Personal Max');

    // Remove all duplicates beyond the first
    for (let i = 1; i < personalMaxBadges.length; i += 1) {
      await removeDupBadge(personId, personalMaxBadges[i]._id);
    }

    const badgeOfType = personalMaxBadges[0] || null;

    // Add badge if user doesn't have one yet
    if (!badgeOfType) {
      await addBadge(personId, masterBadgeId);
    }

    // Compare against all previous weeks (exclude last entry which is the current week)
    const savedHrs = user.savedTangibleHrs || [];
    const previousMax = savedHrs.length > 1 ? Math.max(...savedHrs.slice(0, -1)) : 0;

    // If last week's hours broke the personal record, update the badge's earnedDate and personalBestMaxHrs
    if (lastWeek && lastWeek > previousMax) {
      await userProfile.updateOne(
        { _id: personId, 'badgeCollection.badge': masterBadgeId },
        {
          $set: {
            'badgeCollection.$.earnedDate': [currentDate],
            'badgeCollection.$.lastModified': Date.now().toString(),
            personalBestMaxHrs: lastWeek,
          },
        },
      );
    }
  };

  // 'Most Hrs in Week'
  const checkMostHrsWeek = async function (personId, user, badgeCollection) {
    try {
      if (user.weeklycommittedHours > 0 && user.lastWeekTangibleHrs > user.weeklycommittedHours) {
        // Getting badge of type 'Most Hrs in Week'
        const results = await badge.findOne({ type: 'Most Hrs in Week' });
        if (!results) {
          console.error('No badge found for type "Most Hrs in Week"');
          return;
        }

        // Getting the max hours of all active users
        const userResults = await userProfile.aggregate([
          { $match: { isActive: true } },
          { $group: { _id: null, maxHours: { $max: '$lastWeekTangibleHrs' } } },
        ]);

        if (!userResults || userResults.length === 0) {
          console.error('No user results found');
          return;
        }

        const maxHours = userResults[0].maxHours;

        if (user.lastWeekTangibleHrs && user.lastWeekTangibleHrs >= maxHours) {
          const existingBadge = badgeCollection.find(
            (object) => object.badge.type === 'Most Hrs in Week',
          );
          if (existingBadge) {
            // console.log('Increasing badge count');
            await increaseBadgeCount(personId, mongoose.Types.ObjectId(existingBadge.badge._id));
          } else {
            // console.log('Adding badge');
            await addBadge(personId, mongoose.Types.ObjectId(results._id));
          }
        }
      }
    } catch (error) {
      console.error('Error in checkMostHrsWeek:', error);
    }
  };
  // 'X Hours in one week',
  const checkXHrsInOneWeek = async function (personId, user, badgeCollection) {
    // Set lastWeek value
    const lastWeek = user.savedTangibleHrs[user.savedTangibleHrs.length - 1];

    const badgesOfType = [];
    for (let i = 0; i < badgeCollection.length; i += 1) {
      if (badgeCollection[i].badge?.type === 'X Hours for X Week Streak') {
        badgesOfType.push(badgeCollection[i].badge);
      }
    }

    await badge
      .find({ type: 'X Hours for X Week Streak', weeks: 1 })
      .sort({ totalHrs: -1 })
      .then((results) => {
        results.every((elem) => {
          const badgeName = `${elem.totalHrs} Hours in 1 Week`;

          if (elem.totalHrs === lastWeek) {
            let theBadge = null;
            for (let i = 0; i < badgesOfType.length; i += 1) {
              if (badgesOfType[i]._id.toString() === elem._id.toString()) {
                theBadge = badgesOfType[i]._id;
                break;
              }
            }

            if (theBadge) {
              increaseBadgeCount(personId, mongoose.Types.ObjectId(theBadge));
            } else {
              addBadge(personId, mongoose.Types.ObjectId(elem._id));
            }
            return false; // Exit the loop early
          }
          return true;
        });
      })
      .catch((error) => {
        console.error('Error while fetching badges or processing results:', error);
      });
  };

  // 'X Hours for X Week Streak',
  const checkXHrsForXWeeks = async (personId, user, badgeCollection) => {
    try {
      if (user.savedTangibleHrs.length === 0) {
        console.log('No tangible hours available.');
        return;
      }

      const savedTangibleHrs = user.savedTangibleHrs;
      const currentMaxHours = savedTangibleHrs[savedTangibleHrs.length - 1];
      let streak = 0;

      for (let i = savedTangibleHrs.length - 1; i >= 0; i -= 1) {
        if (savedTangibleHrs[i] === currentMaxHours) {
          streak += 1;
        } else {
          break;
        }
      }

      if (streak === 0) {
        console.log('No valid streak found.');
        return;
      }

      if (streak === 1) {
        await checkXHrsInOneWeek(personId, user, badgeCollection);
        return;
      }

      // Fetch matching badges
      const allBadges = await badge.find({
        badgeName: {
          $in: [
            `${currentMaxHours} HOURS ${streak}-WEEK STREAK`,
            `${currentMaxHours}-Hours Streak ${streak} Weeks in a Row`,
            `${currentMaxHours} Hours Streak ${streak}-WEEk STREAK`,
            `${currentMaxHours} Hours Streak ${streak}-WEEK STREAK`,
          ],
        },
      });

      if (allBadges.length === 0) {
        return;
      }

      const newBadge = allBadges[0];

      if (!badgeCollection || !Array.isArray(badgeCollection)) {
        return;
      }

      let badgeInCollection = null;
      for (let i = 0; i < badgeCollection.length; i += 1) {
        if (!badgeCollection[i] || !badgeCollection[i].badge) continue; // Skip invalid entries

        if (badgeCollection[i].badge.badgeName === newBadge.badgeName) {
          badgeInCollection = badgeCollection[i];
          break;
        }
      }

      if (badgeInCollection) {
        await increaseBadgeCount(personId, newBadge._id);
        return;
      }

      // Loop through badgeCollection to find and handle replacements or downgrades
      for (let j = badgeCollection.length - 1; j >= 0; j -= 1) {
        const lastBadge = badgeCollection[j];

        if (!lastBadge || !lastBadge.badge) {
          continue;
        }

        if (lastBadge.badge.totalHrs === currentMaxHours) {
          // Check if the badge is eligible for downgrade or replacement
          if (lastBadge.badge.weeks < streak && lastBadge.count > 1) {
            await decreaseBadgeCount(personId, lastBadge.badge._id);

            console.log(`Adding new badge: ${newBadge.badgeName}`);
            await addBadge(personId, newBadge._id);
            return;
          }

          if (lastBadge.badge.weeks < streak) {
            await userProfile.updateOne(
              { _id: personId, 'badgeCollection.badge': lastBadge.badge._id },
              {
                $set: {
                  'badgeCollection.$.badge': newBadge._id,
                  'badgeCollection.$.lastModified': Date.now().toString(),
                  'badgeCollection.$.count': 1,
                  'badgeCollection.$.earnedDate': [earnedDateBadge()],
                },
              },
            );
            return;
          }
        }
      }

      await addBadge(personId, newBadge._id);
    } catch (error) {
      console.error('Error in checkXHrsForXWeeks function:', error);
    }
  };

  // 'Total Hrs in Category'
  const checkTotalHrsInCat = async function (personId, user, badgeCollection) {
    const hoursByCategory = user.hoursByCategory || {};
    const categories = [
      'food',
      'energy',
      'housing',
      'education',
      'society',
      'economics',
      'stewardship',
    ];

    for (const category of categories) {
      const categoryHrs = hoursByCategory[category];

      const newCatg = category.charAt(0).toUpperCase() + category.slice(1);
      const badgesInCat = badgeCollection.filter(
        (obj) => obj.badge?.type === 'Total Hrs in Category' && obj.badge?.category === newCatg,
      );

      let badgeOfType = badgesInCat.length ? badgesInCat[0].badge : null;

      // Only process one badge per category
      for (const current of badgesInCat) {
        const currBadge = current.badge;

        if (current.count > 1) {
          decreaseBadgeCount(personId, currBadge._id);
          addBadge(personId, currBadge._id);
          badgeOfType = currBadge;
          break;
        } else if (badgeOfType && badgeOfType.totalHrs > currBadge.totalHrs) {
          removeDupBadge(personId, currBadge._id);
        } else if (!badgeOfType) {
          badgeOfType = currBadge;
        }
      }

      const results = await badge
        .find({ type: 'Total Hrs in Category', category: newCatg })
        .sort({ totalHrs: -1 });

      if (!Array.isArray(results) || !results.length || !categoryHrs) {
        continue;
      }

      for (const elem of results) {
        if (categoryHrs >= 100 && categoryHrs >= elem.totalHrs) {
          const alreadyHas = badgesInCat.some(
            (b) => b.badge._id.toString() === elem._id.toString(),
          );

          if (alreadyHas) {
            increaseBadgeCount(personId, elem._id);
            break;
          }

          if (badgeOfType && badgeOfType.totalHrs < elem.totalHrs) {
            replaceBadge(personId, badgeOfType._id, elem._id);
            break;
          }

          if (!badgeOfType) {
            addBadge(personId, elem._id);
            break;
          }
        }
      }
    }
  };

  const getAllTeamMembers = async (userId) => {
    try {
      // Add match stage to filter teams containing the specified user
      const results = await Team.aggregate([
        {
          $match: {
            'members.userId': mongoose.Types.ObjectId(userId),
          },
        },
        // Unwind members to process each team member
        { $unwind: '$members' },
        {
          $lookup: {
            from: 'userProfiles',
            localField: 'members.userId',
            foreignField: '_id',
            as: 'userProfile',
          },
        },
        { $unwind: '$userProfile' },
        // Lookup badges
        {
          $lookup: {
            from: 'badges',
            localField: 'userProfile.badgeCollection.badge',
            foreignField: '_id',
            as: 'badgeDetails',
          },
        },
        // Group back by team to get team structure
        {
          $group: {
            _id: '$_id',
            teamName: { $first: '$teamName' },
            members: {
              $push: {
                userId: '$userProfile._id',
                role: '$userProfile.role',
                firstName: '$userProfile.firstName',
                lastName: '$userProfile.lastName',
                addDateTime: '$members.addDateTime',
                badgeCollection: {
                  $map: {
                    input: '$userProfile.badgeCollection',
                    as: 'badgeItem',
                    in: {
                      $mergeObjects: [
                        '$$badgeItem',
                        {
                          badge: {
                            $arrayElemAt: [
                              {
                                $filter: {
                                  input: '$badgeDetails',
                                  as: 'badge',
                                  cond: { $eq: ['$$badge._id', '$$badgeItem.badge'] },
                                },
                              },
                              0,
                            ],
                          },
                        },
                      ],
                    },
                  },
                },
              },
            },
          },
        },
      ]);

      return results; // Returns array of teams the user is in with all members
    } catch (error) {
      console.error('Error fetching team members:', error);
      throw error;
    }
  };

  const checkLeadTeamOfXplus = async function (personId, user, badgeCollection) {
    const leaderRoles = new Set(['Mentor', 'Manager', 'Administrator', 'Owner', 'Core Team']);
    // The Badges Detail doc specifies this badge for "a Manager, Core Team, or
    // Admin class", and Jae's comment there puts it as "the Users Class being
    // one of the Management classes". Core Team and Administrator were missing,
    // so no Administrator could ever earn it. Mentor is not named in the doc but
    // has always been allowed and is kept on purpose, confirmed with Sita Ram.
    // Owner is not named either and stays out, matching the previous behaviour.
    const approvedRoles = ['Mentor', 'Manager', 'Core Team', 'Administrator'];
    if (!approvedRoles.includes(user.role)) return;
    const teams = await getAllTeamMembers(personId);
    // Calculate total unique non-leader members across all teams
    const uniqueMembers = new Set();
    let totalNonLeaderMembers = 0;

    teams.forEach((team) => {
      // Filter out leaders and duplicates from each team
      const nonLeaderMembers = team.members.filter((member) => {
        if (leaderRoles.has(member.role)) return false;
        if (uniqueMembers.has(member.userId.toString())) return false;
        uniqueMembers.add(member.userId.toString());
        return true;
      });
      totalNonLeaderMembers += nonLeaderMembers.length;
    });

    let badgeOfType;
    for (let i = 0; i < badgeCollection.length; i += 1) {
      if (badgeCollection[i].badge?.type === 'Lead a team of X+') {
        if (badgeOfType && badgeOfType.people <= badgeCollection[i].badge.people) {
          await removeDupBadge(personId, badgeOfType._id);
          badgeOfType = badgeCollection[i].badge;
        } else if (badgeOfType && badgeOfType.people > badgeCollection[i].badge.people) {
          await removeDupBadge(personId, badgeCollection[i].badge._id);
        } else if (!badgeOfType) {
          badgeOfType = badgeCollection[i].badge;
        }
      }
    }
    // Get all available team size badges, sorted by people count descending
    await badge
      .find({
        type: 'Lead a team of X+',
        // At or below the team size, and never a zero-threshold record. Dev
        // holds a badge called "0 Hours for 7 Week Streak" saved with this
        // type and people: 0. Because this query takes the highest qualifying
        // badge, that record would be handed to anyone leading 1 to 4 people,
        // which is the wrong badge entirely. Guarded here rather than by
        // correcting the record, because one mistyped row should not be able
        // to award something unrelated.
        people: { $lte: totalNonLeaderMembers, $gt: 0 },
      })
      .sort({ people: -1 }) // Sort descending
      .limit(1) // Get only the highest qualifying badge
      .then((results) => {
        if (!Array.isArray(results) || !results.length) return;

        const qualifyingBadge = results[0]; // This will be the 60+ badge for a team of 65

        if (badgeOfType) {
          // If user has an existing badge
          if (
            badgeOfType._id.toString() !== qualifyingBadge._id.toString() &&
            badgeOfType.people < qualifyingBadge.people
          ) {
            replaceBadge(
              personId,
              mongoose.Types.ObjectId(badgeOfType._id),
              mongoose.Types.ObjectId(qualifyingBadge._id),
            );
          }
        } else {
          // If user doesn't have a badge yet
          addBadge(personId, mongoose.Types.ObjectId(qualifyingBadge._id));
        }
      });
  };

  const awardNewBadges = async () => {
    try {
      const users = await userProfile.find({ isActive: true }).populate('badgeCollection.badge');

      for (let i = 0; i < users.length; i += 1) {
        const user = users[i];
        const { _id, badgeCollection } = user;
        const personId = mongoose.Types.ObjectId(_id);

        await checkPersonalMax(personId, user, badgeCollection);
        await checkMostHrsWeek(personId, user, badgeCollection);
        await checkMinHoursMultiple(personId, user, badgeCollection);
        await checkTotalHrsInCat(personId, user, badgeCollection);
        await checkXHrsForXWeeks(personId, user, badgeCollection);
        await checkNoInfringementStreak(personId, user, badgeCollection);
        await checkLeadTeamOfXplus(personId, user, badgeCollection);

        // remove cache after badge asssignment.
        if (cache.hasCache(`user-${_id}`)) {
          cache.removeCache(`user-${_id}`);
        }
      }
    } catch (err) {
      logger.logException(err);
    }
  };

  const getTangibleHoursReportedThisWeekByUserId = function (personId) {
    const userId = mongoose.Types.ObjectId(personId);

    const pdtstart = moment().tz(COMPANY_TZ).startOf('week').format('YYYY-MM-DD');
    const pdtend = moment().tz(COMPANY_TZ).endOf('week').format('YYYY-MM-DD');

    return timeEntries
      .find(
        {
          personId: userId,
          dateOfWork: { $gte: pdtstart, $lte: pdtend },
          isTangible: true,
        },
        'totalSeconds',
      )
      .then((results) => {
        const totalTangibleWeeklySeconds = results.reduce(
          (acc, { totalSeconds }) => acc + totalSeconds,
          0,
        );
        return (totalTangibleWeeklySeconds / 3600).toFixed(2);
      });
  };

  const sendDeactivateEmailBody = function (
    firstName,
    lastName,
    endDate,
    email,
    recipients,
    isSet,
    reactivationDate,
    sendThreeWeeks,
    followup,
  ) {
    let subject;
    let emailBody;
    recipients.push('onecommunityglobal@gmail.com');
    recipients = recipients.toString();
    if (reactivationDate) {
      subject = `IMPORTANT: ${firstName} ${lastName} has been PAUSED in the Highest Good Network`;
      emailBody = `<p>Management, </p>

      <p>Please note that ${firstName} ${lastName} has been PAUSED in the Highest Good Network as ${moment(endDate).format('M-D-YYYY')}.</p>
      <p>For a smooth transition, Please confirm all your work with this individual has been wrapped up and nothing further is needed on their part until they return on ${moment(reactivationDate).format('M-D-YYYY')}. </p>

      <p>With Gratitude, </p>
      <p>One Community Admin Team</p>`;
      emailSender(email, subject, emailBody, null, recipients, email);
    } else if (endDate && isSet && sendThreeWeeks) {
      const subject = `IMPORTANT: The last day for ${firstName} ${lastName} has been set in the Highest Good Network`;
      const emailBody = `<p>Management, </p>

      <p>Please note that the final day for ${firstName} ${lastName} has been set in the Highest Good Network as ${moment(endDate).format('M-D-YYYY')}.</p>
      <p>This is more than 3 weeks from now, but you should still start confirming all your work is being wrapped up with this individual and nothing further will be needed on their part after this date. </p>
      <p>An additional reminder email will be sent in their final 2 weeks.</p>

      <p>With Gratitude, </p>
      <p>One Community Admin Team</p>`;
      emailSender(email, subject, emailBody, null, recipients, email);
    } else if (endDate && isSet && followup) {
      subject = `IMPORTANT: The last day for ${firstName} ${lastName} has been set in the Highest Good Network`;
      emailBody = `<p>Management, </p>

      <p>Please note that the final day for ${firstName} ${lastName} has been set in the Highest Good Network as ${moment(endDate).format('M-D-YYYY')}.</p>
      <p> This is coming up soon. For a smooth transition, please confirm all your work is wrapped up with this individual and nothing further will be needed on their part after this date. </p>

      <p>With Gratitude, </p>
      <p>One Community Admin Team</p>`;
      emailSender(email, subject, emailBody, null, recipients, email);
    } else if (endDate && isSet) {
      subject = `IMPORTANT: The last day for ${firstName} ${lastName} has been set in the Highest Good Network`;
      emailBody = `<p>Management, </p>

      <p>Please note that the final day for ${firstName} ${lastName} has been set in the Highest Good Network as ${moment(endDate).format('M-D-YYYY')}.</p>
      <p> For a smooth transition, Please confirm all your work with this individual has been wrapped up and nothing further is needed on their part. </p>

      <p>With Gratitude, </p>
      <p>One Community Admin Team</p>`;
      emailSender(email, subject, emailBody, null, recipients, email);
    } else if (endDate) {
      subject = `IMPORTANT: ${firstName} ${lastName} has been deactivated in the Highest Good Network`;
      emailBody = `<p>Management, </p>

      <p>Please note that ${firstName} ${lastName} has been made inactive in the Highest Good Network as ${moment(endDate).format('M-D-YYYY')}.</p>
      <p>For a smooth transition, Please confirm all your work with this individual has been wrapped up and nothing further is needed on their part. </p>

      <p>With Gratitude, </p>
      <p>One Community Admin Team</p>`;
      emailSender(email, subject, emailBody, null, recipients, email);
    }
  };

  const deActivateUser = async () => {
    try {
      const emailReceivers = await userProfile.find(
        { isActive: true, role: { $in: ['Owner'] } },
        '_id isActive role email',
      );
      const recipients = emailReceivers.map((receiver) => receiver.email);
      const users = await userProfile.find(
        { isActive: true, endDate: { $exists: true } },
        '_id isActive endDate isSet finalEmailThreeWeeksSent reactivationDate',
      );
      for (let i = 0; i < users.length; i += 1) {
        const user = users[i];
        const { endDate, finalEmailThreeWeeksSent } = user;
        endDate.setHours(endDate.getHours() + 7);
        // notify reminder set final day before 2 weeks
        if (
          finalEmailThreeWeeksSent &&
          moment().isBefore(moment(endDate).subtract(2, 'weeks')) &&
          moment().isAfter(moment(endDate).subtract(3, 'weeks'))
        ) {
          const id = user._id;
          const person = await userProfile.findById(id);
          const lastDay = moment(person.endDate).format('YYYY-MM-DD');
          logger.logInfo(`User with id: ${user._id}'s final Day is set at ${moment().format()}.`);
          person.teams.map(async (teamId) => {
            const managementEmails = await getTeamManagementEmail(teamId);
            if (Array.isArray(managementEmails) && managementEmails.length > 0) {
              managementEmails.forEach((management) => {
                recipients.push(management.email);
              });
            }
          });
          sendDeactivateEmailBody(
            person.firstName,
            person.lastName,
            lastDay,
            person.email,
            recipients,
            person.isSet,
            person.reactivationDate,
            false,
            true,
          );
        } else if (moment().isAfter(moment(endDate).add(1, 'days'))) {
          try {
            await userProfile.findByIdAndUpdate(
              user._id,
              user.set({
                isActive: false,
              }),
              { new: true },
            );
          } catch (err) {
            // Log the error and continue to the next user
            logger.logException(err, `Error in deActivateUser. Failed to update User ${user._id}`);
            continue;
          }
          const id = user._id;
          const person = await userProfile.findById(id);
          const lastDay = moment(person.endDate).format('YYYY-MM-DD');
          logger.logInfo(`User with id: ${user._id} was de-activated at ${moment().format()}.`);
          person.teams.map(async (teamId) => {
            const managementEmails = await getTeamManagementEmail(teamId);
            if (Array.isArray(managementEmails) && managementEmails.length > 0) {
              managementEmails.forEach((management) => {
                recipients.push(management.email);
              });
            }
          });
          sendDeactivateEmailBody(
            person.firstName,
            person.lastName,
            lastDay,
            person.email,
            recipients,
            person.isSet,
            person.reactivationDate,
            undefined,
          );
        }
      }
    } catch (err) {
      logger.logException(err, 'Unexpected error in deActivateUser');
    }
  };

  // Update by Shengwei/Peter PR767:
  /**
   *  Delete all tokens used in new user setup from database that in cancelled, expired, or used status.
   *  Data retention: 90 days
   */
  const deleteExpiredTokens = async () => {
    const ninetyDaysAgo = moment().subtract(90, 'days').toDate();
    try {
      await token.deleteMany({ isCancelled: true, expiration: { $lt: ninetyDaysAgo } });
    } catch (error) {
      /* eslint-disable no-undef */
      logger.logException(error, `Error in deleteExpiredTokens. Date ${currentDate}`);
    }
  };

  const deleteOldTimeOffRequests = async () => {
    const endOfLastWeek = moment().tz(COMPANY_TZ).endOf('week').subtract(1, 'week');

    const utcEndMoment = moment(endOfLastWeek).subtract(1, 'day').add(1, 'second');
    try {
      await timeOffRequest.deleteMany({ endingDate: { $lte: utcEndMoment } });
    } catch (error) {
      logger.logException(
        error,
        `Error deleting expired time-off requests: utcEndMoment ${utcEndMoment}`,
      );
    }
  };

  function searchForTermsInFields(data, term1, term2) {
    const lowerCaseTerm1 = term1.toLowerCase();
    const lowerCaseTerm2 = term2.toLowerCase();

    const bothTermsMatches = [];
    const term2Matches = [];

    // Check if the current data is an array
    if (Array.isArray(data)) {
      data.forEach((item) => {
        const bothTermsFound = searchForBothTerms(item, lowerCaseTerm1, lowerCaseTerm2);
        // const term2OnlyFound = searchForTerm2(item, lowerCaseTerm2);

        if (bothTermsFound) {
          bothTermsMatches.push(item); // If both terms are found, store the item
        }
        // else if (term2OnlyFound) {
        //     term2Matches.push(item); // If only term2 is found, store the item
        // }
      });

      // If matches for both terms are found, return them, else return term2 matches
      if (bothTermsMatches.length > 0) {
        return bothTermsMatches;
      }
      //  else if (term2Matches.length > 0) {
      //     return term2Matches;
      // }

      return []; // No match found, return empty array
    }

    // Recursion case for nested objects
    if (typeof data === 'object' && data !== null) {
      const result = Object.keys(data).some((key) => {
        if (typeof data[key] === 'object') {
          const found = searchForTermsInFields(data[key], lowerCaseTerm1, lowerCaseTerm2);
          return Boolean(found); // always returns boolean
        }
        return false; // MUST return boolean here
      });

      return result ? data : null;
    }
    return [];
  }

  // Helper function to check if both terms are in the string
  function searchForBothTerms(data, term1, term2) {
    if (typeof data === 'object' && data !== null) {
      const fieldsToCheck = ['src', 'alt', 'title', 'nitro_src'];
      return Object.keys(data).some((key) => {
        if (fieldsToCheck.includes(key)) {
          const stringValue = String(data[key]).toLowerCase();
          return stringValue.includes(term1) && stringValue.includes(term2); // Check if both terms are in the string
        }
        return false;
      });
    }
    return false;
  }

  // Helper function to check if only term2 is in the string
  function searchForTerm2(data, term2) {
    if (typeof data === 'object' && data !== null) {
      const fieldsToCheck = ['src', 'alt', 'title', 'nitro_src'];
      return Object.keys(data).some((key) => {
        if (fieldsToCheck.includes(key)) {
          const stringValue = String(data[key]).toLowerCase();
          return stringValue.includes(term2); // Check if only term2 is in the string
        }
        return false;
      });
    }
    return false;
  }

  async function imageUrlToPngBase64(url, maxSizeKB = 45) {
    try {
      // Fetch the image as a buffer
      const response = await axios.get(url, { responseType: 'arraybuffer' });

      if (response.status !== 200) {
        throw new Error(`Failed to fetch the image: ${response.statusText}`);
      }

      const imageBuffer = Buffer.from(response.data);

      let quality = 100; // Start with max quality
      let width = 1200; // Start with a reasonable large width
      let pngBuffer = await sharp(imageBuffer).resize({ width }).png({ quality }).toBuffer();
      let imageSizeKB = pngBuffer.length / 1024; // Convert bytes to KB

      // Try to optimize while keeping best quality
      while (imageSizeKB > maxSizeKB) {
        if (quality > 10) {
          quality -= 5; // Reduce quality gradually
        } else {
          width = Math.max(100, Math.round(width * 0.9)); // Reduce width gradually
        }

        pngBuffer = await sharp(imageBuffer)
          .resize({ width }) // Adjust width
          .png({ quality }) // Adjust quality
          .toBuffer();

        imageSizeKB = pngBuffer.length / 1024;
      }

      // Convert to Base64 and return
      return `data:image/png;base64,${pngBuffer.toString('base64')}`;
    } catch (error) {
      console.error(`An error occurred: ${error.message}`);
      return null;
    }
  }

  const fetchWithRetry = async (url, maxRetries = 2, delayTime = 300000) => {
    let attempts = 0;
    while (attempts < maxRetries) {
      try {
        const response = await axios.get(url);
        return response.data; // Return data if the request succeeds
      } catch (error) {
        attempts += 1;
        // console.error(`Attempt ${attempts} failed: ${error.message}`);
        if (attempts >= maxRetries) throw new Error(`Failed after ${maxRetries} attempts`);
        // console.log(`Retrying in ${delayTime / 1000} seconds...`);
        await delay(delayTime); // Wait for 5 minutes
      }
    }
  };

  const getProfileImagesFromWebsite = async () => {
    try {
      // Fetch the webpage with retry logic
      const htmlText = await fetchWithRetry('https://www.onecommunityglobal.org/team');
      // Load HTML into Cheerio
      const $ = cheerio.load(htmlText);
      const imgData = [];
      $('img').each((i, img) => {
        imgData.push({
          src: $(img).attr('src'),
          alt: $(img).attr('alt'),
          title: $(img).attr('title'),
          nitro_src: $(img).attr('nitro-lazy-src'),
          data_src: $(img).attr('data-src'),
        });
      });
      const users = await userProfile.find(
        { isActive: true, bioPosted: 'posted' },
        'firstName lastName email profilePic suggestedProfilePics',
      );

      await Promise.all(
        users.map(async (u) => {
          if (!u.profilePic) {
            const result = searchForTermsInFields(imgData, u.firstName, u.lastName);
            try {
              if (result.length === 1) {
                if (result[0].nitro_src !== undefined && result[0].nitro_src !== null) {
                  await userProfile.updateOne(
                    { _id: u._id },
                    { $set: { profilePic: result[0].nitro_src } },
                  );
                } else {
                  const images = result[0].src.startsWith('http')
                    ? result[0].src
                    : result[0].data_src;
                  const image = await imageUrlToPngBase64(images);
                  await userProfile.updateOne({ _id: u._id }, { $set: { profilePic: image } });
                }
              }
            } catch (error) {
              console.error(`Error updating user ${u._id}:`, error);
            }
          }
        }),
      );
    } catch (error) {
      console.error('Failed to fetch profile images:', error);
    }
  };

  const resendBlueSquareEmailsOnlyForLastWeek = async () => {
    try {
      const startOfLastWeek = moment().tz(COMPANY_TZ).startOf('week').subtract(1, 'week').toDate();
      const endOfLastWeek = moment().tz(COMPANY_TZ).endOf('week').subtract(1, 'week').toDate();

      const startStr = moment(startOfLastWeek).format('YYYY-MM-DD');
      const endStr = moment(endOfLastWeek).format('YYYY-MM-DD');

      const usersWithInfringements = await userProfile.find({
        infringements: {
          $elemMatch: {
            date: { $gte: startStr, $lte: endStr },
          },
        },
        isActive: true,
      });

      const blueSquareBCCs = await BlueSquareEmailAssignment.find().populate('assignedTo').exec();
      const emailsBCCs = blueSquareBCCs.filter((b) => b.assignedTo?.isActive).map((b) => b.email);

      for (const user of usersWithInfringements) {
        const infringement = user.infringements.find((inf) =>
          moment(inf.date).isBetween(startOfLastWeek, endOfLastWeek, null, '[]'),
        );
        if (!infringement) continue;

        // Use timeEntries (already imported at top of file)
        const results = await timeEntries.find({
          personId: user._id,
          dateOfWork: { $gte: startStr, $lte: endStr },
          isTangible: true,
        });

        const totalSeconds = results.reduce((acc, log) => acc + (log.totalSeconds || 0), 0);
        const hoursLogged = totalSeconds / 3600;
        const weeklycommittedHours = (user.weeklycommittedHours || 0) + (user.missedHours || 0);
        const timeRemaining = Math.max(weeklycommittedHours - hoursLogged, 0);

        const administrativeContent = {
          startDate: moment(user.startDate).format('M-D-YYYY'),
          role: user.role,
          userTitle: user.jobTitle?.[0] || 'Volunteer',
          historyInfringements: 'Previously assigned blue square – resend only.',
          isClosingOut: isClosingOut(user),
        };

        const emailBody =
          user.role === 'Core Team' && timeRemaining > 0
            ? getInfringementEmailBody(
                user.firstName,
                user.lastName,
                infringement,
                user.infringements.length,
                timeRemaining,
                0,
                null,
                administrativeContent,
                weeklycommittedHours,
              )
            : getInfringementEmailBody(
                user.firstName,
                user.lastName,
                infringement,
                user.infringements.length,
                undefined,
                null,
                null,
                administrativeContent,
              );

        await emailSender(
          user.email,
          '[RESEND] Blue Square Notification',
          emailBody,
          null,
          ['onecommunityglobal@gmail.com', 'jae@onecommunityglobal.org'],
          user.email,
          [...new Set(emailsBCCs)],
        );
      }
    } catch (err) {
      console.error('[Manual Resend] Error while resending:', err);
      logger.logException(err);
    }
  };

  const sendUserPausedEmail = ({ firstName, lastName, email, reactivationDate, recipients }) => {
    // The reactivation date is the day they are back, so it is the date to
    // name here. It used to carry a day added on top, which compensated for the
    // date being stored a day early.
    const returnDate = moment(reactivationDate).tz(COMPANY_TZ).format('M-D-YYYY');
    const subject = `IMPORTANT: ${firstName} ${lastName} has been PAUSED in the Highest Good Network`;

    const emailBody = `
    <p>Management,</p>
    <p>
      Please note that ${firstName} ${lastName} has been PAUSED in the Highest Good Network.
    </p>
    <p>
      Please confirm all work has been wrapped up until they return on
      <strong>${returnDate}</strong>.
    </p>
    <p>With Gratitude,<br/>One Community</p>
  `;

    emailSender(recipients, subject, emailBody, null, email);
  };

  const sendUserSeparatedEmail = ({ firstName, lastName, email, recipients, endDate }) => {
    const formattedFinalDay = moment(endDate).tz(COMPANY_TZ).format('M-D-YYYY');
    const subject = `IMPORTANT: ${firstName} ${lastName} has been deactivated in the Highest Good Network`;

    const emailBody = `
    <p>Management,</p>
    <p>
      Please note that ${firstName} ${lastName} has been DEACTIVATED and made inactive in the Highest Good Network from ${formattedFinalDay} onwards.
    </p>
    <p>
      Please confirm all work has been wrapped up and nothing further is required.
    </p>
    <p>With Gratitude,<br/>One Community</p>
  `;

    emailSender(recipients, subject, emailBody, null, email);
  };

  const sendUserActivatedEmail = ({ firstName, lastName, email, recipients }) => {
    const subject = `IMPORTANT: ${firstName} ${lastName} has been activated in the Highest Good Network`;

    const emailBody = `
    <p>Management,</p>
    <p>
      ${firstName} ${lastName} has been activated in the Highest Good Network.
    </p>
    <p>Email: ${email}</p>
    <p>With Gratitude,<br/>One Community</p>
  `;

    emailSender(recipients, subject, emailBody, null, email);
  };

  const sendUserScheduledSeparationEmail = ({
    firstName,
    lastName,
    email,
    endDate,
    recipients,
  }) => {
    const formattedFinalDay = endDate ? moment(endDate).tz(COMPANY_TZ).format('M-D-YYYY') : 'N/A';
    const subject = `IMPORTANT: ${firstName} ${lastName} has a FINAL DAY scheduled in the Highest Good Network`;

    const emailBody = `
    <p>Management,</p>
    <p>
      Please note that ${firstName} ${lastName} has a FINAL DAY scheduled in the Highest Good Network.
    </p>
    <p>
      The final day is set for <strong>${formattedFinalDay}</strong>, and they have until the end of this day to continue logging hours.
    </p>
    <p>
      Please begin wrapping up any remaining work as they will be deactivated the following day.
    </p>
    <p>With Gratitude,<br/>One Community</p>
  `;

    emailSender(recipients, subject, emailBody, null, email);
  };

  const sendUserResumedEmail = ({ firstName, lastName, email, recipients, pausedOn }) => {
    const formattedPausedOn = pausedOn
      ? moment(pausedOn).tz(COMPANY_TZ).format('M-D-YYYY')
      : 'an earlier date';
    const subject = `IMPORTANT: ${firstName} ${lastName} has been RESUMED in the Highest Good Network`;

    const emailBody = `
    <p>Management,</p>
    <p>
      Please note that ${firstName} ${lastName}, who was previously PAUSED in the Highest Good Network on 
      ${formattedPausedOn}, has now been RESUMED and is active again.
    </p>
    <p>
      ${firstName} ${lastName} will remain active until they are deactivated, paused again,
      or a final day is scheduled.
    </p>
    <p>With Gratitude,<br/>One Community</p>
  `;

    emailSender(recipients, subject, emailBody, null, email);
  };

  const sendUserReactivatedAfterSeparation = ({
    firstName,
    lastName,
    email,
    recipients,
    previousEndDate,
  }) => {
    const formattedPreviousEndDate = moment(previousEndDate).tz(COMPANY_TZ).format('M-D-YYYY');
    const subject = `IMPORTANT: ${firstName} ${lastName} has been REACTIVATED in the Highest Good Network`;

    const emailBody = `
    <p>Management,</p>
    <p>
      Please note that ${firstName} ${lastName}, who was previously DEACTIVATED from the Highest Good Network on 
      ${formattedPreviousEndDate}, has now been REACTIVATED.
    </p>
    <p>
      ${firstName} ${lastName} is currently active and will remain so until they are deactivated,
      paused, or a final day is scheduled.
    </p>
    <p>With Gratitude,<br/>One Community</p>
  `;

    emailSender(recipients, subject, emailBody, null, email);
  };

  const sendUserCancelledSeparationEmail = ({
    firstName,
    lastName,
    email,
    recipients,
    previousEndDate,
  }) => {
    const formattedPreviousEndDate = moment(previousEndDate).tz(COMPANY_TZ).format('M-D-YYYY');
    const subject = `IMPORTANT: Final Day has been CANCELLED for ${firstName} ${lastName}`;

    const emailBody = `
    <p>Management,</p>
    <p>
      Please note that the previously scheduled FINAL DAY for ${firstName} ${lastName}
      in the Highest Good Network as ${formattedPreviousEndDate} has now been REMOVED.
    </p>
    <p>
      ${firstName} ${lastName} is currently active and will remain so until they are
      deactivated, paused, or a new final day is scheduled.
    </p>
    <p>With Gratitude,<br/>One Community</p>
  `;

    emailSender(recipients, subject, emailBody, null, email);
  };

  async function finalizeUserEndDates() {
    const now = moment.tz(COMPANY_TZ);

    // 1) Only users who are scheduled for separation (still active)
    const users = await userProfile.find({
      isActive: true,
      endDate: { $ne: null },
      inactiveReason: InactiveReason.SCHEDULED_SEPARATION,
      // Safety: should not be a paused user
      reactivationDate: { $in: [null, undefined] },
    });

    console.log('Found', users.length, 'scheduled-separation users to process.');

    for (const user of users) {
      const scheduledEndMoment = moment(user.endDate).tz(COMPANY_TZ).endOf('day');
      const recipients = await getEmailRecipientsForStatusChange(user._id);

      // 2) 3-week email logic (trigger window starts at start of day, 3 weeks before endDate)
      if (
        !user.finalEmailThreeWeeksSent &&
        now.isSameOrAfter(
          moment(scheduledEndMoment)
            .subtract(WEEKS_BEFORE_END_DATE_FOR_EMAIL, 'weeks')
            .startOf('day'),
        ) &&
        now.isBefore(scheduledEndMoment) // only while still pending
      ) {
        await sendThreeWeekFinalDayEmail({
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          endDate: user.endDate, // IMPORTANT: email references scheduled endDate
          recipients,
        });

        user.finalEmailThreeWeeksSent = true;
        await user.save();
      }

      // 3) If endDate hasn't passed yet, skip finalization
      if (now.isBefore(scheduledEndMoment)) continue;

      // 4) Finalize separation
      if (user.deactivatedAt) continue; // safety check

      user.deactivatedAt = now.toDate();
      user.isActive = false;
      user.inactiveReason = InactiveReason.SEPARATED;
      user.endDate = resolveEffectiveEndDate(user).toDate();
      sendUserSeparatedEmail({
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        recipients,
        endDate: user.endDate,
      });
      await user.save();
    }
  }

  function resolveEffectiveEndDate(user) {
    // 1) endDate + lastActivityAt → earlier of the two
    if (user?.endDate && user?.lastActivityAt) {
      return moment.min(
        moment(user.endDate).tz(COMPANY_TZ),
        moment(user.lastActivityAt).tz(COMPANY_TZ),
      );
    }

    // 2) no lastActivityAt → use createdDate (normalized to COMPANY_TZ)
    if (!user?.lastActivityAt && user?.createdDate) {
      return moment.tz(user.createdDate, 'YYYY-MM-DD', COMPANY_TZ).startOf('day');
    }

    // 3) only endDate present
    if (user?.endDate) {
      return moment(user.endDate).tz(COMPANY_TZ);
    }

    // 4) only lastActivityAt present
    if (user?.lastActivityAt) {
      return moment(user.lastActivityAt).tz(COMPANY_TZ);
    }

    // 5) fallback → now
    return moment().tz(COMPANY_TZ);
  }

  const sendThreeWeekFinalDayEmail = async ({
    email,
    firstName,
    lastName,
    endDate,
    recipients,
  }) => {
    const subject = `IMPORTANT: Upcoming final day for ${firstName} ${lastName} in the Highest Good Network`;

    const formattedEndDate = moment(endDate).tz(COMPANY_TZ).format('M-D-YYYY');

    const emailBody = `
    <p>Management,</p>

    <p>
      Please note that the final day for <strong>${firstName} ${lastName}</strong>
      in the Highest Good Network is set for <strong>${formattedEndDate}</strong>.
    </p>

    <p>
      This is a reminder sent approximately three weeks in advance.
      Please begin wrapping up any remaining work and transitions with this individual.
    </p>

    <p>
      Please note that they will be actively able to log hours until the end of their final day.
    </p>

    <p>With gratitude,<br/>One Community</p>
  `;
    try {
      await emailSender(recipients, subject, emailBody, null, email, email);
    } catch (err) {
      logger.logException(err, 'Failed to send 3-week final day email');
    }
  };

  const getEmailRecipientsForStatusChange = async (userId) => {
    const emailReceivers = await userProfile.find(
      { isActive: true, role: { $in: ['Owner'] } },
      '_id isActive role email',
    );
    const recipients = emailReceivers.map((receiver) => receiver.email);

    try {
      const findUser = await userProfile.findById(userId, 'teams');
      findUser.teams.map(async (teamId) => {
        const managementEmails = await getTeamManagementEmail(teamId);
        if (Array.isArray(managementEmails) && managementEmails.length > 0) {
          managementEmails.forEach((management) => {
            recipients.push(management.email);
          });
        }
      });
    } catch (err) {
      logger.logException(err, 'Unexpected error in finding menagement team');
    }
    return recipients;
  };

  return {
    changeBadgeCount,
    getUserName,
    getTeamMembers,
    checkTeamCodeMismatch,
    validateProfilePic,
    assignBlueSquareForTimeNotMet,
    applyMissedHourForCoreTeam,
    deleteBlueSquareAfterYear,
    completeHoursAndMissedSummary,
    // inCompleteHoursEmailFunction,
    // weeklyBlueSquareReminderFunction,
    weeklyAutoReplyEmailFunction,
    reactivateUser,
    sendDeactivateEmailBody,
    deActivateUser,
    notifyInfringements,
    getInfringementEmailBody,
    emailWeeklySummariesForAllUsers,
    awardNewBadges,
    checkPersonalMax,
    checkXHrsForXWeeks,
    checkMinHoursMultiple,
    checkTotalHrsInCat,
    checkNoInfringementStreak,
    checkLeadTeamOfXplus,
    checkMostHrsWeek,
    checkXHrsInOneWeek,
    checkIsNewUser,
    updatePersonalMax,
    getAllTeamMembers,
    getAllWeeksData,
    mergeHours,
    getTangibleHoursReportedThisWeekByUserId,
    deleteExpiredTokens,
    deleteOldTimeOffRequests,
    getProfileImagesFromWebsite,
    sendUserPausedEmail,
    sendUserSeparatedEmail,
    sendUserActivatedEmail,
    sendUserScheduledSeparationEmail,
    sendUserResumedEmail,
    sendUserReactivatedAfterSeparation,
    sendUserCancelledSeparationEmail,
    finalizeUserEndDates,
    getEmailRecipientsForStatusChange,
    getUserRoleByEmail,
    getTeamManagementEmail,
    resendBlueSquareEmailsOnlyForLastWeek,
    resolveAutoReplyTemplate,
  };
};

module.exports = userHelper;
