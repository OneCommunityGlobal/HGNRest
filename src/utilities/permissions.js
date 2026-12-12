const Role = require('../models/role');
const UserProfile = require('../models/userProfile');
const serverCache = require('./nodeCache')();
const userService = require('../services/userService');
const Logger = require('../startup/logger');
const { PROTECTED_EMAIL_ACCOUNT, ALLOWED_EMAIL_ACCOUNT } = require('./constants');

const hasDefaultPermissionRemoved = async (userId, action) =>
  UserProfile.findById(userId)
    .select('permissions')
    .exec()
    .then((doc) => (doc?.permissions?.removedDefaultPermissions || []).includes(action))
    .catch(() => false);

const hasRolePermission = async (role, action) =>
  Role.findOne({ roleName: role })
    .exec()
    .then((doc) => (doc?.permissions || []).includes(action))
    .catch(() => false);

const hasIndividualPermission = async (userId, action) =>
  UserProfile.findById(userId)
    .select('permissions')
    .exec()
    .then((doc) => (doc?.permissions?.frontPermissions || []).includes(action))
    .catch(() => false);

const resolveRequestorRole = async (requestorId) =>
  UserProfile.findById(requestorId)
    .select('role')
    .lean()
    .exec()
    .then((doc) => (doc ? doc.role : null))
    .catch(() => null);

const getRequestorIdFromObject = (requestor) =>
  requestor?.requestorId || requestor?._id || requestor?.userId || requestor?.userid || null;

const normalizeRequestor = async (requestor) => {
  if (!requestor) {
    return null;
  }

  if (typeof requestor === 'string') {
    const role = await resolveRequestorRole(requestor);
    return role ? { requestorId: requestor, role } : null;
  }

  const requestorId = getRequestorIdFromObject(requestor);

  if (!requestorId) {
    return null;
  }

  if (requestor.role) {
    return {
      ...requestor,
      requestorId,
      role: requestor.role,
    };
  }

  const role = await resolveRequestorRole(requestorId);
  return role ? { ...requestor, requestorId, role } : null;
};

const hasPermission = async (requestor, action) => {
  const normalizedRequestor = await normalizeRequestor(requestor);

  if (!normalizedRequestor) {
    return false;
  }

  const defaultRemoved =
    normalizedRequestor.requestorId &&
    (await hasDefaultPermissionRemoved(normalizedRequestor.requestorId, action));
  const roleHasPermission = await hasRolePermission(normalizedRequestor.role, action);
  const individualHasPermission =
    normalizedRequestor.requestorId &&
    (await hasIndividualPermission(normalizedRequestor.requestorId, action));

  return (!defaultRemoved && roleHasPermission) || individualHasPermission;
};

function getDistinct(arr1, arr2) {
  // Merge arrays and reduce to distinct elements
  const distinctArray = arr1.concat(arr2).reduce((acc, curr) => {
    if (acc.indexOf(curr) === -1) {
      acc.push(curr);
    }
    return acc;
  }, []);

  return distinctArray;
}
/**
 * Check if requestor can update specific Jae related user. Return false if requestor not allowed to update. Otherwise, return true.
 * @param {*} requestorId
 * @param {*} userId
 * @returns
 */
const isTargetAccountValid = async (targetUserId, protectedEmailAccountIds) => {
  if (protectedEmailAccountIds.includes(targetUserId)) {
    return true;
  }

  try {
    const targetUser = await UserProfile.findById(targetUserId).select('email').lean().exec();

    if (!targetUser) {
      return false;
    }

    if (PROTECTED_EMAIL_ACCOUNT.includes(targetUser.email)) {
      Logger.logInfo('Protected account missing from authorization cache. Denying update.');
      return false;
    }

    return true;
  } catch (error) {
    Logger.logException(error, 'Error verifying target account protection');
    return false;
  }
};
const canRequestorUpdateUser = async (requestorId, targetUserId) => {
  let protectedEmailAccountIds = [];
  let allowedEmailAccountIds = [];
  const emailToQuery = getDistinct(PROTECTED_EMAIL_ACCOUNT, ALLOWED_EMAIL_ACCOUNT);
  // Persist the list of protected email accounts in the application cache
  if (
    !serverCache.hasCache('protectedEmailAccountIds') ||
    !serverCache.hasCache('allowedEmailAccountIds')
  ) {
    try {
      // get the user info by email accounts
      const query = await userService.getUserIdAndEmailByEmails(emailToQuery);
      if (!Array.isArray(query) || query.length === 0) {
        Logger.logInfo('Protected account lookup returned no accounts. Denying update.');
        return false;
      }
      // Check if all protected email accounts were found
      if (query.length !== emailToQuery.length) {
        // find out which email accounts were not found
        const notFoundEmails = emailToQuery.filter(
          (entity) => !query.map(({ email }) => email).includes(entity),
        );
        Logger.logInfo(
          `The following protected email accounts were not found in the ${process.env.NODE_ENV} database: ${notFoundEmails.join(', ')}.`,
        );
      }
      // Find out a list of protected email account ids and allowed email id
      allowedEmailAccountIds = query
        .filter(({ email }) => ALLOWED_EMAIL_ACCOUNT.includes(email))
        .map(({ _id }) => _id.toString());
      protectedEmailAccountIds = query
        .filter(({ email }) => PROTECTED_EMAIL_ACCOUNT.includes(email))
        .map(({ _id }) => _id.toString());

      serverCache.setCache('protectedEmailAccountIds', protectedEmailAccountIds);
      serverCache.setCache('allowedEmailAccountIds', allowedEmailAccountIds);
      // Redefine time to live to 1 hour for this specific key
      serverCache.setKeyTimeToLive('protectedEmailAccountIds', 60 * 60);
      serverCache.setKeyTimeToLive('allowedEmailAccountIds', 60 * 60);
    } catch (error) {
      Logger.logException(error, 'Error getting protected email accounts');
      return false;
    }
  } else {
    protectedEmailAccountIds = serverCache.getCache('protectedEmailAccountIds');
    allowedEmailAccountIds = serverCache.getCache('allowedEmailAccountIds');

    if (
      !Array.isArray(protectedEmailAccountIds) ||
      !Array.isArray(allowedEmailAccountIds) ||
      protectedEmailAccountIds.length === 0 ||
      allowedEmailAccountIds.length === 0
    ) {
      Logger.logInfo('Invalid protected-account cache. Denying update.');
      return false;
    }
  }
  if (!(await isTargetAccountValid(targetUserId, protectedEmailAccountIds))) {
    return false;
  }
  // Check requestor edit permission and check target user is protected or not.
  return !(
    protectedEmailAccountIds.includes(targetUserId) && !allowedEmailAccountIds.includes(requestorId)
  );
};

module.exports = { hasPermission, canRequestorUpdateUser };
