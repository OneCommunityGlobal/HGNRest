/* eslint-disable import/no-unresolved, import/no-extraneous-dependencies, import/extensions, import/no-cycle, import/order, import/no-self-import, import/no-useless-path-segments */
const timeEntry = require('../models/timeentry');
const userProfile = require('../models/userProfile');
const project = require('../models/project');
const information = require('../models/information');
const team = require('../models/team');
// const actionItem = require('../models/actionItem');
/* eslint-disable */
const notification = require('../models/notification');
const wbs = require('../models/wbs');
const task = require('../models/task');
const popup = require('../models/popupEditor');
const popupBackup = require('../models/popupEditorBackup');
const taskNotification = require('../models/taskNotification');
const badge = require('../models/badge');
const inventoryItem = require('../models/inventoryItem');
const processingProject = require('../models/processingProject');
const calendarEvent = require('../models/calendarEvent');
const inventoryItemType = require('../models/inventoryItemType');
const transplantingEvent = require('../models/transplantingEvent');
const harvestingEvent = require('../models/harvestingEvent');
const plantingEvent = require('../models/plantingEvent');
const trimmingEvent = require('../models/trimmingEvent');
const cullingEvent = require('../models/cullingEvent');
const role = require('../models/role');
const rolePreset = require('../models/rolePreset');
const ownerMessage = require('../models/ownerMessage');
const currentWarnings = require('../models/currentWarnings');
const availability = require('../models/lbdashboard/availability');
const activityRouter = require('../routes/activityRouter');
const listingAvailablityRouter = require('../routes/lbdashboard/listingAvailablityRouter')(
  availability,
);
const savedFilter = require('../models/savedFilter');

const hgnFormResponses = require('../models/hgnFormResponse');

const listings = require('../models/lbdashboard/listings');
const biddingHome = require('../models/lbdashboard/biddings');
const village = require('../models/lbdashboard/villages');
const registration = require('../models/registration');
const projectCost = require('../models/bmdashboard/projectCost');
const userPreferences = require('../models/lbdashboard/userPreferences');
const message = require('../models/lbdashboard/message');
const helpCategory = require('../models/helpCategory');
const popularityTimelineRoutes = require('../routes/popularityTimeline');
const pledgeAnalyticsRoutes = require('../routes/pledgeAnalytics');
const injuryAnalyticsRoutes = require('../routes/injuryAnalytics');
const popularityEnhancedRoutes = require('../routes/popularityEnhancedRoutes');
const interactWithGPTRouter = require('../routes/interactWithGPTRouter');

const PRReviewInsights = require('../models/prAnalytics/prReviewsInsights');
const WeeklyGrading = require('../models/prAnalytics/weeklyGrading');
const PRGradingConfig = require('../models/prAnalytics/prGradingConfig');
const prGradingConfigRouter = require('../routes/prAnalytics/prGradingConfigRouter')(
  PRGradingConfig,
  userProfile,
  hgnFormResponses,
  require('../models/team'),
);

// Title
const title = require('../models/title');
const blueSquareEmailAssignment = require('../models/BlueSquareEmailAssignment');
const hgnformRouter = require('../routes/hgnformRouter');
const hgnFormResponseRouter = require('../routes/hgnFormResponseRouter');
const progressRouter = require('../routes/progressRouter');
const mastodonRouter = require('../routes/mastodonRouter');

const questionnaireAnalyticsRouter = require('../routes/questionnaireAnalyticsRouter');
const applicantAnalyticsRouter = require('../routes/applicantAnalyticsRoutes');
const mapAnalyticsRouter = require('../routes/mapAnalyticsRouter');
const countryAnalyticsRouter = require('../routes/countryAnalyticsRouter');
const weeklySummaryAIPrompt = require('../models/weeklySummaryAIPrompt');

const weeklySummaryEmailAssignment = require('../models/WeeklySummaryEmailAssignment');

const profileInitialSetuptoken = require('../models/profileInitialSetupToken');
const reason = require('../models/reason');
const mouseoverText = require('../models/mouseoverText');
const permissionChangeLog = require('../models/permissionChangeLog');
const userPermissionChangeLog = require('../models/userPermissionChangeLog');
const mapLocations = require('../models/mapLocation');
const buildingProject = require('../models/bmdashboard/buildingProject');
const buildingNewLesson = require('../models/bmdashboard/buildingNewLesson');
const buildingToolStoppageReason = require('../models/bmdashboard/buildingToolsStoppage');
const metIssue = require('../models/bmdashboard/metIssue');
const projectStatus = require('../models/bmdashboard/project');

const {
  invTypeBase,
  materialType,
  consumableType,
  reusableType,
  toolType,
  equipmentType,
  invTypeHistory,
} = require('../models/bmdashboard/buildingInventoryType');
const {
  buildingConsumable,
  buildingReusable,
  buildingMaterial,
  buildingTool,
  buildingEquipment,
} = require('../models/bmdashboard/buildingInventoryItem');
const dashboardMetrics = require('../models/bmdashboard/dashboardMetrics');
const bmTimeLog = require('../models/bmdashboard/buildingTimeLogger');

