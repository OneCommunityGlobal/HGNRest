const { PROTECTED_EMAIL_ACCOUNT, ALLOWED_EMAIL_ACCOUNT } = require('./constants');

const NOTES_PERMISSION = 'seeAndEditUserNotes';
const GLOBAL_ROLES = new Set(['Owner', 'Administrator']);

const getTeamMembers = (actor) => require('../helpers/userHelper')().getTeamMembers(actor);

function createProfileNotesPermissionCheck(roles, getReportees = getTeamMembers) {
  return async function canEditNotes(actor, subject, isSubject) {
    const individualGrant = (actor.permissions?.frontPermissions || []).includes(NOTES_PERMISSION);
    if (isSubject) return individualGrant;
    if (!subject?.email) return false;

    const role = await roles.findOne({ roleName: actor.role }).select('permissions').lean();
    const grants = role?.permissions || [];
    const removed = actor.permissions?.removedDefaultPermissions || [];
    const individual = actor.permissions?.frontPermissions || [];
    const has = (key) =>
      individual.includes(key) || (grants.includes(key) && !removed.includes(key));
    if (!has(NOTES_PERMISSION)) return false;
    if (GLOBAL_ROLES.has(actor.role)) return true;

    // Reuse the existing User Management profile-list permissions and protected-profile rule.
    const protectedProfile = PROTECTED_EMAIL_ACCOUNT.includes(subject.email.toLowerCase());
    if (protectedProfile && !ALLOWED_EMAIL_ACCOUNT.includes(actor.email?.toLowerCase()))
      return false;
    if (
      actor.role !== 'Manager' &&
      (has('getUserProfiles') || has('interactWithPauseUserButton'))
    ) {
      return true;
    }
    if (!has('getReporteesLimitRoles') || !['Volunteer', 'Manager'].includes(subject.role)) {
      return false;
    }
    const reportees = await getReportees(actor);
    return Boolean(reportees?.myteam?.some((member) => String(member._id) === String(subject._id)));
  };
}

module.exports = { NOTES_PERMISSION, createProfileNotesPermissionCheck };
