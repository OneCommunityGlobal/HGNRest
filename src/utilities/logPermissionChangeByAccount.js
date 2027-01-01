/* eslint-disable no-use-before-define */
const moment = require('moment-timezone');
const PermissionChangeLog = require('../models/permissionChangeLog');
const UserProfile = require('../models/userProfile');

// Helper function finds the latest log related to the permission
const findLatestRelatedLog = (roleId) =>
  new Promise((resolve, reject) => {
    PermissionChangeLog.findOne({ roleId })
      .sort({ logDateTime: -1 })
      .exec((err, document) => {
        if (err) {
          console.error(err);
          reject(err);
          return;
        }
        resolve(document);
      });
  });

// Logs a role's permission change after a successful save; never fails the request
const changedPermissionsLogger = async (req, savedRole) => {
  try {
    const dateTime = moment().tz('America/Los_Angeles').format();
    const { requestor } = req.body;
    const { roleId } = req.params;
    const { roleName } = savedRole;
    const permissions = [...savedRole.permissions];
    let permissionsAdded = [];
    let permissionsRemoved = [];

    // Find the latest log related to permission
    const document = await findLatestRelatedLog(roleId);

    if (document) {
      permissionsRemoved = document.permissions.filter((item) => !permissions.includes(item));
      permissionsAdded = permissions.filter((item) => !document.permissions.includes(item));
    } else {
      // else this is the first permissions change log for this particular role
      permissionsAdded = permissions;
    }

    if (permissionsAdded.length === 0 && permissionsRemoved.length === 0) {
      return; // No changes, nothing to log
    }

    // Editor email from the database, like the user permission log
    const requestorDoc = await UserProfile.findById(requestor.requestorId)
      .select('email')
      .lean()
      .exec();

    const logEntry = new PermissionChangeLog({
      logDateTime: dateTime,
      roleId,
      roleName,
      permissions,
      permissionsAdded,
      permissionsRemoved,
      requestorId: requestor.requestorId,
      requestorRole: requestor.role,
      requestorEmail: requestorDoc?.email ?? 'unknown',
    });

    await logEntry.save();
  } catch (error) {
    console.error('Error logging permission change:', error);
  }
};

module.exports = changedPermissionsLogger;
