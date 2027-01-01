const Role = require('../models/role');
const RolePreset = require('../models/rolePreset');
const User = require('../models/userProfile');
const {
  PHASE3_ROLES,
  COMMUNITY_PORTAL_PERMISSIONS: CP,
} = require('../constants/communityPortalRoles');
const { NOTES_PERMISSION, DELETE_NOTES_PERMISSION } = require('./profileNotesPermission');

// Community Portal permissions every Administrator and Owner keeps for all events.
const communityPortalAdminPermissions = [
  CP.CREATE_EVENTS,
  CP.MANAGE_OWN_EVENTS,
  CP.MANAGE_ALL_EVENTS,
  CP.MANAGE_ASSIGNED_RESOURCES,
  CP.CHECK_IN_ATTENDEES,
];

const permissionsRoles = [
  {
    roleName: 'Administrator',
    permissions: [
      NOTES_PERMISSION,
      // Education Portal: review and approve students' lesson plan drafts
      'reviewLessonPlanDrafts',
      // Reports
      'getWeeklySummaries',
      'getVolunteerWeeklySummary',
      'getReports', // Doesn't do anything on back-end.
      'totalValidWeeklySummaries',
      'requestBio',
      // Badges
      'seeBadges',
      'assignBadges',
      'createBadges',
      'deleteBadges',
      'updateBadges',
      // Popups
      'createPopup',
      'updatePopup',
      // Projects
      'deleteProject',
      'postProject',
      'putProject',
      'assignProjectToUsers',
      // Tasks
      'importTask',
      'postTask',
      'updateTask',
      'swapTask',
      'deleteTask',
      'viewAndInteractWithTaskDeadlinesBoxes',
      'viewTaskExtensionCount', // to view task extension count
      'seeNumberOfTimesTimeAdded',
      'updateNum',
      // Teams
      'postTeam',
      'deleteTeam',
      'putTeam',
      'assignTeamToUsers',
      // Time Entries
      'editTimeEntryTime',
      'editTimeEntryDescription',
      'editTimeEntryDate',
      'editTimeEntryToggleTangible',
      'deleteTimeEntry',
      'postTimeEntry',
      // User Profile
      'accessPRTeamDashboard',
      'putUserProfilePermissions',
      'postUserProfile',
      'putUserProfile',
      'putUserProfileImportantInfo',
      'changeUserStatus',
      'changeUserRehireableStatus',
      'updatePassword',
      'resetPassword',
      'deleteUserProfile',
      'toggleInvisibility',
      'addInfringements',
      'editInfringements',
      'deleteInfringements',
      'manageAdminLinks',
      'manageTimeOffRequests',
      'changeUserRehireableStatus',
      'updateSummaryRequirements',
      // Tracking Management
      'viewTrackingOverview',
      'issueTrackingWarnings',
      'issueBlueSquare',
      'deleteWarning',
      'addWarningTracker',
      'deactivateWarningTracker',
      'reactivateWarningTracker',
      'deleteWarningTracker',
      // WBS
      'postWbs',
      'deleteWbs',
      // Inv
      'getAllInvInProjectWBS',
      'postInvInProjectWBS',
      'getAllInvInProject',
      'postInvInProject',
      'transferInvById',
      'delInvById',
      'unWasteInvById',
      'getInvIdInfo',
      'putInvById',
      'getInvTypeById',
      'putInvType',
      'getAllInvType',
      'postInvType',
      // General
      'getUserProfiles',
      'getProjectMembers',

      'getTimeZoneAPIKey',
      'checkLeadTeamOfXplus',

      // Title
      'seeQSC',
      'addNewTitle',
      'editTitle',
      'assignTitle',
      'deleteTitle',

      'seeUsersInDashboard',
      'editTeamCode',
      'accessHgnSkillsDashboard',
      'manageFAQs',
      // Meeting
      'scheduleMeetings',
      'setFinalDay',
      // Job Form Management (Permissions Management > Job Form Management)
      // manageJobForms: full form/template management
      // createFormQuestions | editFormQuestions | deleteFormQuestions: granular access
      'createFormQuestions',
      'editFormQuestions',
      'deleteFormQuestions',
      'manageJobForms',
      'interactWithPauseUserButton',
      // Community Portal (Phase 3)
      ...communityPortalAdminPermissions,
      // Project Management > Misc/Unsorted: Listing and Bidding admin write operations
      'listingAndBiddingAdvancedAccess',
      // Announcements: YouTube Auto-Poster OAuth connection and video uploads
      'postYoutubeContent',
      // Announcements: Imgur Auto-Poster publishing and scheduled posts
      'postImgurContent',
    ],
  },
  {
    roleName: 'Volunteer',
    permissions: ['suggestTask'],
  },
  {
    roleName: 'Core Team',
    permissions: [
      'getReports',
      'getWeeklySummaries',
      'getVolunteerWeeklySummary',
      'getUserProfiles',
      'getProjectMembers',
      'getAllInvInProjectWBS',
      'postInvInProjectWBS',
      'getAllInvInProject',
      'postInvInProject',
      'transferInvById',
      'delInvById',
      'unWasteInvById',
      'getInvIdInfo',
      'putInvById',
      'getInvTypeById',
      'putInvType',
      'getAllInvType',
      'postInvType',
      'getWeeklySummaries',
      'getTimeZoneAPIKey',
      'checkLeadTeamOfXplus',
      'seeUsersInDashboard',
      'accessHgnSkillsDashboard',
    ],
  },
  {
    roleName: 'Manager',
    permissions: [
      NOTES_PERMISSION,
      'getReporteesLimitRoles',
      'postTask',
      'updateTask',
      'suggestTask',
      'putReviewStatus',
      'putTeam',
      'getAllInvInProjectWBS',
      'postInvInProjectWBS',
      'getAllInvInProject',
      'postInvInProject',
      'transferInvById',
      'delInvById',
      'unWasteInvById',
      'getInvIdInfo',
      'putInvById',
      'getInvTypeById',
      'putInvType',
      'getAllInvType',
      'postInvType',
      'getTimeZoneAPIKey',
      'checkLeadTeamOfXplus',
      'scheduleMeetings',
    ],
  },
  {
    roleName: 'Mentor',
    permissions: [
      'suggestTask',
      'putReviewStatus',
      'getReporteesLimitRoles',
      'getAllInvInProjectWBS',
      'postInvInProjectWBS',
      'getAllInvInProject',
      'postInvInProject',
      'transferInvById',
      'delInvById',
      'unWasteInvById',
      'getInvIdInfo',
      'putInvById',
      'getInvTypeById',
      'putInvType',
      'getAllInvType',
      'postInvType',
      'getTimeZoneAPIKey',
      'checkLeadTeamOfXplus',
    ],
  },
  {
    roleName: 'Owner',
    permissions: [
      NOTES_PERMISSION,
      DELETE_NOTES_PERMISSION,
      // Education Portal: review and approve students' lesson plan drafts
      'reviewLessonPlanDrafts',
      'accessPRTeamDashboard',
      'postRole',
      'deleteRole',
      'putRole',
      'addDeleteEditOwners',
      'putUserProfilePermissions',
      'highlightEligibleBios',
      'manageTimeOffRequests',
      'changeUserRehireableStatus',
      'changeUserStatus',
      'viewTrackingOverview',
      'issueTrackingWarnings',
      'issueBlueSquare',
      'deleteWarning',
      'addWarningTracker',
      'deactivateWarningTracker',
      'reactivateWarningTracker',
      'deleteWarningTracker',
      'seeBadges',
      'assignBadges',
      'createBadges',
      'deleteBadges',
      'updateBadges',
      'createPopup',
      'updatePopup',
      'deleteProject',
      'postProject',
      'putProject',
      'assignProjectToUsers',
      'deleteArchivedProject',
      'importTask',
      'postTask',
      'viewTaskExtensionCount', // to view task extension count
      'seeNumberOfTimesTimeAdded',
      'updateNum',
      'updateTask',
      'swapTask',
      'deleteTask',
      'viewAndInteractWithTaskDeadlinesBoxes',
      'resolveTask',
      'suggestTask',
      'putReviewStatus',
      'postTeam',
      'deleteTeam',
      'putTeam',
      'assignTeamToUsers',
      'editTimeEntryTime',
      'editTimeEntryDescription',
      'editTimeEntryDate',
      'editTimeEntryToggleTangible',
      'deleteTimeEntry',
      'postTimeEntry',
      'sendEmails',
      'updatePassword',
      'resetPassword',
      'getUserProfiles',
      'getProjectMembers',
      'postUserProfile',
      'putUserProfile',
      'putUserProfileImportantInfo',
      'updateSummaryRequirements',
      'deleteUserProfile',
      'reorderJobs',
      'addInfringements',
      'editInfringements',
      'deleteInfringements',
      'postWbs',
      'deleteWbs',
      'getAllInvInProjectWBS',
      'postInvInProjectWBS',
      'getAllInvInProject',
      'postInvInProject',
      'transferInvById',
      'delInvById',
      'unWasteInvById',
      'getInvIdInfo',
      'putInvById',
      'getInvTypeById',
      'putInvType',
      'getAllInvType',
      'postInvType',
      'getWeeklySummaries',
      'getVolunteerWeeklySummary',
      'getReports',
      'getTimeZoneAPIKey',
      'checkLeadTeamOfXplus',
      'editTeamCode',
      'totalValidWeeklySummaries',
      'scheduleMeetings',
      'requestBio',

      // Title
      'seeQSC',
      'addNewTitle',
      'editTitle',
      'assignTitle',
      'deleteTitle',

      'seeUsersInDashboard',

      'changeUserRehireableStatus',
      'toggleInvisibility',
      'manageAdminLinks',
      'removeUserFromTask',
      'canDeleteTask',
      'editHeaderMessage',
      'accessHgnSkillsDashboard',
      'manageFAQs',
      'manageHGNAccessSetup',
      'setFinalDay',
      'resendBlueSquareAndSummaryEmails',
      // Job Form Management (Permissions Management > Job Form Management)
      'createFormQuestions',
      'editFormQuestions',
      'deleteFormQuestions',
      'manageJobForms',
      'interactWithPauseUserButton',
      // Community Portal (Phase 3)
      ...communityPortalAdminPermissions,
      // Project Management > Misc/Unsorted: Listing and Bidding admin write operations
      'listingAndBiddingAdvancedAccess',
      // Announcements: YouTube Auto-Poster OAuth connection and video uploads
      'postYoutubeContent',
      // Announcements: Imgur Auto-Poster publishing and scheduled posts
      'postImgurContent',
    ],
  },
  // Community Portal (Phase 3) roles. Community Members are ordinary HGN accounts signed in to
  // the portal; see src/constants/communityPortalRoles.js for the account mapping.
  {
    // Register and submit issues need no extra permission keys.
    roleName: PHASE3_ROLES.VISITOR,
    permissions: [],
  },
  {
    roleName: PHASE3_ROLES.ACTIVITY_ORGANIZER,
    permissions: [CP.CREATE_EVENTS, CP.MANAGE_OWN_EVENTS],
  },
  {
    roleName: PHASE3_ROLES.RESOURCE_MANAGER,
    permissions: [CP.MANAGE_ASSIGNED_RESOURCES],
  },
];

