const { PROTECTED_EMAIL_ACCOUNT, ALLOWED_EMAIL_ACCOUNT } = require('./constants');

const NOTES_PERMISSION = 'seeAndEditUserNotes';
const DEFAULT_ROLES = new Set(['Owner', 'Administrator', 'Manager']);

function createProfileNotesPermissionCheck(roles) {
  return async function canEditNotes(actor, subject) {
    // Individual grants stay inactive until their profile scope is defined.
    if (
      !DEFAULT_ROLES.has(actor.role) ||
      !subject?.email ||
      (PROTECTED_EMAIL_ACCOUNT.includes(subject.email.toLowerCase()) &&
        !ALLOWED_EMAIL_ACCOUNT.includes(actor.email?.toLowerCase())) ||
      actor.permissions?.removedDefaultPermissions?.includes(NOTES_PERMISSION)
    ) {
      return false;
    }

    const role = await roles.findOne({ roleName: actor.role }).select('permissions').lean();
    return Boolean(role?.permissions?.includes(NOTES_PERMISSION));
  };
}

module.exports = { NOTES_PERMISSION, createProfileNotesPermissionCheck };
