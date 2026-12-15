const Role = require('../models/role');
const RolePreset = require('../models/rolePreset');
const User = require('../models/userProfile');
const { NOTES_PERMISSION } = require('./profileNotesPermission');

const permissionsRoles = [
  {
    roleName: 'Administrator',
    permissions: [
      NOTES_PERMISSION,
      // Reports
      'getWeeklySummaries',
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
      // Project Management > Misc/Unsorted: Listing and Bidding admin write operations
      'listingAndBiddingAdvancedAccess',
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

      'seeUsersInDashboard',

      'changeUserRehireableStatus',
      'toggleInvisibility',
      'manageAdminLinks',
      'removeUserFromTask',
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
      // Project Management > Misc/Unsorted: Listing and Bidding admin write operations
      'listingAndBiddingAdvancedAccess',
    ],
  },
];

const createInitialPermissions = async () => {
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
    const repeatableDefaults = permissions.filter((permission) => permission !== NOTES_PERMISSION);

    if (!onlyUpdateOwner || roleName === 'Owner') {
      const roleDataBase = allRoles.find((role) => role.roleName === roleName);

      // If role does not exist in db, create it
      if (!roleDataBase) {
        const role = new Role();
        role.roleName = roleName;
        role.permissions = permissions;
        if (hasNotesDefault) role.profileNotesDefaultsInitialized = true;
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
      (preset) => preset.roleName === roleName && preset.presetName === defaultName,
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
};
module.exports = createInitialPermissions;