const buildingToolModel = require('../models/bmdashboard/buildingTool');
const buildingMaterialModel = require('../models/bmdashboard/buildingMaterial');

const timeOffRequest = require('../models/timeOffRequest');
const followUp = require('../models/followUp');
const linkedinPostRouter = require('../routes/linkedinPostRoutes')();
const imgurPostRouter = require('../routes/imgurPostRouter')();

const supplierPerformance = require('../models/summaryDashboard/supplierPerformance');
const costs = require('../models/costs');
const tag = require('../models/tag');
const educationTask = require('../models/educationTask');
const injujrySeverity = require('../models/bmdashboard/injujrySeverity');

const browsableLessonPlanModel = require('../models/educationPortal/browsableLessonPlanModel');
const browsableLessonPlanRouter = require('../routes/educationPortal/browsableLessonPlanRouter')(
  browsableLessonPlanModel,
  userProfile,
);

const bidoverview_Listing = require('../models/lbdashboard/bidoverview/Listing');
const bidoverview_Bid = require('../models/lbdashboard/bidoverview/Bid');
const bidoverview_User = require('../models/lbdashboard/bidoverview/User');
const bidoverview_Notification = require('../models/lbdashboard/bidoverview/Notification');
const meeting = require('../models/meeting');
const hoursPledgedRoutes = require('../routes/jobAnalytics/hoursPledgedRoutes');
const userStateRouter = require('../routes/userState');
const userProfileRouter = require('../routes/userProfileRouter')(userProfile, project);
const productionIdentityRouter = require('../routes/productionIdentityRouter');
const productionWebhookRouter = require('../routes/productionWebhookRouter');
const userSkillTabsRouter = require('../routes/userSkillTabsRouter')(hgnFormResponses);
const warningRouter = require('../routes/warningRouter')(userProfile);
const currentWarningsRouter = require('../routes/curentWarningsRouter')(currentWarnings);
const badgeRouter = require('../routes/badgeRouter')(badge);
const dashboardRouter = require('../routes/dashboardRouter')(weeklySummaryAIPrompt);
const timeEntryRouter = require('../routes/timeentryRouter')(timeEntry);
const projectStatusRouter = require('../routes/projectStatusRouter')(projectStatus);
const projectsGlobalDistributionRouter = require('../routes/projectsGlobalDistributionRouter');
const timelogTrackingRouter = require('../routes/timelogTrackingRouter')();
const projectRouter = require('../routes/projectRouter')(project);
const informationRouter = require('../routes/informationRouter')(information);
const teamRouter = require('../routes/teamRouter')(team);
const jobsRouter = require('../routes/jobsRouter');
const laborCostRouter = require('../routes/laborCostRouter');
const jobAnalyticsRouter = require('../routes/jobAnalyticsRouter');
const liveJournalPost = require('../models/liveJournalPost');

// const actionItemRouter = require('../routes/actionItemRouter')(actionItem);
// const actionItemRouter = require('../routes/actionItemRouter')(actionItem);
// const actionItemRouter = require('../routes/actionItemRouter')(actionItem);
const notificationRouter = require('../routes/notificationRouter')();
const loginRouter = require('../routes/loginRouter')();
const forgotPwdRouter = require('../routes/forgotPwdRouter')(userProfile);
const forcePwdRouter = require('../routes/forcePwdRouter')(userProfile);
const reportsRouter = require('../routes/reportsRouter')();
const weeklyOrgSummaryRouter = require('../routes/weeklyOrgSummaryRouter')();
const wbsRouter = require('../routes/wbsRouter')(wbs);
const taskRouter = require('../routes/taskRouter')(task);
const studentTaskRouter = require('../routes/studentTaskRouter')();
const studentEvaluationResultsRouter = require('../routes/studentEvaluationResultsRouter')();
const popupRouter = require('../routes/popupEditorRouter')(popup);
const popupBackupRouter = require('../routes/popupEditorBackupRouter')(popupBackup);
const taskNotificationRouter = require('../routes/taskNotificationRouter')(taskNotification);
const inventoryRouter = require('../routes/inventoryRouter')(
  inventoryItem,
  inventoryItemType,
  project,
);
const processingProjectRouter = require('../routes/processingProjectRouter')(processingProject);
const calendarRouter = require('../routes/calendarRouter')(calendarEvent, processingProject);
const timeZoneAPIRouter = require('../routes/timeZoneAPIRoutes')();
const transplantingRouter = require('../routes/transplantingRouter')(transplantingEvent);
const harvestingRouter = require('../routes/harvestingRouter')(harvestingEvent);
const plantingRouter = require('../routes/plantingRouter')(plantingEvent);
const trimmingRouter = require('../routes/trimmingRouter')(trimmingEvent);
const cullingRouter = require('../routes/cullingRouter')(cullingEvent);
const profileInitialSetupRouter = require('../routes/profileInitialSetupRouter')(
  profileInitialSetuptoken,
  userProfile,
  project,
  mapLocations,
);
const permissionChangeLogRouter = require('../routes/permissionChangeLogsRouter')(
  permissionChangeLog,
  userPermissionChangeLog,
);
const isEmailExistsRouter = require('../routes/isEmailExistsRouter')();
const jobNotificationListRouter = require('../routes/jobNotificationListRouter');
const helpCategoryRouter = require('../routes/helpCategoryRouter');

