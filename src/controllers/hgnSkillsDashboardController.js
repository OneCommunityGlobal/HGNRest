const mongoose = require('mongoose');
const FormResponse = require('../models/hgnFormResponse');
const UserProfile = require('../models/userProfile');
const Team = require('../models/team');
const DashboardMetadata = require('../models/HgnSkillsDashboardMetadata');
const { hasPermission } = require('../utilities/permissions');

const DASHBOARD_PERMISSION = 'accessHgnSkillsDashboard';

const getEmail = (email) => email?.toLowerCase();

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

const buildTeamData = (teams) => {
  const teamMemberships = new Map();
  const teamMemberCounts = new Map();

  teams.forEach((team) => {
    const visibleMembers = (team.members || []).filter((member) => member.visible !== false);

    const distinctMemberIds = new Set(visibleMembers.map((member) => String(member.userId)));

    teamMemberCounts.set(String(team._id), distinctMemberIds.size);

    visibleMembers.forEach((member) => {
      const memberId = String(member.userId);

      if (!teamMemberships.has(memberId)) {
        teamMemberships.set(memberId, []);
      }

      teamMemberships.get(memberId).push({
        teamId: String(team._id),
        teamName: team.teamName,
        memberCount: distinctMemberIds.size,
      });
    });
  });

  return { teamMemberships, teamMemberCounts };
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

const getMemberTeams = (profile, teamMemberships) => {
  if (!profile) return [];
  return teamMemberships.get(String(profile._id)) || [];
};

const getMemberName = (profile, response) => {
  if (!profile) return response.userInfo?.name || '';

  return `${profile.firstName || ''} ${profile.lastName || ''}`.trim();
};

const getMemberIdentity = (profile, response) => ({
  userId: profile ? String(profile._id) : null,
  name: getMemberName(profile, response),
  email: profile?.email || response.userInfo?.email || '',
  role: profile?.role || '',
  isActive: profile?.isActive ?? null,
  joiningDate: profile?.startDate || null,
  teamCode: profile?.teamCode || '',
});

const getMemberQuestionnaireData = (response) => ({
  managementInterest: response.general?.manager || '',
  weeklyHours: response.general?.hours || '',
  standup: response.general?.standup || '',
  availability: response.general?.availability || {},
});

const getMemberMetadataFields = (metadata) => ({
  teamRole: metadata?.teamRole || '',
  teamNotes: metadata?.teamNotes || '',
  callAvailabilityNotes: metadata?.callAvailabilityNotes || '',
  callTime: metadata?.callTime || null,
});

const formatMember = (response, context) => {
  const { lookups, metadataByUserId, teamMemberships } = context;
  const profile = findProfileForResponse(response, lookups);
  const metadata = getMemberMetadata(profile, metadataByUserId);
  const teams = getMemberTeams(profile, teamMemberships);

  return {
    ...getMemberIdentity(profile, response),
    ...getMemberQuestionnaireData(response),
    ...getMemberMetadataFields(metadata),
    teams,
    teamMemberCounts: teams.map((team) => ({
      teamId: team.teamId,
      count: team.memberCount,
    })),
  };
};

const formatTeam = (team, teamMemberCounts) => ({
  teamId: String(team._id),
  teamName: team.teamName,
  isActive: team.isActive,
  memberCount: teamMemberCounts.get(String(team._id)) || 0,
});

const buildDashboardResponse = async () => {
  const allResponses = await FormResponse.find().lean();
  const profiles = await findProfiles(allResponses);
  const lookups = createProfileLookups(profiles);
  const responses = getLatestResponses(allResponses);

  const teams = await Team.find().select('teamName isActive members').lean();

  const { teamMemberships, teamMemberCounts } = buildTeamData(teams);
  const metadataByUserId = await getMetadataByUserId(responses, lookups);

  const context = {
    lookups,
    teamMemberships,
    metadataByUserId,
  };

  return {
    members: responses.map((response) => formatMember(response, context)),
    teams: teams.map((team) => formatTeam(team, teamMemberCounts)),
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
      if (!(await isAuthorized(req.body?.requestor))) {
        return res.status(403).json({ error: 'Not authorized' });
      }

      const { userId } = req.params;

      if (!mongoose.Types.ObjectId.isValid(userId)) {
        return res.status(400).json({ error: 'Invalid user ID' });
      }

      const profile = await UserProfile.findById(userId).select('_id');

      if (!profile) {
        return res.status(404).json({ error: 'User not found' });
      }

      const allowedFields = ['teamRole', 'teamNotes', 'callAvailabilityNotes', 'callTime'];

      const updates = {};

      allowedFields.forEach((field) => {
        if (Object.prototype.hasOwnProperty.call(req.body, field)) {
          updates[field] = req.body[field];
        }
      });

      if (Object.keys(updates).length === 0) {
        return res.status(400).json({
          error: 'No valid fields provided',
        });
      }

      const metadata = await DashboardMetadata.findOneAndUpdate(
        { userId },
        { $set: updates },
        {
          new: true,
          upsert: true,
          runValidators: true,
          setDefaultsOnInsert: true,
        },
      );

      return res.status(200).json(metadata);
    } catch (error) {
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
