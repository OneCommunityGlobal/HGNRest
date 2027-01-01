// src/controllers/promotionEligibilityController.js
const mongoose = require('mongoose');
const { hasPermission } = require('../utilities/permissions');
const logger = require('../startup/logger');
const cache = require('../utilities/nodeCache')();
const { ValidationError, AuthorizationError } = require('../utilities/errorHandling/customError');
const {
  resolvePrsNeeded,
  summariseWeeks,
  mongoWeekOf,
  getCurrentWeekReviews,
  reconcileWeeklyReviewCounts,
  resolveTotalReviews,
} = require('../helpers/promotionEligibilityHelper');
const { DEFAULT_REVIEWER_GROUPS, isReviewerInGroup } = require('../helpers/reviewerGroupHelper');
const { placeReviewer, isPlaceableTeam } = require('../helpers/teamPlacementHelper');
const {
  PR_RATINGS,
  QUALIFYING_REVIEW_RATINGS,
  normalisePrNumber,
  extractPrNumbersFromSummary,
  isValidRating,
  groupEntriesByWeek,
  resolvePrEntryWeek,
} = require('../helpers/prEntryHelper');
const {
  TEAM_LEADER_ROLES,
  formatWeeklyPRs,
  resolveTeamLeaderNames,
} = require('../helpers/promotionPendingHelper');
const PromotionDetail = require('../models/promotionDetail');

const ONE_WEEK_MS = 7 * 24 * 60 * 60 * 1000;

const PROMOTED_ROLE = 'Promoted Reviewer';

const PENDING_EXCLUDED_ROLES = ['Owner', 'Administrator', PROMOTED_ROLE];

// The promotion pages never list these roles
const NOT_PROMOTABLE_ROLES = ['Owner', 'Administrator'];

/**
 * Upper bound on a single bulk PR entries read. The active table is about
 * 1,600 reviewers, so this only refuses a payload the page could not have
 * produced.
 */
const MAX_REVIEWERS_PER_READ = 2000;

const toValidObjectIds = (ids) =>
  (ids || [])
    .filter((id) => mongoose.Types.ObjectId.isValid(id))
    .map((id) => mongoose.Types.ObjectId(id));

const upsertPendingPromotionDetails = async (rows) => {
  if (!rows.length) return;
  await PromotionDetail.bulkWrite(
    rows.map((row) => ({
      updateOne: {
        filter: { _id: row.reviewerId },
        update: {
          $set: {
            reviewerName: row.prReviewer,
            teamCode: row.teamCode,
            teamReviewerName: row.teamLeaderName,
            weeklyPRs: row.weeklyPRs,
          },
        },
        upsert: true,
      },
    })),
    { ordered: false },
  );
};

const buildHistoryRows = (weeklyCounts, currentWeek, prsNeeded) =>
  weeklyCounts
    .filter((entry) => !(entry.year === currentWeek.year && entry.week === currentWeek.week))
    .slice()
    .reverse()
    .map((entry) => ({
      year: entry.year,
      week: entry.week,
      reviewCount: entry.reviewCount,
      belowRequirement: prsNeeded > 0 && entry.reviewCount < prsNeeded,
    }));

const buildEligibilityDataEntry = ({
  user,
  existingRecord,
  weeklyCounts,
  totalReviews,
  currentWeek,
  now,
}) => {
  const pledgedHours = user.weeklycommittedHours || 0;
  const { prsNeeded, prsNeededSource, committedHoursChanged } = resolvePrsNeeded({
    committedHours: pledgedHours,
    existingRecord,
  });

  const { successfulWeeks, remainingWeeks, weeklyRequirementsMet } = summariseWeeks({
    weeklyCounts,
    prsNeeded,
    currentWeek,
  });
  const currentWeekReviews = getCurrentWeekReviews(weeklyCounts, currentWeek);
  const history = buildHistoryRows(weeklyCounts, currentWeek, prsNeeded);
  const isNewMember = now - new Date(user.createdDate) <= ONE_WEEK_MS;

  return {
    reviewerId: user._id,
    reviewerName: `${user.firstName} ${user.lastName}`,
    pledgedHours,
    requiredPRs: prsNeeded,
    prsNeeded,
    prsNeededSource,
    committedHoursChanged,
    totalReviews,
    currentWeek: { year: currentWeek.year, week: currentWeek.week },
    currentWeekReviews,
    reviewsThisWeek: currentWeekReviews,
    history,
    successfulWeeks,
    remainingWeeks,
    isNewMember,
    weeklyRequirementsMet,
    isPromoted: user.role === PROMOTED_ROLE,
    calculatedAt: now,
  };
};

/**
 * `HgnFormResponses` is shared by the eligibility and placement handlers.
 * `Team` is only used when previewing or applying a promotion placement.
 */
