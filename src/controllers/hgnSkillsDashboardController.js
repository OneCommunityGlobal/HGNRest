const mongoose = require('mongoose');
const FormResponse = require('../models/hgnFormResponse');
const UserProfile = require('../models/userProfile');
const DashboardMetadata = require('../models/HgnSkillsDashboardMetadata');
const TeamNotes = require('../models/HgnSkillsTeamNotes');
const { hasPermission } = require('../utilities/permissions');
const {
  CALL_DAYS,
  TEAM_NOTES_MAX_LENGTH,
  normalizeSlot,
  normalizeCallTime,
} = require('../utilities/hgnAvailability');

const DASHBOARD_PERMISSION = 'accessHgnSkillsDashboard';
// Core Team can view the dashboard; only Administrators and Owners may edit it.
const EDITOR_ROLES = new Set(['Administrator', 'Owner']);
const TEAM_ROLES = new Set(['Manager', 'Assistant Manager', 'Volunteer']);

const getEmail = (email) => email?.toLowerCase();

// Only the questionnaire fields the dashboard reads.
const FORM_RESPONSE_FIELDS = {
  user_id: 1,
  'userInfo.name': 1,
  'userInfo.email': 1,
  'userInfo.github': 1,
  'userInfo.slack': 1,
  'general.manager': 1,
  'general.hours': 1,
  'general.standup': 1,
  'general.availability': 1,
};

const CLIENT_ERROR_NAMES = new Set(['ValidationError', 'CastError']);

const getResponseEmails = (responses) =>
  responses.map((response) => response.userInfo?.email).filter(Boolean);

const getResponseUserIds = (responses) =>
  responses.map((response) => response.user_id).filter(Boolean);

const getResponseIdentifier = (response) => {
  if (response.user_id) {
    return String(response.user_id);
  }

  const email = getEmail(response.userInfo?.email);
  return email ? `email:${email.trim()}` : null;
};

const getLatestResponses = (responses) => {
  const latestByUser = new Map();

  responses.forEach((response) => {
    const identifier = getResponseIdentifier(response);

    if (!identifier) return;

    const existing = latestByUser.get(identifier);

    const responseDate = response._id
      ? new mongoose.Types.ObjectId(response._id).getTimestamp().getTime()
      : 0;

    const existingDate = existing?._id
      ? new mongoose.Types.ObjectId(existing._id).getTimestamp().getTime()
      : 0;

    if (!existing || responseDate > existingDate) {
      latestByUser.set(identifier, response);
    }
  });

  return Array.from(latestByUser.values());
};

const findProfiles = async (responses) => {
  const userIds = getResponseUserIds(responses);
  const emails = getResponseEmails(responses);

  return UserProfile.find({
    $or: [{ _id: { $in: userIds } }, { email: { $in: emails } }],
  })
    .select('_id firstName lastName email startDate teamCode teams isActive role')
    .lean();
};

const createProfileLookups = (profiles) => {
  const profileById = new Map();
  const profileByEmail = new Map();

  profiles.forEach((profile) => {
    profileById.set(String(profile._id), profile);

    if (profile.email) {
      profileByEmail.set(getEmail(profile.email), profile);
    }
  });

  return { profileById, profileByEmail };
};

const findProfileForResponse = (response, lookups) => {
  const { profileById, profileByEmail } = lookups;

  if (response.user_id) {
    const profile = profileById.get(String(response.user_id));

    if (profile) {
      return profile;
    }
  }

  return profileByEmail.get(getEmail(response.userInfo?.email));
};

const normalizeTeamCode = (teamCode) => (typeof teamCode === 'string' ? teamCode.trim() : '');

// Number of active people per team code, matching the counts shown in
// Reports -> Weekly Summaries Report -> Select Team Code.
const getTeamCodeCounts = async () => {
  const groups = await UserProfile.aggregate([
    { $match: { isActive: true, teamCode: { $nin: [null, ''] } } },
    { $group: { _id: '$teamCode', count: { $sum: 1 } } },
  ]);

  const counts = new Map();

  groups.forEach(({ _id: teamCode, count }) => {
    const code = normalizeTeamCode(teamCode);
    if (code) counts.set(code, (counts.get(code) || 0) + count);
  });

  return counts;
};

// Notes used to be saved per person. Until a team saves a shared note, show the
// newest old note from its members so nothing written before is lost.
const getOldNotesByCode = (profiles, metadataByUserId) => {
  const newestByCode = new Map();

  profiles.forEach((profile) => {
    const teamCode = normalizeTeamCode(profile.teamCode);
    const metadata = metadataByUserId.get(String(profile._id));
    if (!teamCode || !metadata?.teamNotes) return;

    const updatedAt = new Date(metadata.updatedAt || 0).getTime();
    const newest = newestByCode.get(teamCode);
    if (!newest || updatedAt > newest.updatedAt) {
      newestByCode.set(teamCode, { teamNotes: metadata.teamNotes, updatedAt });
    }
  });

  return new Map([...newestByCode].map(([teamCode, { teamNotes }]) => [teamCode, teamNotes]));
};

