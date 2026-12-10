jest.mock('../../models/hgnFormResponse');
jest.mock('../../models/userProfile');
jest.mock('../../models/team');
jest.mock('../../models/HgnSkillsDashboardMetadata');
jest.mock('../../utilities/permissions', () => ({
  hasPermission: jest.fn(),
}));

const FormResponse = require('../../models/hgnFormResponse');
const UserProfile = require('../../models/userProfile');
const Team = require('../../models/team');
const DashboardMetadata = require('../../models/HgnSkillsDashboardMetadata');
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
        requestor: { requestorId },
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
    Team.find.mockReturnValue(mockSelectQuery([]));
    DashboardMetadata.find.mockReturnValue(mockQuery([]));
  });

  describe('getSkillsSummary', () => {
    it('should return only the latest questionnaire response for each volunteer', async () => {
      const olderResponse = {
        _id: '6507f1f77bcf860001234567',
        user_id: userId,
        userInfo: {
          name: 'Test User',
          email: 'test@example.com',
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

    it('should return empty members and teams when no data exists', async () => {
      await controller.getSkillsSummary(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        members: [],
        teams: [],
      });
    });

    it('should return questionnaire, profile, team, and metadata information', async () => {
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

      const team = {
        _id: '507f1f77bcf86cd799439013',
        teamName: 'Test Team',
        isActive: true,
        members: [
          {
            userId,
            visible: true,
          },
        ],
      };

      const metadata = {
        userId,
        teamRole: 'Manager',
        teamNotes: 'Test notes',
        callAvailabilityNotes: 'Weekday evenings',
        callTime: {
          day: 'Monday',
          startTime: '18:00',
          endTime: '19:00',
          timezone: 'PT',
        },
      };

      FormResponse.find.mockReturnValue(mockQuery([response]));
      UserProfile.find.mockReturnValue(mockSelectQuery([profile]));
      Team.find.mockReturnValue(mockSelectQuery([team]));
      DashboardMetadata.find.mockReturnValue(mockQuery([metadata]));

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
            callAvailabilityNotes: 'Weekday evenings',
            teams: [
              expect.objectContaining({
                teamName: 'Test Team',
                memberCount: 1,
              }),
            ],
          }),
        ],
        teams: [
          expect.objectContaining({
            teamName: 'Test Team',
            isActive: true,
            memberCount: 1,
          }),
        ],
      });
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
        select: jest.fn().mockResolvedValue({ _id: userId }),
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

    it('should update team notes and call availability', async () => {
      req.body = {
        requestor: { requestorId },
        teamRole: 'Manager',
        teamNotes: 'Updated team notes',
        callAvailabilityNotes: 'Available on weekdays',
        callTime: {
          day: 'Monday',
          startTime: '18:00',
          endTime: '19:00',
          timezone: 'PT',
        },
      };

      const updatedMetadata = {
        userId,
        teamNotes: 'Updated team notes',
        callAvailabilityNotes: 'Available on weekdays',
        teamRole: 'Manager',
      };

      DashboardMetadata.findOneAndUpdate.mockResolvedValue(updatedMetadata);

      await controller.updateSkillsSummary(req, res);

      expect(DashboardMetadata.findOneAndUpdate).toHaveBeenCalledWith(
        { userId },
        {
          $set: {
            teamRole: 'Manager',
            teamNotes: 'Updated team notes',
            callAvailabilityNotes: 'Available on weekdays',
            callTime: req.body.callTime,
          },
        },
        expect.objectContaining({
          new: true,
          upsert: true,
          runValidators: true,
        }),
      );

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(updatedMetadata);
    });

    it('should reject requests without editable fields', async () => {
      req.body = {
        requestor: { requestorId },
      };

      await controller.updateSkillsSummary(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'No valid fields provided',
      });
    });

    it('should return 500 when the update fails', async () => {
      DashboardMetadata.findOneAndUpdate.mockRejectedValue(new Error('Database error'));

      req.body.teamNotes = 'Updated notes';

      await controller.updateSkillsSummary(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Failed to update HGN skills summary',
      });
    });
  });
});