const promotionEligibilityController = function (
  UserProfile,
  TimeEntry,
  Task,
  PromotionEligibility,
  ReviewerGroup,
  Team,
  HgnFormResponses,
  PromotionPrEntry,
) {
  /**
   * Batched per-reviewer, per-week review task counts across `userIds`.
   *
   * One review task worked on in a week counts as one PR reviewed that week
   * (`$addToSet` deduplicates multiple time entries against the same task in
   * the same week). Grouped by `personId`, `year`, and `week` in a single
   * aggregation so loading the dashboard does not issue O(N) queries.
   *
   * @param {Array<mongoose.Types.ObjectId|string>} userIds
   * @returns {Promise<Map<string, Array<{year: number, week: number, reviewCount: number}>>>}
   */
  const weeklyReviewCountsByUserIds = async (userIds) => {
    const objectIds = toValidObjectIds(userIds);

    const countsByUserId = new Map();
    if (!objectIds.length || !TimeEntry || typeof TimeEntry.aggregate !== 'function') {
      return countsByUserId;
    }

    const rows = await TimeEntry.aggregate([
      {
        $match: {
          personId: { $in: objectIds },
          isTangible: true,
          taskId: { $ne: null },
        },
      },
      { $lookup: { from: 'tasks', localField: 'taskId', foreignField: '_id', as: 'taskInfo' } },
      { $unwind: '$taskInfo' },
      { $match: { 'taskInfo.taskName': { $regex: /review|pr/i } } },
      {
        $group: {
          _id: {
            personId: '$personId',
            year: { $year: { $toDate: '$dateOfWork' } },
            week: { $week: { $toDate: '$dateOfWork' } },
          },
          reviewedTaskIds: { $addToSet: '$taskId' },
        },
      },
      {
        $project: {
          _id: 0,
          personId: '$_id.personId',
          year: '$_id.year',
          week: '$_id.week',
          reviewCount: { $size: '$reviewedTaskIds' },
        },
      },
      { $sort: { personId: 1, year: -1, week: -1 } },
    ]);

    rows.forEach((row) => {
      const resolvedId = row.personId || (objectIds.length === 1 ? objectIds[0] : null);
      if (!resolvedId) return;
      const key = String(resolvedId);
      const list = countsByUserId.get(key) || [];
      list.push({
        year: row.year,
        week: row.week,
        reviewCount: row.reviewCount,
      });
      countsByUserId.set(key, list);
    });

    return countsByUserId;
  };

  /**
   * Batched completed review-task counts per user from `Task`, falling back to
   * `countDocuments` when a test double does not expose `Task.aggregate`.
   *
   * @param {Array<mongoose.Types.ObjectId|string>} userIds
   * @returns {Promise<Map<string, number>>}
   */
  const taskReviewCountsByUserIds = async (userIds) => {
    const objectIds = toValidObjectIds(userIds);
    if (!objectIds.length || !Task) return new Map();

    if (typeof Task.aggregate === 'function') {
      const rows = await Task.aggregate([
        {
          $match: {
            taskName: { $regex: /review|pr/i },
            resources: { $elemMatch: { userID: { $in: objectIds }, completedTask: true } },
          },
        },
        { $unwind: '$resources' },
        {
          $match: {
            'resources.userID': { $in: objectIds },
            'resources.completedTask': true,
          },
        },
        { $group: { _id: { userID: '$resources.userID', taskId: '$_id' } } },
        { $group: { _id: '$_id.userID', totalReviews: { $sum: 1 } } },
      ]);
      return new Map(rows.map((row) => [String(row._id), row.totalReviews]));
    }

    if (typeof Task.countDocuments === 'function') {
      const pairs = await Promise.all(
        objectIds.map(async (id) => [
          String(id),
          await Task.countDocuments({
            resources: { $elemMatch: { userID: id, completedTask: true } },
            taskName: { $regex: /review|pr/i },
          }),
        ]),
      );
      return new Map(pairs);
    }

    return new Map();
  };

  /**
   * Batched per-reviewer, per-week qualifying PR review counts from
   * `PromotionPrEntry` for weeks that have at least one rated entry up through
   * `currentWeek`.
   *
   * @param {Array<mongoose.Types.ObjectId|string>} userIds
   * @param {{year: number, week: number}} currentWeek
   * @returns {Promise<Map<string, Array<{year: number, week: number, reviewCount: number}>>>}
   */
  const gradedPrEntryCountsByUserIds = async (userIds, currentWeek) => {
    const countsByUserId = new Map();
    if (!PromotionPrEntry || typeof PromotionPrEntry.aggregate !== 'function') {
      return countsByUserId;
    }

    const objectIds = toValidObjectIds(userIds);
    if (!objectIds.length) {
      return countsByUserId;
    }

    const rows = await PromotionPrEntry.aggregate([
      {
        $match: {
          reviewerId: { $in: objectIds },
          rating: { $ne: null },
          $or: [
            { year: { $lt: currentWeek.year } },
            { year: currentWeek.year, week: { $lte: currentWeek.week } },
          ],
        },
      },
      {
        $group: {
          _id: { reviewerId: '$reviewerId', year: '$year', week: '$week' },
          reviewCount: {
            $sum: { $cond: [{ $in: ['$rating', QUALIFYING_REVIEW_RATINGS] }, 1, 0] },
          },
        },
      },
      {
        $project: {
          _id: 0,
          reviewerId: '$_id.reviewerId',
          year: '$_id.year',
          week: '$_id.week',
          reviewCount: 1,
        },
      },
      { $sort: { reviewerId: 1, year: -1, week: -1 } },
    ]);

    rows.forEach((row) => {
      const resolvedId = row.reviewerId || row._id?.reviewerId;
      if (!resolvedId) return;
      const key = String(resolvedId);
      const list = countsByUserId.get(key) || [];
      list.push({
        year: row.year ?? row._id?.year,
        week: row.week ?? row._id?.week,
        reviewCount: row.reviewCount,
      });
      countsByUserId.set(key, list);
    });

    return countsByUserId;
  };

  /**
   * Reconcile task-based weekly reviews with graded `PromotionPrEntry` reviews
   * for all `userIds` in bulk.
   */
  const reconciledReviewsByUserIds = async (userIds, currentWeek, includeTaskTotals = false) => {
    const [taskWeeklyByUserId, gradedWeeklyByUserId, taskTotalsByUserId] = await Promise.all([
      weeklyReviewCountsByUserIds(userIds),
      gradedPrEntryCountsByUserIds(userIds, currentWeek),
      includeTaskTotals ? taskReviewCountsByUserIds(userIds) : Promise.resolve(new Map()),
    ]);

    const byUserId = new Map();
    (userIds || []).forEach((userId) => {
      const key = String(userId);
      const reconciled = reconcileWeeklyReviewCounts({
        taskWeeklyCounts: taskWeeklyByUserId.get(key) || [],
        gradedWeeklyCounts: gradedWeeklyByUserId.get(key) || [],
        currentWeek,
      });
      const totalReviews = includeTaskTotals
        ? resolveTotalReviews({
            taskTotalReviews: taskTotalsByUserId.get(key) || 0,
            gradedTotalReviews: reconciled.gradedTotalReviews,
            ungradedTaskReviews: reconciled.ungradedTaskReviews,
          })
        : 0;
      byUserId.set(key, {
        weeklyCounts: reconciled.weeklyCounts,
        totalReviews,
      });
    });

    return byUserId;
  };

  const persistEligibilitySnapshots = async (eligibilityData) => {
    if (!eligibilityData.length || !PromotionEligibility) return;

    if (typeof PromotionEligibility.bulkWrite === 'function') {
      await PromotionEligibility.bulkWrite(
        eligibilityData.map((dataEntry) => ({
          updateOne: {
            filter: { reviewerId: dataEntry.reviewerId },
            update: { $set: dataEntry },
            upsert: true,
          },
        })),
        { ordered: false },
      );
      return;
    }

    if (typeof PromotionEligibility.findOneAndUpdate === 'function') {
      await Promise.all(
        eligibilityData.map((dataEntry) =>
          PromotionEligibility.findOneAndUpdate({ reviewerId: dataEntry.reviewerId }, dataEntry, {
            upsert: true,
            new: true,
          }),
        ),
      );
    }
  };

  /**
   * Resolve the "Review for This Week" group the caller asked to see.
   *
   * Returns null when the whole table is wanted, which is both the default and
   * what the All Members group means. Falls back to the spec's default ranges
   * when no group has been stored yet, so a filtered read works on a fresh
   * database without this read path writing anything.
   */
  const resolveRequestedGroup = async (groupKey) => {
    if (!groupKey || groupKey === 'all') return null;

    const stored = ReviewerGroup ? await ReviewerGroup.find({}).lean() : [];
    const groups = stored.length ? stored : DEFAULT_REVIEWER_GROUPS;

    return groups.find((group) => group.key === groupKey) || undefined;
  };

  const getPromotionEligibilityData = async (req, res) => {
    const requestor = req.body?.requestor || req.user;
    if (!(await hasPermission(requestor, 'getReports'))) {
      return res.status(403).send('You are not authorized to view promotion eligibility data.');
    }

    try {
      // One clock for the whole read, so every reviewer is measured against the
      // same "now" and two rows cannot land on different sides of a week
      // boundary partway through the loop.
      const now = new Date();
      const requestedGroupKey = req.body?.groupKey ?? req.query?.groupKey;

      // `undefined` means the key was supplied but matches nothing, which is a
      // stale dropdown on the client rather than a request for the whole table.
      const group = await resolveRequestedGroup(requestedGroupKey);
      if (group === undefined) {
        return res.status(400).send(`No reviewer group with key: ${requestedGroupKey}`);
      }

      // Promoted reviewers leave the lettered groups but stay under All
      // Members, per the spec: "Keep them in the All Members filter in case we
      // ever want to see how they did with training".
      //
      // Only an explicit `groupKey: "all"` brings them back. Omitting the key
      // keeps the exact behaviour the current page already has, so nothing
      // that exists today changes until the frontend opts in.
      const excludedRoles =
        requestedGroupKey === 'all'
          ? ['Owner', 'Administrator']
          : ['Owner', 'Administrator', PROMOTED_ROLE];

      // Reuse the questionnaire model supplied by the application router.
      const questionnaireResponses = await HgnFormResponses.find({}, 'user_id').lean();
      const questionnaireUserIds = questionnaireResponses
        .map((response) => response.user_id)
        .filter(Boolean);

      const users = await UserProfile.find(
        {
          _id: { $in: questionnaireUserIds },
          isActive: true,
          role: { $nin: excludedRoles },
        },
        '_id firstName lastName weeklycommittedHours createdDate role',
      ).lean();

      // Group membership is derived from the reviewer's name rather than stored,
      // so the filter happens here in memory before the batched review queries:
      // each query runs one aggregate for the whole scoped set rather than one
      // per reviewer.
      const scopedUsers = group ? users.filter((user) => isReviewerInGroup(user, group)) : users;
      const scopedUserIds = scopedUsers.map((user) => user._id);
      const currentWeek = mongoWeekOf(now);

      const [existingRecords, reviewsByUserId] = await Promise.all([
        PromotionEligibility.find(
          { reviewerId: { $in: scopedUserIds } },
          'reviewerId pledgedHours prsNeededOverride',
        ).lean(),
        reconciledReviewsByUserIds(scopedUserIds, currentWeek, true),
      ]);

      const recordsByReviewerId = new Map(
        existingRecords.map((record) => [String(record.reviewerId), record]),
      );

      const eligibilityData = scopedUsers.map((user) => {
        const key = String(user._id);
        const userReviews = reviewsByUserId.get(key) || { weeklyCounts: [], totalReviews: 0 };
        return buildEligibilityDataEntry({
          user,
          existingRecord: recordsByReviewerId.get(key) || null,
          weeklyCounts: userReviews.weeklyCounts,
          totalReviews: userReviews.totalReviews,
          currentWeek,
          now,
        });
      });

      await persistEligibilitySnapshots(eligibilityData);

      res.status(200).json(eligibilityData);
    } catch (error) {
      logger.logException(error, { endpoint: 'getPromotionEligibilityData' });
      res.status(500).send('Error fetching promotion eligibility data.');
    }
  };

  /**
   * Owner-only edit of a reviewer's PRs Needed figure.
   *
   * Sending a number pins the figure and stops it tracking committed hours.
   * Sending null clears the override and hands the reviewer back to the bands.
   */
  const updatePrsNeeded = async (req, res) => {
    if (req.body.requestor.role !== 'Owner') {
      return res.status(403).send('Only an Owner can edit PRs Needed.');
    }

    const { reviewerId } = req.params;
    const { prsNeeded } = req.body;

    if (!mongoose.Types.ObjectId.isValid(reviewerId)) {
      return res.status(400).send(`Invalid reviewer ID: ${reviewerId}`);
    }

    const isClearing = prsNeeded === null;
    if (!isClearing && (!Number.isInteger(prsNeeded) || prsNeeded < 0)) {
      return res
        .status(400)
        .send('prsNeeded must be a non-negative whole number, or null to clear the override.');
    }

    try {
      const updated = await PromotionEligibility.findOneAndUpdate(
        { reviewerId },
        {
          $set: {
            prsNeededOverride: isClearing ? null : prsNeeded,
            prsNeededOverrideBy: isClearing ? null : req.body.requestor.requestorId,
            prsNeededOverrideAt: isClearing ? null : new Date(),
            prsNeededSource: isClearing ? 'auto' : 'ownerOverride',
            // An override replaces the committed hours check, so any pending
            // change flag is no longer something the page should act on.
            committedHoursChanged: false,
            ...(isClearing ? {} : { prsNeeded, requiredPRs: prsNeeded }),
          },
        },
        { new: true },
      );

      // Reviewers only get a record once the dashboard has been loaded at least
      // once, so a missing one means the id is not on the table rather than that
      // the write failed.
      if (!updated) {
        return res.status(404).send('No promotion eligibility record for that reviewer.');
      }

      logger.logInfo(
        `PRs Needed for reviewer ${reviewerId} ${
          isClearing ? 'reset to automatic' : `overridden to ${prsNeeded}`
        }`,
        { action: 'updatePrsNeeded', updatedBy: req.body.requestor.requestorId },
      );

      return res.status(200).json(updated);
    } catch (error) {
      logger.logException(error, { endpoint: 'updatePrsNeeded', payload: req.body });
      return res.status(500).send('Error updating PRs Needed.');
    }
  };

  /**
   * Work out where a set of reviewers would be placed, without writing anything.
   *
   * This backs the spec's confirmation modal, which has to show the proposed
   * team for each person and let it be changed by hand before anything
   * happens. Preview and commit deliberately share `buildPlacements`, so what
   * the modal shows is what the commit does.
   */
  const buildPlacements = async (memberIds) => {
    const objectIds = memberIds.map((id) => mongoose.Types.ObjectId(id));

    const users = await UserProfile.find(
      { _id: { $in: objectIds } },
      '_id firstName lastName weeklycommittedHours',
    ).lean();

    // Only configured teams can receive anyone, so the query is filtered to
    // those rather than pulling all 1000+ teams into memory.
    const teams = Team
      ? (
          await Team.find(
            {
              isActive: true,
              hoursBand: { $ne: null },
              standupDay: { $ne: null },
              standupTime: { $ne: null },
            },
            '_id teamName hoursBand standupDay standupTime standupTimezone members',
          ).lean()
        ).filter(isPlaceableTeam)
      : [];

    const formsByUserId = new Map();
    if (HgnFormResponses) {
      const forms = await HgnFormResponses.find(
        { user_id: { $in: memberIds } },
        'user_id general.availability',
      ).lean();
      forms.forEach((form) => formsByUserId.set(String(form.user_id), form));
    }

    const usersById = new Map(users.map((user) => [String(user._id), user]));

    return memberIds.map((id) => {
      const user = usersById.get(String(id));
      if (!user) {
        return {
          reviewerId: id,
          reviewerName: null,
          reason: 'reviewerNotFound',
          needsReview: true,
        };
      }

      const outcome = placeReviewer({
        committedHours: user.weeklycommittedHours,
        formResponse: formsByUserId.get(String(id)) || null,
        teams,
      });

      return {
        reviewerId: String(user._id),
        reviewerName: `${user.firstName} ${user.lastName}`,
        committedHours: user.weeklycommittedHours || 0,
        band: outcome.band,
        teamId: outcome.team ? String(outcome.team._id) : null,
        teamName: outcome.team ? outcome.team.teamName : null,
        standupDay: outcome.team ? outcome.team.standupDay : null,
        standupTime: outcome.team ? outcome.team.standupTime : null,
        reason: outcome.reason,
        needsReview: outcome.needsReview,
      };
    });
  };

  const previewPromotions = async (req, res) => {
    if (!(await hasPermission(req.body.requestor, 'putUserProfile'))) {
      return res.status(403).send('You are not authorized to promote members.');
    }

    const { memberIds } = req.body;
    if (!Array.isArray(memberIds) || memberIds.length === 0) {
      return res.status(400).send('No member IDs provided for promotion.');
    }

    const invalid = memberIds.filter((id) => !mongoose.Types.ObjectId.isValid(id));
    if (invalid.length) {
      return res.status(400).send(`Invalid member ID: ${invalid[0]}`);
    }

    try {
      const placements = await buildPlacements(memberIds);

      // Surfaced separately from the rows so the modal can lead with what a
      // human has to look at rather than making them scan every line.
      const warnings = [];
      if (!Team) {
        warnings.push('Team placement is unavailable, so no team will be assigned.');
      }
      const unplaced = placements.filter((p) => !p.teamId).length;
      if (unplaced) {
        warnings.push(`${unplaced} of ${placements.length} could not be placed on a team.`);
      }
      const guessed = placements.filter((p) => p.teamId && p.needsReview).length;
      if (guessed) {
        warnings.push(`${guessed} placed without matching availability, please check.`);
      }

      return res.status(200).json({ placements, warnings });
    } catch (error) {
      logger.logException(error, { endpoint: 'previewPromotions', payload: req.body });
      return res.status(500).send('Error previewing promotions.');
    }
  };

  /**
   * The five rating options, served rather than hardcoded on the frontend so
   * the dropdown and the validation cannot drift apart.
   */
  const getPrRatings = async (req, res) => {
    const requestor = req.body?.requestor || req.user;
    if (!(await hasPermission(requestor, 'getReports'))) {
      return res.status(403).send('You are not authorized to view promotion eligibility data.');
    }
    return res.status(200).json({ ratings: PR_RATINGS });
  };

  /**
   * Every PR listed for a reviewer, grouped by week for the "+ Add New" column.
   *
   * Gated on `getReports` like the table itself. The spec only ever singles out
   * the Owner for editing PRs Needed and the reviewer groups, so rating a PR is
   * open to "the person with access", meaning anyone who can see the page.
   */
  const getPrEntries = async (req, res) => {
    const requestor = req.body?.requestor || req.user;
    if (!(await hasPermission(requestor, 'getReports'))) {
      return res.status(403).send('You are not authorized to view promotion eligibility data.');
    }
    if (!PromotionPrEntry) {
      return res.status(500).send('PR entries are unavailable on this deployment.');
    }

    const { reviewerId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(reviewerId)) {
      return res.status(400).send(`Invalid reviewer ID: ${reviewerId}`);
    }

    try {
      const entries = await PromotionPrEntry.find({ reviewerId }).sort({ addedAt: 1 }).lean();
      return res.status(200).json({
        weeks: groupEntriesByWeek(entries),
        currentWeek: mongoWeekOf(new Date()),
      });
    } catch (error) {
      logger.logException(error, { endpoint: 'getPrEntries', reviewerId });
      return res.status(500).send('Error fetching PR entries.');
    }
  };

  /**
   * The same read for many reviewers at once.
   *
   * The single reviewer route is per reviewer because its path is, so a table
   * showing the "+ Add New" column for a whole page of people had to make one
   * request each. This does it in one request and, more importantly, one
   * database query.
   *
   * Every id the caller sends comes back as a key, including reviewers with
   * nothing listed, so the client never has to tell "no entries" apart from
   * "id missing from the response". The per reviewer value is the identical
   * shape the single route returns, so only the read location changes on the
   * client.
   *
   * The single route stays. It is still the better one to hit straight after
   * an add or a rating change, when only one row needs refreshing.
   */
  const getPrEntriesForReviewers = async (req, res) => {
    const requestor = req.body?.requestor || req.user;
    if (!(await hasPermission(requestor, 'getReports'))) {
      return res.status(403).send('You are not authorized to view promotion eligibility data.');
    }
    if (!PromotionPrEntry) {
      return res.status(500).send('PR entries are unavailable on this deployment.');
    }

    const { reviewerIds } = req.body;
    if (!Array.isArray(reviewerIds) || reviewerIds.length === 0) {
      return res.status(400).send('reviewerIds must be a non-empty array of reviewer IDs.');
    }

    // The whole active table is about 1,600 people, so this refuses only a
    // payload that could not have come from the page.
    if (reviewerIds.length > MAX_REVIEWERS_PER_READ) {
      return res
        .status(400)
        .send(`reviewerIds cannot exceed ${MAX_REVIEWERS_PER_READ} reviewers in one request.`);
    }

    const invalid = reviewerIds.find((id) => !mongoose.Types.ObjectId.isValid(id));
    if (invalid !== undefined) {
      return res.status(400).send(`Invalid reviewer ID: ${invalid}`);
    }

    // Deduplicated, since a repeated id would otherwise widen the query for a
    // key that can only be written once anyway.
    const uniqueIds = [...new Set(reviewerIds.map(String))];

    try {
      const entries = await PromotionPrEntry.find({ reviewerId: { $in: uniqueIds } })
        .sort({ addedAt: 1 })
        .lean();

      // Seeded with every requested id first, so a reviewer with no entries is
      // still present, and the grouping below only ever fills these in.
      const byReviewer = new Map(uniqueIds.map((id) => [id, []]));
      entries.forEach((entry) => {
        const key = String(entry.reviewerId);
        if (byReviewer.has(key)) byReviewer.get(key).push(entry);
      });

      const reviewers = {};
      byReviewer.forEach((reviewerEntries, id) => {
        reviewers[id] = { weeks: groupEntriesByWeek(reviewerEntries) };
      });

      return res.status(200).json({
        reviewers,
        currentWeek: mongoWeekOf(new Date()),
      });
    } catch (error) {
      logger.logException(error, {
        endpoint: 'getPrEntriesForReviewers',
        reviewerCount: uniqueIds.length,
      });
      return res.status(500).send('Error fetching PR entries.');
    }
  };

  /**
   * Add one PR to a reviewer's week by hand, the spec's "ability for manual
   * addition".
   *
   * Defaults to the current week, since that is what somebody adding a PR
   * today almost always means, but an explicit year and week are accepted for
   * backfilling.
   */
  const addPrEntry = async (req, res) => {
    if (!(await hasPermission(req.body.requestor, 'getReports'))) {
      return res.status(403).send('You are not authorized to edit promotion eligibility data.');
    }
    if (!PromotionPrEntry) {
      return res.status(500).send('PR entries are unavailable on this deployment.');
    }

    const { reviewerId } = req.params;
    const { prNumber, rating = null, year, week } = req.body;

    if (!mongoose.Types.ObjectId.isValid(reviewerId)) {
      return res.status(400).send(`Invalid reviewer ID: ${reviewerId}`);
    }

    const normalised = normalisePrNumber(prNumber);
    if (!normalised) {
      return res
        .status(400)
        .send(
          'prNumber must be above 0 and look like 1234, #1234, PR 1234, FE-1234 or a GitHub pull URL.',
        );
    }

    if (!isValidRating(rating)) {
      return res.status(400).send('rating must be one of the five options, or null.');
    }

    const { target, error: weekError } = resolvePrEntryWeek({
      year,
      week,
      currentWeek: mongoWeekOf(new Date()),
    });
    if (weekError) {
      return res.status(400).send(weekError);
    }

    try {
      const entry = await PromotionPrEntry.create({
        reviewerId,
        year: target.year,
        week: target.week,
        prNumber: normalised,
        rating,
        source: 'manual',
        addedBy: req.body.requestor.requestorId,
        ratedBy: rating ? req.body.requestor.requestorId : null,
        ratedAt: rating ? new Date() : null,
      });

      return res.status(201).json(entry);
    } catch (error) {
      // The unique index is what stops the same PR being listed twice for one
      // reviewer in one week, so a duplicate is a 409 rather than a 500.
      if (error && error.code === 11000) {
        return res
          .status(409)
          .send(`PR ${normalised} is already listed for that reviewer in that week.`);
      }
      logger.logException(error, { endpoint: 'addPrEntry', payload: req.body });
      return res.status(500).send('Error adding PR entry.');
    }
  };

  /**
   * Rate a PR, or change its rating. Sending null clears it back to unrated.
   */
  const updatePrEntryRating = async (req, res) => {
    if (!(await hasPermission(req.body.requestor, 'getReports'))) {
      return res.status(403).send('You are not authorized to edit promotion eligibility data.');
    }
    if (!PromotionPrEntry) {
      return res.status(500).send('PR entries are unavailable on this deployment.');
    }

    const { entryId } = req.params;
    const { rating } = req.body;

    if (!mongoose.Types.ObjectId.isValid(entryId)) {
      return res.status(400).send(`Invalid entry ID: ${entryId}`);
    }
    if (rating === undefined || !isValidRating(rating)) {
      return res.status(400).send('rating must be one of the five options, or null to clear it.');
    }

    try {
      const updated = await PromotionPrEntry.findByIdAndUpdate(
        entryId,
        {
          $set: {
            rating,
            ratedBy: rating ? req.body.requestor.requestorId : null,
            ratedAt: rating ? new Date() : null,
          },
        },
        { new: true },
      );

      if (!updated) return res.status(404).send('No PR entry with that id.');
      return res.status(200).json(updated);
    } catch (error) {
      logger.logException(error, { endpoint: 'updatePrEntryRating', payload: req.body });
      return res.status(500).send('Error updating PR rating.');
    }
  };

  /**
   * Remove one PR entry, so a wrong one can be taken off and added again.
   *
   * Same permission as adding one. Without this, a mistyped PR stays listed and
   * the unique index turns every attempt to re-add it into a 409.
   */
  const deletePrEntry = async (req, res) => {
    if (!(await hasPermission(req.body.requestor, 'getReports'))) {
      return res.status(403).send('You are not authorized to edit promotion eligibility data.');
    }
    if (!PromotionPrEntry) {
      return res.status(500).send('PR entries are unavailable on this deployment.');
    }

    const { entryId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(entryId)) {
      return res.status(400).send(`Invalid entry ID: ${entryId}`);
    }

    try {
      const deleted = await PromotionPrEntry.findByIdAndDelete(entryId);
      if (!deleted) return res.status(404).send('No PR entry with that id.');

      logger.logInfo(`PR entry ${entryId} (PR ${deleted.prNumber}) deleted`, {
        action: 'deletePrEntry',
        reviewerId: String(deleted.reviewerId),
        deletedBy: req.body.requestor.requestorId,
      });

      return res.status(200).json(deleted);
    } catch (error) {
      logger.logException(error, { endpoint: 'deletePrEntry', entryId });
      return res.status(500).send('Error deleting PR entry.');
    }
  };

  /**
   * Populate a reviewer's week from their weekly summary submission, which is
   * the spec's "Should populate itself with the numbers from the person's
   * weekly summary submission".
   *
   * **Treat what this produces as suggestions.** The summary is free prose and
   * the parsing has never been run against a real one: not a single profile on
   * dev has any weekly summary text, so there is no sample of how people
   * actually write PR numbers down. Entries land with source "weeklySummary"
   * precisely so they can be told apart from typed ones and reviewed.
   *
   * Safe to re-run. The unique index means a second import adds only what was
   * not already there, and it never overwrites a rating somebody has set.
   */
  const importPrEntriesFromSummary = async (req, res) => {
    if (!(await hasPermission(req.body.requestor, 'getReports'))) {
      return res.status(403).send('You are not authorized to edit promotion eligibility data.');
    }
    if (!PromotionPrEntry) {
      return res.status(500).send('PR entries are unavailable on this deployment.');
    }

    const { reviewerId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(reviewerId)) {
      return res.status(400).send(`Invalid reviewer ID: ${reviewerId}`);
    }

    try {
      const user = await UserProfile.findById(reviewerId, 'weeklySummaries').lean();
      if (!user) return res.status(404).send('No such reviewer.');

      const summaries = user.weeklySummaries || [];
      const latest = summaries[summaries.length - 1];
      const prNumbers = extractPrNumbersFromSummary(latest && latest.summary);

      if (!prNumbers.length) {
        return res.status(200).json({
          added: [],
          skipped: [],
          warnings: [
            'No PR numbers were found in the most recent weekly summary. Add them by hand.',
          ],
        });
      }

      // Dated by the summary's own due date where there is one, so an import
      // lands in the week the work was reported for rather than today.
      const target = mongoWeekOf(latest.dueDate ? new Date(latest.dueDate) : new Date());

      const added = [];
      const skipped = [];

      // Sequential on purpose: each insert can collide with the unique index
      // and the outcome per PR is what the response reports.
      await prNumbers.reduce(async (previous, prNumber) => {
        await previous;
        try {
          const entry = await PromotionPrEntry.create({
            reviewerId,
            year: target.year,
            week: target.week,
            prNumber,
            rating: null,
            source: 'weeklySummary',
            addedBy: req.body.requestor.requestorId,
          });
          added.push(entry);
        } catch (error) {
          if (error && error.code === 11000) skipped.push(prNumber);
          else throw error;
        }
      }, Promise.resolve());

      return res.status(200).json({
        added,
        skipped,
        warnings: [
          'These were read out of free text and are suggestions. Please check them before rating.',
          ...(skipped.length ? [`${skipped.length} already listed for that week.`] : []),
        ],
      });
    } catch (error) {
      logger.logException(error, { endpoint: 'importPrEntriesFromSummary', reviewerId });
      return res.status(500).send('Error importing PR entries.');
    }
  };

  /**
   * Reviewers ready for the confirmation modal: remainingWeeks === 0 and not
   * already a Promoted Reviewer. Returns the DisplayBox row shape and upserts
   * PromotionDetail so GET /promotion-details/:id stops 404ing for those ids.
   *
   * POST (not GET) for the same requestor-in-body reason as the dashboard read.
   */
  const getPromotionPending = async (req, res) => {
    const requestor = req.body?.requestor || req.user;
    if (!(await hasPermission(requestor, 'getReports'))) {
      return res.status(403).send('You are not authorized to view pending promotions.');
    }

    try {
      const now = new Date();
      const currentWeek = mongoWeekOf(now);

      const users = await UserProfile.find(
        {
          isActive: true,
          role: { $nin: PENDING_EXCLUDED_ROLES },
        },
        '_id firstName lastName weeklycommittedHours teamCode role',
      ).lean();

      if (!users.length) {
        return res.status(200).json([]);
      }

      const userIds = users.map((user) => user._id);
      const [existingRecords, reviewsByUserId] = await Promise.all([
        PromotionEligibility.find(
          { reviewerId: { $in: userIds } },
          'reviewerId pledgedHours prsNeededOverride',
        ).lean(),
        reconciledReviewsByUserIds(userIds, currentWeek, false),
      ]);
      const recordsByReviewerId = new Map(
        existingRecords.map((record) => [String(record.reviewerId), record]),
      );

      const pendingUsers = users
        .map((user) => {
          const key = String(user._id);
          const pledgedHours = user.weeklycommittedHours || 0;
          const { prsNeeded } = resolvePrsNeeded({
            committedHours: pledgedHours,
            existingRecord: recordsByReviewerId.get(key) || null,
          });
          const weeklyCounts = reviewsByUserId.get(key)?.weeklyCounts || [];
          const { remainingWeeks } = summariseWeeks({
            weeklyCounts,
            prsNeeded,
            currentWeek,
          });

          return { user, weeklyCounts, remainingWeeks };
        })
        .filter((entry) => entry.remainingWeeks === 0);

      const teamCodes = [
        ...new Set(
          pendingUsers
            .map((entry) => entry.user.teamCode)
            .filter((code) => typeof code === 'string' && code.trim() !== ''),
        ),
      ];

      let leaderNameByCode = new Map();
      if (teamCodes.length) {
        const leaders = await UserProfile.find(
          {
            teamCode: { $in: teamCodes },
            isActive: true,
            role: { $in: TEAM_LEADER_ROLES },
          },
          'firstName lastName teamCode role',
        ).lean();
        leaderNameByCode = resolveTeamLeaderNames(leaders);
      }

      const rows = pendingUsers.map(({ user, weeklyCounts }) => {
        const teamCode = user.teamCode || '';
        const teamLeaderName = leaderNameByCode.get(teamCode) || '';
        const weeklyPRs = formatWeeklyPRs(weeklyCounts);
        const prReviewer = `${user.firstName} ${user.lastName}`.trim();

        return {
          reviewerId: user._id,
          prReviewer,
          teamCode,
          teamLeaderName,
          weeklyPRs,
        };
      });

      await upsertPendingPromotionDetails(rows);

      return res.status(200).json(rows);
    } catch (error) {
      logger.logException(error, { endpoint: 'getPromotionPending' });
      return res.status(500).send('Error fetching pending promotions.');
    }
  };

  const promoteMembers = async (req, res) => {
    if (!(await hasPermission(req.body.requestor, 'putUserProfile'))) {
      return res.status(403).send('You are not authorized to promote members.');
    }

    const { memberIds, placements } = req.body;

    if (!Array.isArray(memberIds) || memberIds.length === 0) {
      return res.status(400).send('No member IDs provided for promotion.');
    }

    // Optional. Omitting it keeps the original behaviour, a role change with
    // no team assignment, so the existing page keeps working untouched. When
    // present these are the rows the confirmation modal showed, including any
    // the user changed by hand, which is why they are trusted over
    // recalculating: the whole point of the modal is that a human can override.
    const placementsByReviewerId = new Map();
    if (placements !== undefined) {
      if (!Array.isArray(placements)) {
        return res.status(400).send('placements must be an array when provided.');
      }
      if (!Team) {
        return res.status(400).send('Team placement is unavailable on this deployment.');
      }

      const invalidPlacement = placements.find(
        (entry) =>
          !entry ||
          !mongoose.Types.ObjectId.isValid(entry.reviewerId) ||
          (entry.teamId !== null &&
            entry.teamId !== undefined &&
            !mongoose.Types.ObjectId.isValid(entry.teamId)),
      );
      if (invalidPlacement) {
        return res.status(400).send('Each placement needs a valid reviewerId and teamId or null.');
      }

      const unknown = placements.find(
        (entry) => !memberIds.some((id) => String(id) === String(entry.reviewerId)),
      );
      if (unknown) {
        return res
          .status(400)
          .send(`Placement for ${unknown.reviewerId}, who is not in memberIds.`);
      }

      const teamIds = [...new Set(placements.map((e) => e.teamId).filter(Boolean))];
      if (teamIds.length) {
        const found = await Team.countDocuments({ _id: { $in: teamIds } });
        if (found !== teamIds.length) {
          return res.status(400).send('One or more placement teams do not exist.');
        }
      }

      placements.forEach((entry) => {
        if (entry.teamId) placementsByReviewerId.set(String(entry.reviewerId), entry.teamId);
      });
    }

    let session = null;

    try {
      session = await mongoose.startSession();
      session.startTransaction();

      const promotedMembers = [];
      // Refactor: Use reduce for sequential processing of members within a transaction
      // This is necessary because transaction operations need to happen sequentially on the same session.
      await memberIds.reduce(async (previousPromise, memberId) => {
        await previousPromise; // Ensure the previous member's operations are complete

        if (!mongoose.Types.ObjectId.isValid(memberId)) {
          throw new ValidationError(`Invalid member ID: ${memberId}`);
        }
        const user = await UserProfile.findById(memberId).session(session);
        if (user) {
          // Owners and Administrators are never promoted, like the promotion pages
          if (NOT_PROMOTABLE_ROLES.includes(user.role)) {
            throw new AuthorizationError('You are not authorized to promote this user');
          }
          user.role = PROMOTED_ROLE;

          // Team assignment, only when the caller sent one. Without
          // `placements` this behaves exactly as it did before: role change
          // only, no team touched.
          const teamId = placementsByReviewerId.get(String(memberId));
          if (teamId) {
            if (!(user.teams || []).some((existing) => String(existing) === String(teamId))) {
              user.teams = [...(user.teams || []), mongoose.Types.ObjectId(teamId)];
            }
          }

          await user.save({ session });
          promotedMembers.push({
            id: memberId,
            name: `${user.firstName} ${user.lastName}`,
            teamId: teamId || null,
          });

          if (teamId) {
            // Mirrors assignTeamToUsers in teamController: membership lives on
            // both sides, so writing only one of them leaves the team looking
            // empty on the Teams page.
            const alreadyMember = await Team.exists({
              _id: teamId,
              'members.userId': mongoose.Types.ObjectId(memberId),
            });
            if (!alreadyMember) {
              await Team.findByIdAndUpdate(
                teamId,
                {
                  $push: { members: { userId: memberId, visible: true, addDateTime: new Date() } },
                  $set: { modifiedDatetime: Date.now() },
                },
                { session },
              );
            }
          }

          await PromotionEligibility.findOneAndUpdate(
            { reviewerId: memberId },
            {
              $set: {
                isPromoted: true,
                promotionDate: new Date(),
                ...(teamId ? { assignedTeamId: teamId } : {}),
              },
            },
            { new: true, session },
          );

          // The profile's role and teams both changed, so a cached copy is now
          // wrong. The role change had this problem before team assignment was
          // added, it is just more visible now.
          if (cache.hasCache(`user-${memberId}`)) cache.removeCache(`user-${memberId}`);
        } else {
          logger.logInfo(`Attempted to promote non-existent user with ID: ${memberId}`);
        }
      }, Promise.resolve()); // Initial resolved promise to start the chain

      await session.commitTransaction();
      session.endSession();

      logger.logInfo(`Promoted members: ${JSON.stringify(promotedMembers)}`, {
        action: 'promoteMembers',
        promotedBy: req.body.requestor.requestorId,
      });
      res.status(200).send({ message: 'Members promoted successfully.', promotedMembers });
    } catch (error) {
      if (session) {
        await session.abortTransaction();
        session.endSession();
      }
      logger.logException(error, { endpoint: 'promoteMembers', payload: req.body });
      if (error instanceof ValidationError) {
        return res.status(400).send({ error: error.message });
      }
      if (error instanceof AuthorizationError) {
        return res.status(403).send({ error: error.message });
      }
      res.status(500).send('Error promoting members.');
    }
  };

  return {
    getPromotionEligibilityData,
    getPromotionPending,
    updatePrsNeeded,
    getPrRatings,
    getPrEntries,
    getPrEntriesForReviewers,
    addPrEntry,
    updatePrEntryRating,
    deletePrEntry,
    importPrEntriesFromSummary,
    previewPromotions,
    promoteMembers,
  };
};

module.exports = promotionEligibilityController;
