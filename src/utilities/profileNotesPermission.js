const { PROTECTED_EMAIL_ACCOUNT, ALLOWED_EMAIL_ACCOUNT } = require('./constants');
const { hasPermission } = require('./permissions');

const NOTES_PERMISSION = 'seeAndEditUserNotes';
const DELETE_NOTES_PERMISSION = 'deleteUserNotes';
const GLOBAL_ROLES = new Set(['Owner', 'Administrator']);

const getTeamMembers = (actor) => require('../helpers/userHelper')().getTeamMembers(actor);

const normalizeEmail = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');

function createProfileNotesPermissionCheck(
  roles,
  getReportees = getTeamMembers,
  permission = NOTES_PERMISSION,
) {
  const isEditing = permission === NOTES_PERMISSION;
  return async function canAccessNotes(actor, subject, isSubject) {
    if (isSubject && isEditing) return hasPermission(actor, permission, { rolePermissions: [] });
    // The router reads these identities directly from the database on every request.
    // A missing identity cannot be treated as an unprotected profile.
    const subjectEmail = normalizeEmail(subject?.email);
    if (!subjectEmail) return false;
    const role = await roles.findOne({ roleName: actor.role }).select('permissions').lean();
    const has = (key) => hasPermission(actor, key, { rolePermissions: role?.permissions || [] });
    if (!(await has(permission))) return false;
    if (isSubject) return true;
    if (GLOBAL_ROLES.has(actor.role)) return true;

    const actorEmail = normalizeEmail(actor.email);
    if (!actorEmail) return false;
    const protectedProfile = PROTECTED_EMAIL_ACCOUNT.includes(subjectEmail);
    if (protectedProfile && !ALLOWED_EMAIL_ACCOUNT.includes(actorEmail)) return false;
    if (
      actor.role !== 'Manager' &&
      ((await has('getUserProfiles')) || (await has('interactWithPauseUserButton')))
    ) {
      return true;
    }
    if (
      !(await has('getReporteesLimitRoles')) ||
      !['Volunteer', 'Manager'].includes(subject.role)
    ) {
      return false;
    }
    const reportees = await getReportees(actor);
    return Boolean(reportees?.myteam?.some((member) => String(member._id) === String(subject._id)));
  };
}

function createProfileNotesDeletionCheck(roles, getReportees) {
  return createProfileNotesPermissionCheck(roles, getReportees, DELETE_NOTES_PERMISSION);
}

module.exports = {
  NOTES_PERMISSION,
  DELETE_NOTES_PERMISSION,
  createProfileNotesPermissionCheck,
  createProfileNotesDeletionCheck,
};
