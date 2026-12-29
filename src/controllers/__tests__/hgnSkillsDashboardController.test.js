jest.mock('../../models/hgnFormResponse');
jest.mock('../../models/userProfile');
jest.mock('../../models/HgnSkillsDashboardMetadata');
jest.mock('../../models/HgnSkillsTeamNotes');
jest.mock('../../utilities/permissions', () => ({
  hasPermission: jest.fn(),
}));

const FormResponse = require('../../models/hgnFormResponse');
const UserProfile = require('../../models/userProfile');
const DashboardMetadata = require('../../models/HgnSkillsDashboardMetadata');
const TeamNotes = require('../../models/HgnSkillsTeamNotes');
const { hasPermission } = require('../../utilities/permissions');
const hgnSkillsDashboardController = require('../hgnSkillsDashboardController');

describe('HgnSkillsDashboardController', () => {
  let req;
  let res;
  let controller;

  const requestorId = '507f1f77bcf86cd799439011';
  const userId = '507f1f77bcf86cd799439012';

  const mockQuery = (result) => ({
    lean: jest.fn().mockResolvedValue(result),
  });

  const mockSelectQuery = (result) => ({
    select: jest.fn().mockReturnValue(mockQuery(result)),
  });

  beforeEach(() => {
    jest.clearAllMocks();

    req = {
      params: {},
      body: {
        requestor: { requestorId, role: 'Administrator' },
      },
    };

    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };

    controller = hgnSkillsDashboardController();

    hasPermission.mockResolvedValue(true);

    FormResponse.find.mockReturnValue(mockQuery([]));
    UserProfile.find.mockReturnValue(mockSelectQuery([]));
    UserProfile.aggregate.mockResolvedValue([]);
    DashboardMetadata.find.mockReturnValue(mockQuery([]));
  });
  DashboardMetadata.findOne.mockReturnValue(mockQuery(null));
  TeamNotes.find.mockReturnValue(mockQuery([]));
  TeamNotes.findOne.mockReturnValue(mockQuery(null));

  it.each([
    ['TEAM02', 'New team notes'],
    ['team01', 'Case-sensitive team notes'],
    ['TEAM03', ''],
  ])('should display the correct notes after moving to %s', async (newTeamCode, newNotes) => {
    const otherUserId = '507f1f77bcf86cd799439013';

    FormResponse.find.mockReturnValue(mockQuery([{ user_id: userId }, { user_id: otherUserId }]));

    UserProfile.find.mockReturnValueOnce(
      mockSelectQuery([
        { _id: userId, teamCode: 'TEAM01' },
        { _id: otherUserId, teamCode: 'TEAM01' },
      ]),
    );

    const originalNotes = {
      teamCode: 'TEAM01',
      teamNotes: 'Original team notes',
    };

    TeamNotes.find.mockReturnValueOnce(mockQuery([originalNotes]));

    await controller.getSkillsSummary(req, res);

    expect(res.json.mock.calls[0][0].members[0].teamNotes).toBe('Original team notes');

    UserProfile.find.mockReturnValueOnce(
      mockSelectQuery([
        { _id: userId, teamCode: newTeamCode },
        { _id: otherUserId, teamCode: 'TEAM01' },
      ]),
    );

    const notes = [originalNotes];

    if (newNotes) {
      notes.push({ teamCode: newTeamCode, teamNotes: newNotes });
    }

    TeamNotes.find.mockReturnValueOnce(mockQuery(notes));

    await controller.getSkillsSummary(req, res);

    const { members } = res.json.mock.calls[1][0];

    expect(members.find((member) => member.userId === userId)).toEqual(
      expect.objectContaining({
        teamCode: newTeamCode,
        teamNotes: newNotes,
      }),
    );

    expect(members.find((member) => member.userId === otherUserId)).toEqual(
      expect.objectContaining({
        teamCode: 'TEAM01',
        teamNotes: 'Original team notes',
      }),
    );

    expect(TeamNotes.findOneAndUpdate).not.toHaveBeenCalled();
  });
  it('should return the same notes for members of the same team', async () => {
    const otherUserId = '507f1f77bcf86cd799439013';

    FormResponse.find.mockReturnValue(mockQuery([{ user_id: userId }, { user_id: otherUserId }]));

    UserProfile.find.mockReturnValue(
      mockSelectQuery([
        { _id: userId, teamCode: 'TEAM01' },
        { _id: otherUserId, teamCode: 'TEAM01' },
      ]),
    );

    TeamNotes.find.mockReturnValue(
      mockQuery([
        {
          teamCode: 'TEAM01',
          teamNotes: 'Shared team notes',
        },
      ]),
    );

    await controller.getSkillsSummary(req, res);

    expect(res.status).toHaveBeenCalledWith(200);

    const { members } = res.json.mock.calls[0][0];

    expect(members).toHaveLength(2);
    expect(members[0].teamNotes).toBe('Shared team notes');
    expect(members[1].teamNotes).toBe('Shared team notes');

    expect(TeamNotes.find).toHaveBeenCalledWith({
      teamCode: { $in: ['TEAM01'] },
    });
  });

  describe('getSkillsSummary', () => {
    it('should return only the latest questionnaire response for each volunteer', async () => {
      const olderResponse = {
        _id: '6507f1f77bcf860001234567',
        user_id: userId,
        userInfo: {
          name: 'Test User',
          email: 'test@example.com',
          github: 'old-github',
          slack: 'old-slack',
        },
        general: {
          manager: 'No',
          hours: '5',
        },
      };

      const latestResponse = {
        _id: '6607f1f77bcf860001234567',
        user_id: userId,
        userInfo: {
          name: 'Test User',
          email: 'test@example.com',
          github: 'new-github',
          slack: 'new-slack',
        },
        general: {
          manager: 'Yes',
          hours: '10',
        },
      };

      const profile = {
        _id: userId,
        firstName: 'Test',
        lastName: 'User',
        email: 'test@example.com',
        isActive: true,
      };

      FormResponse.find.mockReturnValue(mockQuery([olderResponse, latestResponse]));
      UserProfile.find.mockReturnValue(mockSelectQuery([profile]));

      await controller.getSkillsSummary(req, res);

      const dashboard = res.json.mock.calls[0][0];

      expect(res.status).toHaveBeenCalledWith(200);
      expect(dashboard.members).toHaveLength(1);
      expect(dashboard.members[0]).toEqual(
        expect.objectContaining({
          userId,
          managementInterest: 'Yes',
          weeklyHours: '10',
          github: 'new-github',
          slack: 'new-slack',
        }),
      );

      // Only the needed questionnaire fields are loaded, and profiles are
      // looked up for the de-duplicated responses only.
      expect(FormResponse.find).toHaveBeenCalledWith(
        {},
        expect.objectContaining({
          user_id: 1,
          'general.availability': 1,
          'userInfo.github': 1,
          'userInfo.slack': 1,
        }),
      );
      const profileQuery = UserProfile.find.mock.calls[0][0];
      expect(profileQuery.$or[0]._id.$in).toEqual([userId]);
    });
    it('should return empty GitHub and Slack values when missing', async () => {
      FormResponse.find.mockReturnValue(
        mockQuery([
          {
            user_id: userId,
            userInfo: {
              name: 'Test User',
              email: 'test@example.com',
            },
          },
        ]),
      );

      await controller.getSkillsSummary(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json.mock.calls[0][0].members[0]).toEqual(
        expect.objectContaining({
          github: '',
          slack: '',
        }),
      );
    });
    it('should return 403 when the requestor is not authorized', async () => {
      hasPermission.mockResolvedValue(false);

      await controller.getSkillsSummary(req, res);

      expect(hasPermission).toHaveBeenCalledWith(requestorId, 'accessHgnSkillsDashboard');
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Not authorized',
      });
      expect(FormResponse.find).not.toHaveBeenCalled();
    });

    it('should return empty members when no data exists', async () => {
      await controller.getSkillsSummary(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ members: [] });
    });

    it('should return questionnaire, profile, team code count, and metadata information', async () => {
      const response = {
        user_id: userId,
        userInfo: {
          name: 'Test User',
          email: 'test@example.com',
        },
        general: {
          manager: 'Yes',
          hours: '10',
          standup: 'Yes',
          availability: {
            Monday: 'Available',
          },
        },
      };

      const profile = {
        _id: userId,
        firstName: 'Test',
        lastName: 'User',
        email: 'test@example.com',
        startDate: new Date('2025-01-01'),
        teamCode: 'TEAM01',
        isActive: true,
      };

      const metadata = {
        userId,
        teamRole: 'Manager',
        teamNotes: 'Test notes',
        callTime: { day: 'Monday', slot: '6PM-7PM' },
      };

      FormResponse.find.mockReturnValue(mockQuery([response]));
      UserProfile.find.mockReturnValue(mockSelectQuery([profile]));
      UserProfile.aggregate.mockResolvedValue([
        { _id: 'TEAM01', count: 4 },
        { _id: 'TEAM01 ', count: 1 },
        { _id: 'OTHER', count: 7 },
      ]);
      DashboardMetadata.find.mockReturnValue(mockQuery([metadata]));
      TeamNotes.find.mockReturnValue(
        mockQuery([
          {
            teamCode: 'TEAM01',
            teamNotes: 'Test notes',
          },
        ]),
      );
      await controller.getSkillsSummary(req, res);

      expect(res.status).toHaveBeenCalledWith(200);

      expect(res.json).toHaveBeenCalledWith({
        members: [
          expect.objectContaining({
            userId,
            name: 'Test User',
            email: 'test@example.com',
            isActive: true,
            teamCode: 'TEAM01',
            managementInterest: 'Yes',
            weeklyHours: '10',
            teamRole: 'Manager',
            teamNotes: 'Test notes',
            teamCodeMemberCount: 5,
            callTime: { day: 'Monday', slot: '6PM-7PM' },
          }),
        ],
      });
    });

    it('should convert legacy one-hour call times and drop invalid ones', async () => {
      const otherUserId = '507f1f77bcf86cd799439014';
      const responses = [
        { user_id: userId, userInfo: { name: 'A', email: 'a@example.com' } },
        { user_id: otherUserId, userInfo: { name: 'B', email: 'b@example.com' } },
      ];
      const profiles = [
        { _id: userId, email: 'a@example.com' },
        { _id: otherUserId, email: 'b@example.com' },
      ];
      const metadata = [
        {
          userId,
          callTime: { day: 'Tuesday', startTime: '05:00', endTime: '06:00', timezone: 'PT' },
        },
        {
          userId: otherUserId,
          callTime: { day: 'Monday', startTime: '04:22', endTime: '19:23', timezone: 'PT' },
        },
      ];

      FormResponse.find.mockReturnValue(mockQuery(responses));
      UserProfile.find.mockReturnValue(mockSelectQuery(profiles));
      DashboardMetadata.find.mockReturnValue(mockQuery(metadata));

      await controller.getSkillsSummary(req, res);

      const { members } = res.json.mock.calls[0][0];
      const byId = Object.fromEntries(members.map((member) => [member.userId, member]));

      expect(byId[userId].callTime).toEqual({ day: 'Tuesday', slot: '5AM-6AM' });
      expect(byId[otherUserId].callTime).toBeNull();
      expect(byId[otherUserId].teamCodeMemberCount).toBeNull();
    });

    it('should return 500 when dashboard retrieval fails', async () => {
      FormResponse.find.mockImplementation(() => {
        throw new Error('Database error');
      });

      await controller.getSkillsSummary(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Failed to retrieve HGN skills summary',
      });
    });
  });

  describe('updateSkillsSummary', () => {
    beforeEach(() => {
      req.params.userId = userId;

      UserProfile.findById.mockReturnValue({
        select: jest.fn().mockResolvedValue({
          _id: userId,
          teamCode: 'TEAM01',
        }),
      });
    });

    it('should return 403 when the requestor is not authorized', async () => {
      hasPermission.mockResolvedValue(false);

      await controller.updateSkillsSummary(req, res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(DashboardMetadata.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('should reject an invalid user ID', async () => {
      req.params.userId = 'invalid-id';

      await controller.updateSkillsSummary(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Invalid user ID',
      });
    });

    it('should return 404 when the user does not exist', async () => {
      UserProfile.findById.mockReturnValue({
        select: jest.fn().mockResolvedValue(null),
      });

      await controller.updateSkillsSummary(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({
        error: 'User not found',
      });
    });

    it('should update team role, shared notes, and a normalized call time slot', async () => {
      req.body = {
        requestor: { requestorId, role: 'Owner' },
        teamRole: 'Manager',
        teamNotes: '  Updated team notes  ',
        callTime: { day: 'Monday', slot: ' 5AM- 6AM' },
      };

      DashboardMetadata.findOneAndUpdate.mockResolvedValue({
        userId,
        teamRole: 'Manager',
        callTime: { day: 'Monday', slot: '5AM-6AM' },
      });

      TeamNotes.findOneAndUpdate.mockResolvedValue({
        teamCode: 'TEAM01',
        teamNotes: 'Updated team notes',
      });

      await controller.updateSkillsSummary(req, res);

      expect(DashboardMetadata.findOneAndUpdate).toHaveBeenCalledWith(
        { userId },
        {
          $set: {
            teamRole: 'Manager',
            callTime: { day: 'Monday', slot: '5AM-6AM' },
          },
        },
        expect.objectContaining({
          new: true,
          upsert: true,
          runValidators: true,
        }),
      );

      expect(TeamNotes.findOneAndUpdate).toHaveBeenCalledWith(
        { teamCode: 'TEAM01' },
        { $set: { teamNotes: 'Updated team notes' } },
        expect.objectContaining({
          new: true,
          upsert: true,
          runValidators: true,
        }),
      );

      expect(res.status).toHaveBeenCalledWith(200);

      expect(res.json).toHaveBeenCalledWith({
        userId,
        teamCode: 'TEAM01',
        teamRole: 'Manager',
        teamNotes: 'Updated team notes',
        callTime: { day: 'Monday', slot: '5AM-6AM' },
      });
    });

    it.each([
      ['  Updated notes  ', 'Updated notes'],
      ['', ''],
    ])(
      'should save shared team notes without modifying individual metadata',
      async (input, expected) => {
        req.body.teamNotes = input;

        TeamNotes.findOneAndUpdate.mockResolvedValueOnce({
          teamCode: 'TEAM01',
          teamNotes: expected,
        });

        await controller.updateSkillsSummary(req, res);

        expect(TeamNotes.findOneAndUpdate).toHaveBeenCalledWith(
          { teamCode: 'TEAM01' },
          { $set: { teamNotes: expected } },
          expect.any(Object),
        );

        expect(DashboardMetadata.findOneAndUpdate).not.toHaveBeenCalled();

        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.json).toHaveBeenCalledWith(
          expect.objectContaining({
            teamCode: 'TEAM01',
            teamNotes: expected,
          }),
        );
      },
    );
    it.each([
      ['', 400, 'A team code is required to save team notes'],
      ['TEAM02', 409, 'The volunteer changed teams. Refresh the dashboard and try again.'],
    ])('should reject an invalid team notes update', async (teamCode, status, message) => {
      UserProfile.findById.mockReturnValue({
        select: jest.fn().mockResolvedValue({
          _id: userId,
          teamCode,
        }),
      });

      req.body.teamNotes = 'Updated notes';
      req.body.expectedTeamCode = 'TEAM01';

      await controller.updateSkillsSummary(req, res);

      expect(res.status).toHaveBeenCalledWith(status);
      expect(res.json).toHaveBeenCalledWith({ error: message });
      expect(TeamNotes.findOneAndUpdate).not.toHaveBeenCalled();
      expect(DashboardMetadata.findOneAndUpdate).not.toHaveBeenCalled();
    });
    it('should clear the call time and team role', async () => {
      req.body = {
        requestor: { requestorId, role: 'Administrator' },
        callTime: null,
        teamRole: '',
      };

      DashboardMetadata.findOneAndUpdate.mockResolvedValue({ userId });

      await controller.updateSkillsSummary(req, res);

      expect(DashboardMetadata.findOneAndUpdate).toHaveBeenCalledWith(
        { userId },
        { $unset: { callTime: '', teamRole: '' } },
        expect.any(Object),
      );
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ callTime: null }));
    });

    it.each([
      ['a day outside Mon-Wed', { day: 'Thursday', slot: '5AM-6AM' }],
      ['a slot before the window', { day: 'Monday', slot: '4AM-5AM' }],
      ['a slot after the window', { day: 'Monday', slot: '8PM-9PM' }],
      ['a multi-hour range', { day: 'Monday', slot: '5AM-7AM' }],
      ['the N/A option', { day: 'Monday', slot: 'N/A' }],
      ['a missing slot', { day: 'Monday' }],
      ['the legacy start/end shape', { day: 'Monday', startTime: '05:00', endTime: '06:00' }],
    ])('should reject a call time with %s', async (_label, callTime) => {
      req.body.callTime = callTime;

      await controller.updateSkillsSummary(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(DashboardMetadata.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('should reject an unknown team role', async () => {
      req.body.teamRole = 'Boss';

      await controller.updateSkillsSummary(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'Invalid team role' });
    });

    it('should not let Core Team members edit', async () => {
      req.body.requestor.role = 'Core Team';
      req.body.teamNotes = 'Notes';

      await controller.updateSkillsSummary(req, res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(DashboardMetadata.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('should ignore fields that are not editable', async () => {
      req.body.callAvailabilityNotes = 'Removed field';

      await controller.updateSkillsSummary(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'No valid fields provided' });
    });

    it('should reject requests without editable fields', async () => {
      req.body = {
        requestor: { requestorId, role: 'Administrator' },
      };

      await controller.updateSkillsSummary(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'No valid fields provided',
      });
    });

    it('should reject team notes that are too long', async () => {
      req.body.teamNotes = 'a'.repeat(2001);

      await controller.updateSkillsSummary(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(DashboardMetadata.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it.each(['ValidationError', 'CastError'])(
      'should return 400 when Mongoose throws a %s',
      async (name) => {
        const error = new Error('Bad value');
        error.name = name;
        TeamNotes.findOneAndUpdate.mockRejectedValueOnce(error);
        req.body.teamNotes = 'Updated notes';

        await controller.updateSkillsSummary(req, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({ error: 'Bad value' });
      },
    );

    it('should return 500 when the update fails', async () => {
      TeamNotes.findOneAndUpdate.mockRejectedValueOnce(new Error('Database error'));

      req.body.teamNotes = 'Updated notes';

      await controller.updateSkillsSummary(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Failed to update HGN skills summary',
      });
    });
  });
});