const taskCommentRouter = require('../routes/taskCommentRouter')();
const lessonPlanDraftRouter = require('../routes/lessonPlanDraftRouter');
const materialUtilizationRouter = require('../routes/materialUtilizationRouter');

const userSkillsProfileRouter = require('../routes/userSkillsProfileRouter')(userProfile);

const faqRouter = require('../routes/faqRouter');

const taskEditSuggestion = require('../models/taskEditSuggestion');
const taskEditSuggestionRouter = require('../routes/taskEditSuggestionRouter')(taskEditSuggestion);
const roleRouter = require('../routes/roleRouter')(role);
const rolePresetRouter = require('../routes/rolePresetRouter')(rolePreset);
const ownerMessageRouter = require('../routes/ownerMessageRouter')(ownerMessage);
const ownerMessageLogRouter = require('../routes/ownerMessageLogRouter')();

const emailRouter = require('../routes/emailRouter')();
const emailOutboxRouter = require('../routes/emailOutboxRouter');
const reasonRouter = require('../routes/reasonRouter')(reason, userProfile);
const mouseoverTextRouter = require('../routes/mouseoverTextRouter')(mouseoverText);

const mapLocationRouter = require('../routes/mapLocationsRouter')(mapLocations);
const timeOffRequestRouter = require('../routes/timeOffRequestRouter')(
  timeOffRequest,
  team,
  userProfile,
);
const followUpRouter = require('../routes/followUpRouter')(followUp);
const communityRouter = require('../routes/communityRouter');
const costsRouter = require('../routes/costsRouter')(costs);
const form = require('../models/forms');
const formResponse = require('../models/formResponse');
const formRouter = require('../routes/formRouter')(form, formResponse);
const meetingRouter = require('../routes/meetingRouter')(meeting);

const wastedMaterialRouter = require('../routes/mostWastedRouter');
const weeklySummariesFilterRouter = require('../routes/weeklySummariesFilterRouter')();

const jobAnalyticsRoutes = require('../routes/jobAnalytics');

const materialCostRouter = require('../routes/materialCostRouter')();
const applicationTimeRoutes = require('../routes/jobAnalytics/applicationTimeRoutes');

// bm dashboard
const bmLoginRouter = require('../routes/bmdashboard/bmLoginRouter')();
// NOTE: Use buildingMaterialModel (from buildingMaterial.js, queries 'buildingMaterials' collection)
// NOT buildingMaterial (from buildingInventoryItem.js, queries 'buildingInventoryItems' collection)
// See DEBUGGING_DOCUMENTATION.md for details on this fix
const bmMaterialsRouter = require('../routes/bmdashboard/bmMaterialsRouter')(buildingMaterialModel);
const bmMaterialInsightsRouter = require('../routes/bmdashboard/bmMaterialInsightsRouter')(
  buildingMaterialModel,
);
const bmReusableRouter = require('../routes/bmdashboard/bmReusableRouter')(buildingReusable);
const bmProjectRouter = require('../routes/bmdashboard/bmProjectRouter')(buildingProject);
const bmOrgLocation = require('../routes/bmdashboard/bmOrgLocationRouter')();
const bmExpenditureRouter = require('../routes/bmdashboard/bmExpenditureRouter');

const bmNewLessonRouter = require('../routes/bmdashboard/bmNewLessonRouter')(buildingNewLesson);
const injuryCategoryRoutes = require('../routes/bmdashboard/injuryCategoryRouter');
const bmConsumablesRouter = require('../routes/bmdashboard/bmConsumablesRouter')(
  buildingConsumable,
);
const costBreakdown = require('../models/bmdashboard/costBreakdown');
const costBreakdownRouter = require('../routes/bmdashboard/costBreakdownRouter')(costBreakdown);
const buildingInventoryUnit = require('../models/bmdashboard/buildingInventoryUnit');
const bmInventoryTypeRouter = require('../routes/bmdashboard/bmInventoryTypeRouter')(
  invTypeBase,
  materialType,
  consumableType,
  reusableType,
  toolType,
  equipmentType,
  invTypeHistory,
  buildingInventoryUnit,
);

const toolAvailabilityRoutes = require('../routes/bmdashboard/bmToolAvailabilityRoutes');
const bmDashboardRouter = require('../routes/bmdashboard/bmDashboardPrototypeRouter')(
  dashboardMetrics,
  buildingProject,
  buildingMaterial,
);

