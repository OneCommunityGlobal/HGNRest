/**
 * Community Portal (HGN Phase 3) roles and permission keys.
 *
 * Community Member accounts
 * -------------------------
 * There is no separate "Community Member" account type or collection. A Community Member is an
 * existing HGN user profile (userProfile collection) that signs in to the Community Portal through
 * the secondary portal login (POST /api/bm/login). That login re-issues the user's HGN token with
 * `access.canAccessBMPortal = true`, which `requireCommunityEventAccess` checks. The HGN `role`
 * field on that same profile decides what the member can do in the portal:
 *
 *   HGN role            Community Portal capability
 *   ------------------  ---------------------------------------------------------------
 *   Visitor             Browse events, register, submit issues
 *   Activity Organizer  Visitor + create events, manage own events/FAQs/reschedules
 *   Resource Manager    Visitor + manage event resources assigned to them
 *   Administrator/Owner Everything above for every event + manual attendance correction
 *   Any other HGN role  Visitor-level access; extra powers only through granted permissions
 *
 * So no new "Community Member" role is created; the three Phase 3 roles below are the only new
 * role definitions and each is defined exactly once (see createInitialPermissions.js).
 */

const PHASE3_ROLES = Object.freeze({
  VISITOR: 'Visitor',
  ACTIVITY_ORGANIZER: 'Activity Organizer',
  RESOURCE_MANAGER: 'Resource Manager',
});

const COMMUNITY_PORTAL_PERMISSIONS = Object.freeze({
  // Create new community events
  CREATE_EVENTS: 'createCommunityEvents',
  // Edit, reschedule and manage FAQs of events the requestor created
  MANAGE_OWN_EVENTS: 'manageOwnCommunityEvents',
  // Edit, reschedule and manage FAQs (and resources) of every event
  MANAGE_ALL_EVENTS: 'manageAllCommunityEvents',
  // Update event resources whose `managedBy` is the requestor
  MANAGE_ASSIGNED_RESOURCES: 'manageAssignedEventResources',
  // Scan attendee QR codes or bracelets to check people in at on-site events
  CHECK_IN_ATTENDEES: 'checkInEventAttendees',
});

// Manual attendance correction stays limited to these roles (unchanged from before Phase 3).
const ATTENDANCE_CORRECTION_ROLES = Object.freeze(['Owner', 'Administrator']);

const canCorrectAttendance = (role) => ATTENDANCE_CORRECTION_ROLES.includes(role);

module.exports = {
  PHASE3_ROLES,
  COMMUNITY_PORTAL_PERMISSIONS,
  ATTENDANCE_CORRECTION_ROLES,
  canCorrectAttendance,
};