/**
 * Throws if a role name appears more than once (case-insensitive), so a second definition of an
 * existing role can never be seeded.
 */
const assertUniqueRoleNames = (roles) => {
  const seen = new Set();
  roles.forEach(({ roleName }) => {
    const key = roleName.trim().toLowerCase();
    if (seen.has(key)) {
      throw new Error(`Duplicate role definition: ${roleName}`);
    }
    seen.add(key);
  });
};

async function initializeNotesDefaults() {
  // Add the notes grant once so ordinary restarts preserve administrator revocations.
  await Role.updateMany(
    {
      roleName: {
        $in: permissionsRoles
          .filter(({ permissions }) => permissions.includes(NOTES_PERMISSION))
          .map(({ roleName }) => roleName),
      },
      profileNotesDefaultsInitialized: { $ne: true },
    },
    {
      $addToSet: { permissions: NOTES_PERMISSION },
      $set: { profileNotesDefaultsInitialized: true },
    },
  );
  await Role.updateMany(
    { roleName: 'Owner', profileNotesDeletionDefaultInitialized: { $ne: true } },
    {
      $addToSet: { permissions: DELETE_NOTES_PERMISSION },
      $set: { profileNotesDeletionDefaultInitialized: true },
    },
  );
}

const createInitialPermissions = async () => {
  assertUniqueRoleNames(permissionsRoles);

  // Create Initial Owner
  const userEmail = { email: 'jae@onecommunityglobal.org' };
  const update = { role: 'Owner' };
  await User.findOneAndUpdate(userEmail, update);

  // One-time assignment: Add resendBlueSquareAndSummaryEmails permission to Jae
  const jaeProfile = await User.findOne({ email: 'jae@onecommunityglobal.org' });
  if (
    jaeProfile &&
    !jaeProfile.permissions.frontPermissions.includes('resendBlueSquareAndSummaryEmails')
  ) {
    jaeProfile.permissions.frontPermissions.push('resendBlueSquareAndSummaryEmails');
    await jaeProfile.save();
  }

  // Get Roles From DB
  const allRoles = await Role.find();
  const allPresets = await RolePreset.find();
  const onlyUpdateOwner = false;

  const promises = [];
  // Add a new permission if the role has been changed in the  permissionsRoles Array
  for (let i = 0; i < permissionsRoles.length; i += 1) {
    const { roleName, permissions } = permissionsRoles[i];
    const hasNotesDefault = permissions.includes(NOTES_PERMISSION);
    const repeatableDefaults = permissions.filter(
      (permission) => ![NOTES_PERMISSION, DELETE_NOTES_PERMISSION].includes(permission),
    );

    if (!onlyUpdateOwner || roleName === 'Owner') {
      // Match case-insensitively so an existing 'visitor' role is reused, not duplicated.
      const roleDataBase = allRoles.find(
        (role) => role.roleName?.trim().toLowerCase() === roleName.toLowerCase(),
      );

      // If role does not exist in db, create it
      if (!roleDataBase) {
        const role = new Role();
        role.roleName = roleName;
        role.permissions = permissions;
        if (hasNotesDefault) role.profileNotesDefaultsInitialized = true;
        if (permissions.includes(DELETE_NOTES_PERMISSION))
          role.profileNotesDeletionDefaultInitialized = true;
        promises.push(role.save());

        // If role exists in db and does not have every permission, add the missing permissions
      } else if (!repeatableDefaults.every((perm) => roleDataBase.permissions.includes(perm))) {
        const roleId = roleDataBase._id;

        promises.push(
          (async () => {
            const record = await Role.findById(roleId);
            if (!record) {
              throw new Error(`Role ${roleName} was not found while updating permissions.`);
            }
            repeatableDefaults.forEach((perm) => {
              if (!record.permissions.includes(perm)) {
                record.permissions.push(perm);
              }
            });
            return record.save();
          })(),
        );
      }
    }

    // Update Default presets
    const defaultName = 'hard-coded default';

    const presetDataBase = allPresets.find(
      (preset) =>
        preset.roleName?.trim().toLowerCase() === roleName.toLowerCase() &&
        preset.presetName === defaultName,
    );

    // If role does not exist in db, create it
    if (!presetDataBase) {
      const defaultPreset = new RolePreset();
      defaultPreset.roleName = roleName;
      defaultPreset.presetName = defaultName;
      defaultPreset.permissions = permissions;
      promises.push(defaultPreset.save());

      // If role exists in db and is not updated, update default
    } else if (
      !presetDataBase.permissions.every((perm) => permissions.includes(perm)) ||
      !permissions.every((perm) => presetDataBase.permissions.includes(perm))
    ) {
      const presetId = presetDataBase._id;

      promises.push(
        (async () => {
          const record = await RolePreset.findById(presetId);
          if (!record) {
            throw new Error(
              `Default preset for role ${roleName} was not found while updating permissions.`,
            );
          }
          record.permissions = permissions;
          return record.save();
        })(),
      );
    }
  }
  await Promise.all(promises);

  await initializeNotesDefaults();
};
module.exports = createInitialPermissions;
module.exports.permissionsRoles = permissionsRoles;
module.exports.assertUniqueRoleNames = assertUniqueRoleNames;