const bmTimeLoggerRouter = require('../routes/bmdashboard/bmTimeLoggerRouter')(bmTimeLog);
const bmPaidLaborCostRouter = require('../routes/bmdashboard/bmPaidLaborCostRouter');
const weeklyProjectSummaryRouter = require('../routes/bmdashboard/weeklyProjectSummaryRouter');
const bmProjectRiskProfileRouter = require('../routes/bmdashboard/bmProjectRiskProfileRouter');
const bmIssuesRouter = require('../routes/bmdashboard/IssuesRouter');
const knowledgeEvolutionRouter = require('../routes/bmdashboard/knowledgeEvolutionRouter');

// lb dashboard
const lbRegisterRouter = require('../routes/lbdashboard/lbdashboardRoutes')();
const lbListingsRouter = require('../routes/lbdashboard/listingsRouter')(listings);

const lbWishlistsRouter = require('../routes/lbdashboard/wishlistsRouter');
const biddingRouter = require('../routes/lbdashboard/biddingRouter')(biddingHome);
const titleRouter = require('../routes/titleRouter')(title);
const bmToolRouter = require('../routes/bmdashboard/bmToolRouter')(buildingTool, toolType);
const bmEquipmentRouter = require('../routes/bmdashboard/bmEquipmentRouter')(buildingEquipment);
const bmUpdateHistoryRouter = require('../routes/bmdashboard/bmUpdateHistoryRouter')();
const buildingIssue = require('../models/bmdashboard/buildingIssue');
const injuryIssue = require('../models/bmdashboard/injuryIssue');
const bmIssueRouter = require('../routes/bmdashboard/bmIssueRouter')(buildingIssue, injuryIssue);
const bmInjuryRouter = require('../routes/bmdashboard/bmInjuryRouter')(injujrySeverity);

const bmExternalTeam = require('../routes/bmdashboard/bmExternalTeamRouter');
const bmToolStoppageReasonRouter = require('../routes/bmdashboard/bmToolStoppageReasonRouter')(
  buildingToolStoppageReason,
);
const bmActualVsPlannedCostRouter = require('../routes/bmdashboard/bmActualVsPlannedCostRouter');
const bmProjectBudgetRouter = require('../routes/bmdashboard/projectBudgetRouter');
const bmRentalChart = require('../routes/bmdashboard/bmRentalChartRouter')();
const bmToolsReturnedLateRouter = require('../routes/bmdashboard/bmToolsReturnedLateRouter')();
const bmRentalActionsRouter = require('../routes/bmdashboard/bmRentalActionsRouter')(
  buildingTool,
  buildingEquipment,
  userProfile,
);
const toolUtilizationRouter = require('../routes/bmdashboard/toolUtilizationRouter')(buildingTool);
const bmToolsDowntimeRouter = require('../routes/bmdashboard/bmToolsDowntimeRouter');

const lbMessageRouter = require('../routes/lbdashboard/messagesRouter')(message);
const lbUserPrefRouter = require('../routes/lbdashboard/userPreferencesRouter')(
  userPreferences,
  notification,
);
const bmFinancialRouter = require('../routes/bmdashboard/bmFinancialRouter')(
  buildingProject,
  buildingMaterialModel,
  buildingToolModel,
);
const bookingRouter = require('../routes/lbdashboard/bookingsRouter');
// Same tool model as the Tools List (bmToolRouter), so the charts show the same tools.
const toolAvailabilityRouter = require('../routes/bmdashboard/toolAvailabilityRouter')(
  buildingTool,
);

const downloadReportRouter = require('../routes/educationPortal/downloadReportRouter');
const educationInsightsRouter = require('../routes/educationPortal/insightsRouter')();

const projectCostTracking = require('../models/bmdashboard/projectCostTracking');
const projectCostTrackingRouter = require('../routes/bmdashboard/projectCostTrackingRouter')(
  projectCostTracking,
);

const blueSquareEmailAssignmentRouter = require('../routes/BlueSquareEmailAssignmentRouter')(
  blueSquareEmailAssignment,
  userProfile,
);
// PR Analytics
const prInsightsRouter = require('../routes/prAnalytics/prInsightsRouter')(
  PRReviewInsights,
  userProfile,
);
const weeklyGradingRouter = require('../routes/prAnalytics/weeklyGradingRouter')(WeeklyGrading);
const githubAnalyticsRouter = require('../routes/githubAnalyticsRouter');

const weeklySummaryEmailAssignmentRouter = require('../routes/WeeklySummaryEmailAssignmentRoute')(
  weeklySummaryEmailAssignment,
  userProfile,
);

const bidOverviewRouter = require('../routes/lbdashboard/bidOverviewRouter');

// Automations
const appAccessRouter = require('../routes/automation/appAccessRouter');
const dropboxRouter = require('../routes/automation/dropboxRouter');
const githubRouter = require('../routes/automation/githubRouter');
const sentryRouter = require('../routes/automation/sentryRouter');
const slackRouter = require('../routes/automation/slackRouter');
const liveJournalRoutes = require('../routes/liveJournalRoutes');
//lbdashboard_bidoverview

const bidPropertyRouter = require('../routes/lbdashboard/bidPropertyRouter')(bidoverview_Listing);
const userBidRouter = require('../routes/lbdashboard/userBidNotificationRouter')(
  bidoverview_Bid,
  bidoverview_Listing,
  bidoverview_User,
  bidoverview_Notification,
);

