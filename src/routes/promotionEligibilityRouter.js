// src/routes/promotionEligibilityRouter.js
const express = require('express');

const routes = function (
  userProfile,
  timeEntry,
  task,
  PromotionEligibility,
  ReviewerGroup,
  Team,
  HgnFormResponses,
  PromotionPrEntry,
) {
  const controller = require('../controllers/promotionEligibilityController')(
    userProfile,
    timeEntry,
    task,
    PromotionEligibility,
    ReviewerGroup,
    Team,
    HgnFormResponses,
    PromotionPrEntry,
  );
  const reviewerGroups = require('../controllers/reviewerGroupController')(ReviewerGroup);
  const router = express.Router();

  router
    .route('/promotion-eligibility')
    .get(controller.getPromotionEligibilityData)
    .post(controller.getPromotionEligibilityData);

  // Confirmation modal pending list. Supports both GET (JWT middleware attaches
  // req.user / req.body.requestor) and POST (explicit requestor in body).
  router
    .route('/promotion-pending')
    .get(controller.getPromotionPending)
    .post(controller.getPromotionPending);

  router.route('/promotion-eligibility/:reviewerId/prs-needed').patch(controller.updatePrsNeeded);

  // "+ Add New" column. Supports both GET and POST reads.
  router
    .route('/promotion-eligibility/pr-ratings')
    .get(controller.getPrRatings)
    .post(controller.getPrRatings);

  router
    .route('/promotion-eligibility/:reviewerId/pr-entries')
    .get(controller.getPrEntries)
    .post(controller.getPrEntries);

  // Same read for a list of reviewers, so a table does not make one request per
  // row. Two path segments where the single reviewer route has three, so the
  // literal cannot be captured as a `:reviewerId`.
  router.route('/promotion-eligibility/pr-entries').post(controller.getPrEntriesForReviewers);

  router.route('/promotion-eligibility/:reviewerId/pr-entries/new').post(controller.addPrEntry);

  router
    .route('/promotion-eligibility/:reviewerId/pr-entries/import')
    .post(controller.importPrEntriesFromSummary);

  router
    .route('/promotion-eligibility/pr-entries/:entryId/rating')
    .patch(controller.updatePrEntryRating);

  // The permission check reads `req.body.requestor`, which the auth middleware
  // sets on every request, so a DELETE needs no body from the client.
  router.route('/promotion-eligibility/pr-entries/:entryId').delete(controller.deletePrEntry);

  // Preview is its own route rather than a flag on /promote-members, so there
  // is no way for a caller to promote people by accident while asking what
  // would happen.
  router.route('/promote-members/preview').post(controller.previewPromotions);

  router.route('/promote-members').post(controller.promoteMembers);

  // Supports both GET (via JWT middleware req.user / req.body.requestor) and
  // POST (used by promotionActions.js with explicit requestor in body).
  router
    .route('/reviewer-groups')
    .get(reviewerGroups.getReviewerGroups)
    .post(reviewerGroups.getReviewerGroups);

  router.route('/reviewer-groups/new').post(reviewerGroups.createReviewerGroup);

  router.route('/reviewer-groups/:groupKey').patch(reviewerGroups.updateReviewerGroup);

  return router;
};

module.exports = routes;