const getTeamNotesByCode = async (profiles, metadataByUserId) => {
  const teamCodes = [
    ...new Set(profiles.map((profile) => normalizeTeamCode(profile.teamCode)).filter(Boolean)),
  ];

  if (!teamCodes.length) return new Map();

  const records = await TeamNotes.find({
    teamCode: { $in: teamCodes },
  }).lean();

  return new Map([
    ...getOldNotesByCode(profiles, metadataByUserId),
    ...records.map((record) => [record.teamCode, record.teamNotes]),
  ]);
};

const getMetadataByUserId = async (responses, lookups) => {
  const userIds = [
    ...new Set(
      responses
        .map((response) => {
          const profile = findProfileForResponse(response, lookups);
          return profile ? String(profile._id) : null;
        })
        .filter(Boolean),
    ),
  ];

  const records = await DashboardMetadata.find({
    userId: { $in: userIds },
  }).lean();

  return new Map(records.map((record) => [String(record.userId), record]));
};

const getMemberMetadata = (profile, metadataByUserId) => {
  if (!profile) return null;
  return metadataByUserId.get(String(profile._id)) || null;
};

const getMemberName = (profile, response) => {
  if (!profile) return response.userInfo?.name || '';

  return `${profile.firstName || ''} ${profile.lastName || ''}`.trim();
};

const getMemberIdentity = (profile, response) => ({
  userId: profile ? String(profile._id) : null,
  name: getMemberName(profile, response),
  email: profile?.email || response.userInfo?.email || '',
  github: response.userInfo?.github || '',
  slack: response.userInfo?.slack || '',
  role: profile?.role || '',
  isActive: profile?.isActive ?? null,
  joiningDate: profile?.startDate || null,
  teamCode: normalizeTeamCode(profile?.teamCode),
});

const getMemberQuestionnaireData = (response) => ({
  managementInterest: response.general?.manager || '',
  weeklyHours: response.general?.hours || '',
  standup: response.general?.standup || '',
  availability: response.general?.availability || {},
});

const getMemberMetadataFields = (metadata) => ({
  teamRole: metadata?.teamRole || '',
  callTime: normalizeCallTime(metadata?.callTime),
});
const formatMember = (response, context) => {
  const { lookups, metadataByUserId, teamCodeCounts, teamNotesByCode } = context;
  const profile = findProfileForResponse(response, lookups);
  const metadata = getMemberMetadata(profile, metadataByUserId);
  const identity = getMemberIdentity(profile, response);

  return {
    ...identity,
    ...getMemberQuestionnaireData(response),
    ...getMemberMetadataFields(metadata),
    teamNotes: teamNotesByCode.get(identity.teamCode) ?? '',
    teamCodeMemberCount: identity.teamCode ? teamCodeCounts.get(identity.teamCode) || 0 : null,
  };
};

const buildDashboardResponse = async () => {
  const allResponses = await FormResponse.find({}, FORM_RESPONSE_FIELDS).lean();
  // De-duplicate to the latest response per volunteer before any other lookups.
  const responses = getLatestResponses(allResponses);

  const [profiles, teamCodeCounts] = await Promise.all([
    findProfiles(responses),
    getTeamCodeCounts(),
  ]);
  const lookups = createProfileLookups(profiles);
  const metadataByUserId = await getMetadataByUserId(responses, lookups);
  const teamNotesByCode = await getTeamNotesByCode(profiles, metadataByUserId);

  const context = {
    lookups,
    teamCodeCounts,
    metadataByUserId,
    teamNotesByCode,
  };

  return {
    members: responses.map((response) => formatMember(response, context)),
  };
};

const getRequestorId = (requestor) => {
  if (typeof requestor === 'string') {
    return requestor;
  }

  return requestor?.requestorId || requestor?._id || requestor?.userId || requestor?.userid || null;
};

const isAuthorized = async (requestor) => {
  const requestorId = getRequestorId(requestor);

  if (!requestorId || !mongoose.Types.ObjectId.isValid(requestorId)) {
    return false;
  }

  return hasPermission(String(requestorId), DASHBOARD_PERMISSION);
};

const canEdit = (requestor) => EDITOR_ROLES.has(requestor?.role);

const CALL_TIME_ERROR =
  'Call time must be { day, slot } with a Monday-Wednesday day and a 5AM-8PM slot';

// Each field parser adds to $set / $unset and returns an error message or null.
const applyTeamRole = (teamRole, { $set, $unset }) => {
  if (teamRole === '' || teamRole === null) {
    $unset.teamRole = '';
    return null;
  }
  if (!TEAM_ROLES.has(teamRole)) return 'Invalid team role';
  $set.teamRole = teamRole;
  return null;
};

const applyTeamNotes = (teamNotes, { $set }) => {
  if (typeof teamNotes !== 'string') return 'Team notes must be text';
  if (teamNotes.trim().length > TEAM_NOTES_MAX_LENGTH) {
    return `Team notes must be ${TEAM_NOTES_MAX_LENGTH} characters or fewer`;
  }
  $set.teamNotes = teamNotes.trim();
  return null;
};