//commnunity portal
const cpNoShowRouter = require('../routes/CommunityPortal/NoshowVizRouter')();
const cpEventFeedbackRouter = require('../routes/CommunityPortal/eventFeedbackRouter');

const collaborationRouter = require('../routes/collaborationRouter');
const questionSetRouter = require('../routes/questionSetRouter');

// summary dashboard routes
const supplierPerformanceRouter = require('../routes/summaryDashboard/supplierPerformanceRouter')();
const laborHoursDistributionRouter =
  require('../routes/summaryDashboard/laborHoursDistributionRouter')();

const registrationRouter = require('../routes/registrationRouter')(registration);

const templateRouter = require('../routes/templateRouter');
const emailTemplateRouter = require('../routes/emailTemplateRouter');
const attendanceRouter = require('../routes/attendanceRouter');

const projectMaterialRouter = require('../routes/projectMaterialroutes');
console.log('Loading plannedCost model...');
const plannedCost = require('../models/plannedCost');
console.log('PlannedCost model loaded:', plannedCost ? 'success' : 'failed');

console.log('Loading plannedCostRouter...');
const plannedCostRouter = require('../routes/plannedCostRouter');
console.log('PlannedCostRouter loaded:', plannedCostRouter ? 'success' : 'failed');

const projectCostRouter = require('../routes/bmdashboard/projectCostRouter')(projectCost);

const tagRouter = require('../routes/tagRouter')(tag);
const atomRouter = require('../routes/atomRouter');
const intermediateTaskRouter = require('../routes/intermediateTaskRouter');
const educatorRouter = require('../routes/educatorRouter');
const savedFilterRouter = require('../routes/savedFilterRouter')(savedFilter);
// lbdashboard
const bidTermsRouter = require('../routes/lbdashboard/bidTermsRouter');
const bidsRouter = require('../routes/lbdashboard/bidsRouter');
const paymentsRouter = require('../routes/lbdashboard/paymentsRouter');
const webhookRouter = require('../routes/lbdashboard/webhookRouter');
const bidNotificationsRouter = require('../routes/lbdashboard/bidNotificationsRouter');
const bidDeadlinesRouter = require('../routes/lbdashboard/bidDeadlinesRouter');
const SMSRouter = require('../routes/lbdashboard/SMSRouter')();
const listOverviewRouter = require('../routes/lbdashboard/listOverviewRouter')();
const blueskyRouter = require('../routes/blueskyRouter');

const NoShowFollowUpRouter = require('../routes/CommunityPortal/noShowFollowUpRouter')();
const applicantVolunteerRatioRouter = require('../routes/applicantVolunteerRatioRouter');
const analyticsRouter = require('../routes/optanalyticsRoutes')();
const applicationRoutes = require('../routes/applications');
const educatorGroupRouter = require('../routes/educatorGroupRoutes');
const toolReplacementRoutes = require('../routes/toolReplacementRoutes');
const announcementRouter = require('../routes/announcementRouter')();

const permissionRouter = require('../routes/permissionRouter');
const profileNotesRouter = require('../routes/profileNotesRouter');
const {
  createProfileNotesPermissionCheck,
  createProfileNotesDeletionCheck,
} = require('../utilities/profileNotesPermission');

// Analytics
const analyticsPopularPRsRouter = require('../routes/analyticsPopularPRsRouter')();
const PromotionEligibility = require('../models/promotionEligibility');
const ReviewerGroup = require('../models/reviewerGroup');
const PromotionPrEntry = require('../models/promotionPrEntry');

const promotionEligibilityRouter = require('../routes/promotionEligibilityRouter');

const studentReportRouter = require('../routes/studentReportRouter');
// education portal
const educationProfileRouter = require('../routes/educationRouter');

// lesson planner router

const lessonPlanSubmissionRouter = require('../routes/lessonPlanner/lessonPlanSubmissionRouter');

const pmRouter = require('../routes/pmDashboardRouter');

// education portal

const epBadge = require('../models/educationPortal/badgeModel');
const studentBadges = require('../models/educationPortal/studentBadgesModel');
const badgeSystemRouter = require('../routes/educationPortal/badgeSystemRouter');

// kitchen inventory

const kitchenSupplierRouter = require('../routes/kitchenInventory/kitchenSupplierRouter')();
const kitchenOrderRouter = require('../routes/kitchenInventory/kitchenOrderRouter')();

const promotionDetailsRouter = require('../routes/promotionDetailsRouter');

const gardenRouter = require('../routes/kitchenInventory/gardenRouter')();
// Kitchen and Inventory portal routes
const kitchenInventoryRouter = require('../routes/kitchenandinventory/KIInventoryRouter')();
const summaryDashboardRouter = require('../routes/summaryDashboard.routes');

// Actual Cost
const actualCostRouter = require('../routes/actualCostRouter')();

const recipeRouter = require('../routes/kitchenInventory/recipeRouter')();