// null clears the assigned call time.
const applyCallTime = (callTime, { $set, $unset }) => {
  if (callTime === null) {
    $unset.callTime = '';
    return null;
  }
  const { day, slot } = callTime || {};
  const normalizedSlot = normalizeSlot(slot);
  if (!CALL_DAYS.includes(day) || !normalizedSlot) return CALL_TIME_ERROR;
  $set.callTime = { day, slot: normalizedSlot };
  return null;
};

const FIELD_PARSERS = {
  teamRole: applyTeamRole,
  teamNotes: applyTeamNotes,
  callTime: applyCallTime,
};

// Builds the $set / $unset update from the request body.
// Returns { update } or { error } when a field is invalid.
const buildMetadataUpdate = (body) => {
  const changes = { $set: {}, $unset: {} };
  const fields = Object.keys(FIELD_PARSERS).filter((field) => Object.hasOwn(body, field));

  const error = fields.map((field) => FIELD_PARSERS[field](body[field], changes)).find(Boolean);

  if (error) return { error };

  const update = Object.fromEntries(
    Object.entries(changes).filter(([, values]) => Object.keys(values).length > 0),
  );

  return Object.keys(update).length ? { update } : { error: 'No valid fields provided' };
};

const saveIndividualMetadata = (userId, fields, unset, options) => {
  const individualUpdate = {};

  if (Object.keys(fields).length) {
    individualUpdate.$set = fields;
  }

  if (unset) {
    individualUpdate.$unset = unset;
  }

  return Object.keys(individualUpdate).length
    ? DashboardMetadata.findOneAndUpdate({ userId }, individualUpdate, options)
    : DashboardMetadata.findOne({ userId }).lean();
};
const getTeamNotesUpdateError = (teamCode, expectedTeamCode) => {
  if (!teamCode) {
    return {
      status: 400,
      message: 'A team code is required to save team notes',
    };
  }

  if (expectedTeamCode !== undefined && normalizeTeamCode(expectedTeamCode) !== teamCode) {
    return {
      status: 409,
      message: 'The volunteer changed teams. Refresh the dashboard and try again.',
    };
  }

  return null;
};
const hgnSkillsDashboardController = () => {
  const getSkillsSummary = async (req, res) => {
    try {
      if (!(await isAuthorized(req.body?.requestor))) {
        return res.status(403).json({ error: 'Not authorized' });
      }

      const dashboard = await buildDashboardResponse();
      return res.status(200).json(dashboard);
    } catch (error) {
      console.error('Error retrieving HGN skills summary:', error);
      return res.status(500).json({
        error: 'Failed to retrieve HGN skills summary',
      });
    }
  };

  const updateSkillsSummary = async (req, res) => {
    try {
      const requestor = req.body?.requestor;

      if (!canEdit(requestor) || !(await isAuthorized(requestor))) {
        return res.status(403).json({ error: 'Not authorized' });
      }

      const { userId } = req.params;

      if (!mongoose.Types.ObjectId.isValid(userId)) {
        return res.status(400).json({ error: 'Invalid user ID' });
      }

      const profile = await UserProfile.findById(userId).select('_id teamCode');

      if (!profile) {
        return res.status(404).json({ error: 'User not found' });
      }

      const { update, error } = buildMetadataUpdate(req.body);

      if (error) {
        return res.status(400).json({ error });
      }

      const teamCode = normalizeTeamCode(profile.teamCode);
      const { teamNotes, ...individualFields } = update.$set || {};
      const hasTeamNotesUpdate = teamNotes !== undefined;

      const teamError = hasTeamNotesUpdate
        ? getTeamNotesUpdateError(teamCode, req.body.expectedTeamCode)
        : null;

      if (teamError) {
        return res.status(teamError.status).json({
          error: teamError.message,
        });
      }

      const options = {
        new: true,
        upsert: true,
        runValidators: true,
        setDefaultsOnInsert: true,
      };

      const metadata = await saveIndividualMetadata(
        userId,
        individualFields,
        update.$unset,
        options,
      );

      let sharedNotes = null;

      if (hasTeamNotesUpdate) {
        sharedNotes = await TeamNotes.findOneAndUpdate(
          { teamCode },
          { $set: { teamNotes } },
          options,
        );
      } else if (teamCode) {
        sharedNotes = await TeamNotes.findOne({ teamCode }).lean();
      }

      return res.status(200).json({
        userId,
        teamCode,
        teamRole: metadata?.teamRole || '',
        teamNotes: sharedNotes?.teamNotes || '',
        callTime: normalizeCallTime(metadata?.callTime),
      });
    } catch (error) {
      if (CLIENT_ERROR_NAMES.has(error?.name)) {
        return res.status(400).json({ error: error.message });
      }

      console.error('Error updating HGN skills summary:', error);
      return res.status(500).json({
        error: 'Failed to update HGN skills summary',
      });
    }
  };

  return {
    getSkillsSummary,
    updateSkillsSummary,
  };
};

module.exports = hgnSkillsDashboardController;