const jobHitsAndApplicationsRoutes = require('../routes/jobAnalytics/JobHitsAndApplicationsRoutes');

// Education Portal
const educatorRoutes = require('../routes/educatorRoutes');

// Class Aggregation Reports
const classAggregationRouter = require('../routes/classAgreegraterRouter');
const activityLogRouter = require('../routes/activityLogRouter')();
const eventRouter = require('../routes/eventRouter');

const educationTaskRouter = require('../routes/educationTaskRouter')();

const resourceRequest = require('../models/resourceRequest');
const resourceRequestController = require('../controllers/resourceRequestController')(
  resourceRequest,
  userProfile,
);
const resourceRequestRouter = require('../routes/resourceRequestRouter')(
  resourceRequest,
  userProfile,
  resourceRequestController,
);
const serverTimeRouter = require('../routes/serverTimeRouter');

//education portal

const studentTasksRouter = require('../routes/studentTasksRouter')();
const gardenCalendarRouter = require('../routes/gardenManagement/gardenCalendarRouter');
const seedInventoryRouter = require('../routes/gardenManagement/seedInventoryRouter');
const seedOrderRouter = require('../routes/gardenManagement/seedOrderRouter');

module.exports = function (app) {
  app.use('/api/project-status', projectStatusRouter);
  app.use('/api', interactWithGPTRouter);

  app.use('/api/bm/summary-dashboard', summaryDashboardRouter);
  app.use('/api', forgotPwdRouter);
  app.use('/api', loginRouter);
  app.use('/api', forcePwdRouter);
  app.use('/api', productionIdentityRouter);
  app.use('/api', productionWebhookRouter);
  app.use('/api', projectRouter);
  app.use(
    '/api/userProfile/:subjectId/notes',
    profileNotesRouter({
      users: userProfile,
      canEditNotes: createProfileNotesPermissionCheck(role),
      canDeleteNotes: createProfileNotesDeletionCheck(role),
    }),
  );
  app.use('/api', userProfileRouter);
  app.use('/api', dashboardRouter);
  app.use('/api', timeEntryRouter);
  app.use('/api', mastodonRouter);
  app.use('/api', timelogTrackingRouter);
  app.use('/api', teamRouter);
  app.use('/api', wastedMaterialRouter);
  app.use('/api/permission-management', permissionRouter(userProfile));

  app.use('/api', laborCostRouter);
  // app.use('/api', actionItemRouter);
  app.use('/api', notificationRouter);
  app.use('/api', announcementRouter);
  app.use('/api', reportsRouter);
  app.use('/api', weeklyOrgSummaryRouter);
  app.use('/api', wbsRouter);
  app.use('/api', taskRouter);
  app.use('/api', educationTaskRouter);
  app.use('/api', studentTaskRouter);
  app.use('/api', studentEvaluationResultsRouter);
  app.use('/api', popupRouter);
  app.use('/api', popupBackupRouter);
  app.use('/api', taskNotificationRouter);
  app.use('/api', badgeRouter);
  app.use('/api', inventoryRouter);
  app.use('/api/kitchenandinventory/processing', processingProjectRouter);
  app.use('/api/kitchenandinventory/calendar', calendarRouter);
  app.use('/api/kitchenandinventory/transplanting', transplantingRouter);
  app.use('/api/kitchenandinventory/harvesting', harvestingRouter);
  app.use('/api/kitchenandinventory/planting', plantingRouter);
  app.use('/api/kitchenandinventory/trimming', trimmingRouter);
  app.use('/api/kitchenandinventory/culling', cullingRouter);
  app.use('/api', timeZoneAPIRouter);
  app.use('/api', taskEditSuggestionRouter);
  app.use('/api', roleRouter);
  app.use('/api', rolePresetRouter);
  app.use('/api', ownerMessageRouter);
  app.use('/api', ownerMessageLogRouter);
  app.use('/api', profileInitialSetupRouter);
  app.use('/api', reasonRouter);
  app.use('/api', informationRouter);
  app.use('/api', mouseoverTextRouter);
  app.use('/api', permissionChangeLogRouter);
  app.use('/api', emailOutboxRouter);
  app.use('/api', emailRouter);
  app.use('/api', isEmailExistsRouter);
  app.use('/api', faqRouter);
  app.use('/api', mapLocationRouter);
  app.use('/api', warningRouter);
  app.use('/api', currentWarningsRouter);
  app.use('/api', titleRouter);
  app.use('/api', timeOffRequestRouter);
  app.use('/api', followUpRouter);
  app.use('/api', linkedinPostRouter);
  app.use('/api', imgurPostRouter);
  app.use('/api', blueSquareEmailAssignmentRouter);
  app.use('/api', weeklySummaryEmailAssignmentRouter);
  app.use('/api', materialUtilizationRouter);
  app.use('/api/communityportal/activities', activityRouter);
  app.use('/public/communityportal/activities', activityRouter);

  app.use('/api', formRouter);
  app.use('/api', meetingRouter);
  app.use('/api', collaborationRouter);
  app.use('/api/question-sets', questionSetRouter);
  app.use('/api', userSkillsProfileRouter);
  app.use('/api', savedFilterRouter);
  app.use('/api', toolReplacementRoutes);
  app.use('/api/costs', costsRouter);
  app.use('/api/jobs', jobsRouter);
  app.use('/api/questions', hgnformRouter);
  app.use('/api/issues', bmIssuesRouter);
  app.use('/api/hgnform', hgnFormResponseRouter);
  app.use('/api/progress', progressRouter);
  app.use('/api/skills', userSkillTabsRouter);
  app.use('/api/questionnaire-analytics/', questionnaireAnalyticsRouter);
  app.use('/api/applicant-analytics/', applicantAnalyticsRouter);
  app.use('/api/job-notification-list/', jobNotificationListRouter);
  app.use('/api/bluesky', blueskyRouter);

  app.use('/api/projects', projectStatusRouter);
  app.use('/api', projectsGlobalDistributionRouter);

  app.use('/api/hgnHelp', communityRouter());
  app.use('/api/costs', costsRouter);
  app.use('/api', hoursPledgedRoutes);
  app.use('/api', templateRouter);
  app.use('/api', emailTemplateRouter);
  app.use('/api/educator', educatorGroupRouter);

  app.use('/api/help-categories', helpCategoryRouter);
  app.use('/api', tagRouter);
  app.use('/api/educator', educatorRouter);
  app.use('/api/atoms', atomRouter);
  app.use('/api/educator', intermediateTaskRouter);
  app.use('/api/analytics', pledgeAnalyticsRoutes);
  app.use('/api', registrationRouter);
  app.use('/api', injuryAnalyticsRoutes);
  app.use('/api', attendanceRouter);

  app.use('/api/job-analytics', jobAnalyticsRoutes);
  app.use('/api/applicant-volunteer-ratio', applicantVolunteerRatioRouter);
  app.use('/api/map-analytics', mapAnalyticsRouter);
  app.use('/api/analytics', countryAnalyticsRouter);
  app.use('/api/job-analytics-router', jobAnalyticsRouter);
  app.use('/api', weeklySummariesFilterRouter);
  app.use('/api/popularity', popularityTimelineRoutes);
  app.use('/applications', applicationRoutes);
  app.use('/api', taskCommentRouter);
  app.use('/api', lessonPlanDraftRouter);
  app.use('/api/popularity-enhanced', popularityEnhancedRoutes);
  app.use('/api', jobHitsAndApplicationsRoutes);
  app.use('/api/analytics', applicationTimeRoutes);

  app.use('/api/studentTasks', studentTasksRouter);

  // bm dashboard
  app.use('/api/bm', bmLoginRouter);
  app.use('/api/bm', bmMaterialsRouter);
  app.use('/api/bm', bmMaterialInsightsRouter);
  app.use('/api/bm', bmReusableRouter);
  app.use('/api/bm', bmProjectRouter);
  app.use('/api/bm', bmNewLessonRouter);
  app.use('/api/bm', bmInventoryTypeRouter);
  app.use('/api/bm', bmToolsReturnedLateRouter);
  app.use('/api/bm', bmRentalActionsRouter);
  app.use('/api/bm', bmRentalChart);
  app.use('/api/bm', bmToolRouter);
  app.use('/api/bm', bmEquipmentRouter);
  app.use('/api/bm', bmConsumablesRouter);
  app.use('/api/bm', bmExpenditureRouter);
  app.use('/api/bm', bmUpdateHistoryRouter);
  app.use('/api/dropbox', dropboxRouter);
  app.use('/api/github', githubRouter);
  app.use('/api/sentry', sentryRouter);
  app.use('/api/slack', slackRouter);
  app.use('/api/accessManagement', appAccessRouter);
  app.use('/api/bm', bmExternalTeam);
  app.use('/api', costBreakdownRouter);
  app.use('/api', bmProjectRiskProfileRouter);
  app.use('/api/bm', bmIssueRouter);
  app.use('/api/bm', bmTimeLoggerRouter);
  app.use('/api/bm/injuries', injuryCategoryRoutes);
  app.use('/api', knowledgeEvolutionRouter);

  //app.use('api', bmIssueRouter);
  app.use('/api', bmToolStoppageReasonRouter);
  app.use('/api', costBreakdownRouter);
  app.use('/api', toolAvailabilityRouter);
  app.use('/api', toolUtilizationRouter);
  // lb dashboard
  app.use('/api', toolAvailabilityRouter);
  app.use('/api', projectCostTrackingRouter);

  // app.use('/api/bm', bmOrgLocation);
  app.use('api', bmIssueRouter);

  app.use('/api/bm', bmIssueRouter);
  app.use('/api/bm', bmDashboardRouter);
  app.use('/api/bm', bmActualVsPlannedCostRouter);
  app.use('/api/bm', bmProjectBudgetRouter);
  app.use('/api/bm', bmTimeLoggerRouter);
  app.use('/api/bm/injuries', injuryCategoryRoutes);
  app.use('/api', projectCostTrackingRouter);
  app.use('/api/bm', bmOrgLocation);
  app.use('/api/bm', bmIssueRouter);
  app.use('/api/labor-cost', bmPaidLaborCostRouter);
  app.use('/api/bm/weekly-project-summary', weeklyProjectSummaryRouter);
  app.use('/api/bm', bmInjuryRouter);
  app.use('/api', bmProjectRiskProfileRouter);

  app.use('/api/lb', bidPropertyRouter);
  app.use('/api/lb', userBidRouter);

  //community portal
  app.use('/api/communityportal/reports/participation', cpNoShowRouter);
  app.use('/api/communityportal/activities/', cpEventFeedbackRouter);
  app.use('/api/communityportal', NoShowFollowUpRouter);

  const eventPopularityRouter = require('../routes/eventPopularityRouter');
  app.use('/api', eventPopularityRouter);

  app.use('/api', eventRouter);

  // lb dashboard
  app.use('/api/lbdashboard', lbRegisterRouter);
  app.use('/api/lb', lbListingsRouter);

  app.use('/api/villages', require('../routes/lbdashboard/villages'));
  app.use('/api/lb', lbMessageRouter);
  app.use('/api/lb', lbUserPrefRouter);

  app.use('/api/financials', bmFinancialRouter);
  app.use('/api/lbdashboard/bookings', bookingRouter);

  app.use('/api/lb', biddingRouter);
  app.use('/api', registrationRouter);
  app.use('/api', projectMaterialRouter);
  app.use('/api', plannedCostRouter(plannedCost, project));

  // summary dashboard
  app.use('/api/suppliers', supplierPerformanceRouter);
  app.use('/api/labor-hours', laborHoursDistributionRouter);
  app.use('/api/', projectCostRouter);
  app.use('/api', toolAvailabilityRoutes);
  app.use('/api', projectMaterialRouter);

  app.use('/api', bmToolsDowntimeRouter);
  app.use('/api/lb', lbWishlistsRouter);
  app.use('/api', actualCostRouter);
  app.use('/api/userstate', userStateRouter);
  app.use('/api', promotionDetailsRouter);
  app.use('/api/analytics', analyticsPopularPRsRouter);
  app.use(
    '/api/',
    promotionEligibilityRouter(
      userProfile,
      timeEntry,
      task,
      PromotionEligibility,
      ReviewerGroup,
      team,
      hgnFormResponses,
      PromotionPrEntry,
    ),
  );

  // PR Analytics
  app.use('/api', prInsightsRouter);
  app.use('/api', weeklyGradingRouter);
  app.use('/api', prGradingConfigRouter);
  app.use('/api/analytics', githubAnalyticsRouter);
  app.use('/api', projectMaterialRouter);
  app.use('/api/lb', listingAvailablityRouter);
  // lb dashboard
  app.use('/api/lb', bidTermsRouter);
  app.use('/api/lb', bidsRouter);
  app.use('/api/lb', paymentsRouter);
  app.use('/api/lb', webhookRouter);
  app.use('/api/lb', bidNotificationsRouter);
  app.use('/api/lb', bidDeadlinesRouter);
  app.use('/api/lb', SMSRouter);

  //pm dashboard
  app.use('/api/pm', pmRouter);
  app.use('/api', resourceRequestRouter);
  app.use('/api/lb', listOverviewRouter);
  app.use('/api/educator/reports', classAggregationRouter);

  app.use('/api/', activityLogRouter);
  // Education Portal
  app.use('/api/educationportal/educator', educatorRoutes);
  app.use('/api', materialCostRouter);

  app.use('/api/educator/report', studentReportRouter());
  // education portal
  app.use('/api/education', badgeSystemRouter);

  app.use('/api/lp', lessonPlanSubmissionRouter);

  app.use('/api/education', browsableLessonPlanRouter);

  app.use('/api/lb/bidoverview', bidOverviewRouter);
  app.use('/api/educator/reportdownload', downloadReportRouter);
  app.use('/api/educator/insights', educationInsightsRouter);

  // Kitchen and Inventory portal routes
  app.use('/api/kitchenandinventory/inventory', kitchenInventoryRouter);
  app.use('/api/kitchenandinventory', kitchenSupplierRouter);
  app.use('/api/kitchenandinventory', kitchenOrderRouter);
  app.use('/api/kitchenandinventory/garden', gardenRouter);

  // Education Portal
  app.use('/api/student/profile', educationProfileRouter);

  app.use('/api', materialCostRouter);

  app.use('/api/kitchenandinventory/recipes', recipeRouter);

  app.use('/api/analytics', analyticsRouter);

  app.use('/api', serverTimeRouter);
  // Kitchen and Inventory - Garden Management
  app.use('/api/kitchenandinventory/gardenmanagement/calendar', gardenCalendarRouter);
  app.use('/api/kitchenandinventory/gardenmanagement/seeds', seedInventoryRouter);
  app.use('/api/kitchenandinventory/gardenmanagement/orders', seedOrderRouter);
};
