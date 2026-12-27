/* eslint-disable arrow-body-style */
// Mock the BuildingProject model
const mockAggregate = jest.fn();
const mockFindById = jest.fn();
const mockFindOneAndUpdate = jest.fn();
const mockFind = jest.fn();
const mockDistinct = jest.fn();

jest.mock('../../../models/bmdashboard/buildingProject', () => ({
  aggregate: mockAggregate,
  findById: mockFindById,
  findOneAndUpdate: mockFindOneAndUpdate,
  find: mockFind,
}));

jest.mock('../../../models/bmdashboard/buildingIssue', () => ({
  distinct: mockDistinct,
}));

// const mongoose = require('mongoose');
const BuildingProject = require('../../../models/bmdashboard/buildingProject');
const bmMProjectController = require('../bmProjectController');

describe('Building Manager Project Controller', () => {
  let req;
  let res;
  const controller = bmMProjectController(BuildingProject);

  beforeEach(() => {
    // Reset all mocks
    jest.clearAllMocks();

    // Setup request and response objects
    req = {
      params: {},
      headers: {
        authorization: 'mock-token',
      },
    };
    res = {
      status: jest.fn().mockReturnThis(),
      send: jest.fn(),
      json: jest.fn(),
    };
  });

  describe('fetchProjectHourlyRates', () => {
    it('should return hourly rates for an authorized project administrator', async () => {
      const projectId = '507f1f77bcf86cd799439011';
      const managerId = '507f191e810c19729de860ea';

      req.params.projectId = projectId;
      req.user = {
        userid: managerId,
        role: 'Administrator',
      };

      const mockProject = {
        buildingManager: managerId,
        members: [
          {
            user: {
              _id: '507f1f77bcf86cd799439012',
              firstName: 'John',
              lastName: 'Doe',
            },
            hourlyRate: 25,
          },
        ],
      };

      mockFindById.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        populate: jest.fn().mockResolvedValue(mockProject),
      });

      await controller.fetchProjectHourlyRates(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        members: [
          {
            userId: '507f1f77bcf86cd799439012',
            firstName: 'John',
            lastName: 'Doe',
            hourlyRate: 25,
          },
        ],
      });
    });
    it('should allow an administrator to access another manager’s project', async () => {
      req.params.projectId = '507f1f77bcf86cd799439011';

      req.user = {
        requestorId: '507f191e810c19729de860ea',
        role: 'Administrator',
      };

      const mockProject = {
        buildingManager: '507f191e810c19729de860eb',
        members: [],
      };

      mockFindById.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        populate: jest.fn().mockResolvedValue(mockProject),
      });

      await controller.fetchProjectHourlyRates(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ members: [] });
    });
    it('should reject an invalid project ID', async () => {
      req.params.projectId = 'invalid-id';
      req.user = {
        userid: '507f191e810c19729de860ea',
        role: 'Administrator',
      };

      await controller.fetchProjectHourlyRates(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Invalid project ID.',
      });
      expect(BuildingProject.findById).not.toHaveBeenCalled();
    });
    it('should return 404 when the project does not exist', async () => {
      req.params.projectId = '507f1f77bcf86cd799439011';

      req.user = {
        userid: '507f191e810c19729de860ea',
        role: 'Administrator',
      };

      mockFindById.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        populate: jest.fn().mockResolvedValue(null),
      });

      await controller.fetchProjectHourlyRates(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Project not found.',
      });
    });
  });

  describe('updateMemberHourlyRate', () => {
    it('should successfully update a member hourly rate', async () => {
      const projectId = '507f1f77bcf86cd799439011';
      const memberId = '507f1f77bcf86cd799439012';
      const managerId = '507f191e810c19729de860ea';

      req.params = { projectId, memberId };
      req.body = { hourlyRate: 25 };
      req.user = { userid: managerId, role: 'Administrator' };

      mockFindById.mockReturnValue({
        select: jest.fn().mockResolvedValue({
          buildingManager: managerId,
        }),
      });

      mockFindOneAndUpdate.mockResolvedValue({ _id: projectId });

      await controller.updateMemberHourlyRate(req, res);

      expect(mockFindOneAndUpdate).toHaveBeenCalledWith(
        { _id: projectId, 'members.user': memberId },
        { $set: { 'members.$.hourlyRate': 25 } },
        { new: true, runValidators: true },
      );

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Hourly rate updated successfully.',
      });
    });
    it('should reject a negative hourly rate', async () => {
      req.params = {
        projectId: '507f1f77bcf86cd799439011',
        memberId: '507f1f77bcf86cd799439012',
      };
      req.body = { hourlyRate: -10 };

      await controller.updateMemberHourlyRate(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Hourly rate must be a non-negative number.',
      });
      expect(mockFindById).not.toHaveBeenCalled();
    });
    it('should reject an invalid project ID', async () => {
      req.params = {
        projectId: 'invalid-id',
        memberId: '507f1f77bcf86cd799439012',
      };
      req.body = { hourlyRate: 25 };

      await controller.updateMemberHourlyRate(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Invalid project or member ID.',
      });
      expect(mockFindById).not.toHaveBeenCalled();
    });
    it('should return 404 when the project does not exist', async () => {
      req.params = {
        projectId: '507f1f77bcf86cd799439011',
        memberId: '507f1f77bcf86cd799439012',
      };
      req.body = { hourlyRate: 25 };

      mockFindById.mockReturnValue({
        select: jest.fn().mockResolvedValue(null),
      });

      await controller.updateMemberHourlyRate(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Project not found.',
      });
      expect(mockFindOneAndUpdate).not.toHaveBeenCalled();
    });
    it('should allow an administrator to update a member hourly rate on another manager’s project', async () => {
      const projectId = '507f1f77bcf86cd799439011';
      const memberId = '507f1f77bcf86cd799439012';

      req.params = { projectId, memberId };
      req.body = { hourlyRate: 25 };
      req.user = {
        requestorId: '507f191e810c19729de860ea',
        role: 'Administrator',
      };

      mockFindById.mockReturnValue({
        select: jest.fn().mockResolvedValue({
          buildingManager: '507f191e810c19729de860eb',
        }),
      });

      mockFindOneAndUpdate.mockResolvedValue({
        _id: projectId,
        members: [{ user: memberId, hourlyRate: 25 }],
      });

      await controller.updateMemberHourlyRate(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(mockFindOneAndUpdate).toHaveBeenCalled();
    });
    it('should return 404 when the member is not found', async () => {
      const projectId = '507f1f77bcf86cd799439011';
      const memberId = '507f1f77bcf86cd799439012';
      const managerId = '507f191e810c19729de860ea';

      req.params = { projectId, memberId };
      req.body = { hourlyRate: 25 };
      req.user = { userid: managerId, role: 'Administrator' };

      mockFindById.mockReturnValue({
        select: jest.fn().mockResolvedValue({
          buildingManager: managerId,
        }),
      });

      mockFindOneAndUpdate.mockResolvedValue(null);

      await controller.updateMemberHourlyRate(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Project or member not found.',
      });
    });
    it('should return 500 when the database update fails', async () => {
      const projectId = '507f1f77bcf86cd799439011';
      const memberId = '507f1f77bcf86cd799439012';
      const managerId = '507f191e810c19729de860ea';

      req.params = { projectId, memberId };
      req.body = { hourlyRate: 25 };
      req.user = { userid: managerId, role: 'Administrator' };

      mockFindById.mockReturnValue({
        select: jest.fn().mockResolvedValue({
          buildingManager: managerId,
        }),
      });

      mockFindOneAndUpdate.mockRejectedValue(new Error('Database error'));

      await controller.updateMemberHourlyRate(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Failed to update hourly rate.',
      });
    });
  });
  describe('updateTaskLaborBudget', () => {
    it('should successfully add a task labor budget', async () => {
      const projectId = '507f1f77bcf86cd799439011';
      const managerId = '507f191e810c19729de860ea';

      req.params = { projectId };
      req.body = { task: 'Electrical Work', budget: 500 };
      req.user = { userid: managerId, role: 'Administrator' };

      const project = {
        buildingManager: managerId,
        laborBudgets: [],
        save: jest.fn().mockResolvedValue(undefined),
      };

      mockFindById.mockResolvedValue(project);

      await controller.updateTaskLaborBudget(req, res);

      expect(project.laborBudgets).toEqual([{ task: 'Electrical Work', budget: 500 }]);
      expect(project.save).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Task labor budget updated successfully.',
        laborBudgets: [{ task: 'Electrical Work', budget: 500 }],
      });
    });
    it('should update an existing task labor budget', async () => {
      const projectId = '507f1f77bcf86cd799439011';
      const managerId = '507f191e810c19729de860ea';

      req.params = { projectId };
      req.body = { task: 'Electrical Work', budget: 800 };
      req.user = { userid: managerId, role: 'Administrator' };

      const project = {
        buildingManager: managerId,
        laborBudgets: [{ task: 'Electrical Work', budget: 500 }],
        save: jest.fn().mockResolvedValue(undefined),
      };

      mockFindById.mockResolvedValue(project);

      await controller.updateTaskLaborBudget(req, res);

      expect(project.laborBudgets).toEqual([{ task: 'Electrical Work', budget: 800 }]);
      expect(project.save).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Task labor budget updated successfully.',
        laborBudgets: [{ task: 'Electrical Work', budget: 800 }],
      });
    });
    it('should reject a negative task labor budget', async () => {
      req.params = {
        projectId: '507f1f77bcf86cd799439011',
      };
      req.body = {
        task: 'Electrical Work',
        budget: -100,
      };

      await controller.updateTaskLaborBudget(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Budget must be a non-negative number.',
      });
      expect(mockFindById).not.toHaveBeenCalled();
    });
    it('should reject an empty task name', async () => {
      req.params = {
        projectId: '507f1f77bcf86cd799439011',
      };
      req.body = {
        task: '',
        budget: 500,
      };

      await controller.updateTaskLaborBudget(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Task name is required.',
      });
      expect(mockFindById).not.toHaveBeenCalled();
    });
    it('should reject an invalid project ID', async () => {
      req.params = {
        projectId: 'invalid-id',
      };
      req.body = {
        task: 'Electrical Work',
        budget: 500,
      };

      await controller.updateTaskLaborBudget(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Invalid project ID.',
      });
      expect(mockFindById).not.toHaveBeenCalled();
    });
    it('should return 404 when the project does not exist', async () => {
      req.params = {
        projectId: '507f1f77bcf86cd799439011',
      };
      req.body = {
        task: 'Electrical Work',
        budget: 500,
      };

      mockFindById.mockResolvedValue(null);

      await controller.updateTaskLaborBudget(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Project not found.',
      });
    });
    it('should allow an administrator to update task labor budget on another manager’s project', async () => {
      const projectId = '507f1f77bcf86cd799439011';

      req.params = { projectId };
      req.body = { task: 'Electrical Work', budget: 500 };
      req.user = {
        requestorId: '507f191e810c19729de860ea',
        role: 'Administrator',
      };

      const project = {
        buildingManager: '507f191e810c19729de860eb',
        laborBudgets: [],
        save: jest.fn().mockResolvedValue(undefined),
      };

      mockFindById.mockResolvedValue(project);

      await controller.updateTaskLaborBudget(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(project.laborBudgets).toEqual([{ task: 'Electrical Work', budget: 500 }]);
      expect(project.save).toHaveBeenCalledTimes(1);
    });
    it('should return 500 when saving the labor budget fails', async () => {
      const projectId = '507f1f77bcf86cd799439011';
      const managerId = '507f191e810c19729de860ea';

      req.params = { projectId };
      req.body = { task: 'Electrical Work', budget: 500 };
      req.user = { userid: managerId, role: 'Administrator' };

      const project = {
        buildingManager: managerId,
        laborBudgets: [],
        save: jest.fn().mockRejectedValue(new Error('Database error')),
      };

      mockFindById.mockResolvedValue(project);

      await controller.updateTaskLaborBudget(req, res);

      expect(project.save).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Failed to update task labor budget.',
      });
    });
  });

  describe('additional labor cost validation tests', () => {
    const projectId = '507f1f77bcf86cd799439011';
    const memberId = '507f1f77bcf86cd799439012';
    const managerId = '507f191e810c19729de860ea';

    it.each([
      ['missing', undefined],
      ['null', null],
      ['string', '25'],
      ['NaN', NaN],
      ['Infinity', Infinity],
    ])('rejects a %s hourly rate', async (description, hourlyRate) => {
      req.params = { projectId, memberId };
      req.body = { hourlyRate };

      await controller.updateMemberHourlyRate(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Hourly rate must be a non-negative number.',
      });
      expect(mockFindById).not.toHaveBeenCalled();
    });

    it('rejects an invalid member ID', async () => {
      req.params = { projectId, memberId: 'invalid-id' };
      req.body = { hourlyRate: 25 };

      await controller.updateMemberHourlyRate(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(mockFindById).not.toHaveBeenCalled();
    });

    it('allows an Owner to update a member hourly rate', async () => {
      req.params = { projectId, memberId };
      req.body = { hourlyRate: 0 };
      req.user = { userid: managerId, role: 'Owner' };

      mockFindById.mockReturnValue({
        select: jest.fn().mockResolvedValue({
          buildingManager: '507f191e810c19729de860eb',
        }),
      });
      mockFindOneAndUpdate.mockResolvedValue({ _id: projectId });

      await controller.updateMemberHourlyRate(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(mockFindOneAndUpdate).toHaveBeenCalled();
    });

    it.each([
      ['missing', undefined],
      ['null', null],
      ['string', '500'],
      ['NaN', NaN],
      ['Infinity', Infinity],
    ])('rejects a %s task labor budget', async (description, budget) => {
      req.params = { projectId };
      req.body = { task: 'Electrical Work', budget };

      await controller.updateTaskLaborBudget(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Budget must be a non-negative number.',
      });
      expect(mockFindById).not.toHaveBeenCalled();
    });

    it('rejects a task name containing only spaces', async () => {
      req.params = { projectId };
      req.body = { task: '   ', budget: 500 };

      await controller.updateTaskLaborBudget(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(mockFindById).not.toHaveBeenCalled();
    });

    it('trims the task name before saving', async () => {
      req.params = { projectId };
      req.body = { task: '  Electrical Work  ', budget: 500 };
      req.user = { userid: managerId, role: 'Administrator' };

      const project = {
        buildingManager: managerId,
        laborBudgets: [],
        save: jest.fn().mockResolvedValue(undefined),
      };

      mockFindById.mockResolvedValue(project);

      await controller.updateTaskLaborBudget(req, res);

      expect(project.laborBudgets).toEqual([{ task: 'Electrical Work', budget: 500 }]);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('allows an Owner to update a task labor budget', async () => {
      req.params = { projectId };
      req.body = { task: 'Electrical Work', budget: 0 };
      req.user = { userid: managerId, role: 'Owner' };

      const project = {
        buildingManager: '507f191e810c19729de860eb',
        laborBudgets: [],
        save: jest.fn().mockResolvedValue(undefined),
      };

      mockFindById.mockResolvedValue(project);

      await controller.updateTaskLaborBudget(req, res);

      expect(project.save).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('handles database errors when fetching hourly rates', async () => {
      req.params = { projectId };
      req.user = { userid: managerId, role: 'Administrator' };

      mockFindById.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        populate: jest.fn().mockRejectedValue(new Error('Database error')),
      });

      await controller.fetchProjectHourlyRates(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
    });

    it('handles database errors when loading a project for a budget update', async () => {
      req.params = { projectId };
      req.body = { task: 'Electrical Work', budget: 500 };

      mockFindById.mockRejectedValue(new Error('Database error'));

      await controller.updateTaskLaborBudget(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Failed to update task labor budget.',
      });
    });
  });

  describe('fetchProjectsNames', () => {
    const projectId1 = '507f1f77bcf86cd799439011';
    const projectId2 = '507f1f77bcf86cd799439012';

    beforeEach(() => {
      req.query = {};
      mockFind.mockReset();
    });

    it('returns all active project names', async () => {
      BuildingProject.find.mockResolvedValue([
        { _id: projectId1, name: 'Project One' },
        { _id: projectId2, name: 'Project Two' },
      ]);

      await controller.fetchProjectsNames(req, res);

      expect(BuildingProject.find).toHaveBeenCalledWith({ isActive: true }, { _id: 1, name: 1 });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith([
        { projectId: projectId1, projectName: 'Project One' },
        { projectId: projectId2, projectName: 'Project Two' },
      ]);
    });

    it('returns only projects with issues when requested', async () => {
      req.query.withIssuesOnly = 'true';

      BuildingProject.find.mockResolvedValue([
        { _id: projectId1, name: 'Project One' },
        { _id: projectId2, name: 'Project Two' },
      ]);

      mockDistinct.mockResolvedValue([projectId2]);

      await controller.fetchProjectsNames(req, res);

      expect(mockDistinct).toHaveBeenCalledWith('projectId');
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith([
        { projectId: projectId2, projectName: 'Project Two' },
      ]);
    });

    it('returns an empty array when there are no active projects', async () => {
      BuildingProject.find.mockResolvedValue([]);

      await controller.fetchProjectsNames(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith([]);
    });

    it('returns 500 when the database query fails', async () => {
      BuildingProject.find.mockRejectedValue(new Error('Database error'));

      await controller.fetchProjectsNames(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Internal Server Error',
      });
    });
  });

  describe('fetchAllProjects', () => {
    const mockProjects = [
      {
        _id: 'project1',
        name: 'Test Project 1',
        isActive: true,
        template: 'Earthbag Village',
        location: 'Location 1',
        dateCreated: new Date(),
        buildingManager: {
          _id: 'manager1',
          firstName: 'John',
          lastName: 'Doe',
          email: 'john@example.com',
        },
        teams: ['team1', 'team2'],
        members: [
          { user: 'user1', hours: 10 },
          { user: 'user2', hours: 15 },
        ],
        materials: [
          {
            _id: 'material1',
            name: 'Material 1',
            stockWasted: 10,
            stockAvailable: 50,
            stockBought: 100,
            itemType: { name: 'Type 1' },
          },
          {
            _id: 'material2',
            name: 'Material 2',
            stockWasted: 5,
            stockAvailable: 20,
            stockBought: 50,
            itemType: { name: 'Type 2' },
          },
        ],
        hoursWorked: 25,
        totalMaterialsCost: 1500,
        totalEquipmentCost: 3000,
      },
    ];

    it('should return a list of all active projects with additional calculated fields', async () => {
      // Mock the then/catch chaining structure exactly as used in the controller
      const catchMock = jest.fn();
      const thenMock = jest.fn((callback) => {
        // This actually calls the callback with our test data
        // which matches what the controller expects
        callback(mockProjects);
        return { catch: catchMock };
      });

      // Set up the aggregate mock to return an object with then/catch chains
      mockAggregate.mockReturnValue({
        then: thenMock,
      });

      // Call the controller function
      await controller.fetchAllProjects(req, res);

      // Verify the project data is processed by the controller
      expect(mockProjects[0]).toHaveProperty('mostMaterialWaste');
      expect(mockProjects[0]).toHaveProperty('leastMaterialAvailable');
      expect(mockProjects[0]).toHaveProperty('mostMaterialBought');

      // Assertions
      expect(BuildingProject.aggregate).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalled();
    });

    it('should handle errors in the aggregation pipeline', async () => {
      // Setup mock error
      const mockError = new Error('Database error');

      // Mock the then/catch chaining structure with error
      const catchMock = jest.fn((errorCallback) => {
        errorCallback(mockError);
      });

      const thenMock = jest.fn(() => ({ catch: catchMock }));

      mockAggregate.mockReturnValue({
        then: thenMock,
      });

      // Call the controller function
      await controller.fetchAllProjects(req, res);

      // Assertions
      expect(BuildingProject.aggregate).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith(mockError);
    });

    it('should handle errors thrown during execution', async () => {
      // Setup a thrown error
      const mockError = new Error('Unexpected error');
      mockAggregate.mockImplementation(() => {
        throw mockError;
      });

      // Call the controller function
      await controller.fetchAllProjects(req, res);

      // Assertions
      expect(BuildingProject.aggregate).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith(mockError);
    });
  });

  describe('fetchSingleProject', () => {
    const mockProject = {
      _id: 'project1',
      name: 'Test Project 1',
      isActive: true,
      template: 'Earthbag Village',
      location: 'Location 1',
      dateCreated: new Date(),
      buildingManager: {
        _id: 'manager1',
        firstName: 'John',
        lastName: 'Doe',
        email: 'john@example.com',
      },
      teams: ['team1', 'team2'],
      members: [
        { user: 'user1', hours: 10 },
        { user: 'user2', hours: 15 },
      ],
    };

    beforeEach(() => {
      req.params.projectId = 'project1';
    });

    it('should return a project by its ID', async () => {
      // Mock the complete chain required by the controller
      // The controller uses: findById().populate().exec().then().catch()

      const catchMock = jest.fn();
      const thenMock = jest.fn((callback) => {
        callback(mockProject);
        return { catch: catchMock };
      });

      const execMock = jest.fn(() => ({
        then: thenMock,
      }));

      const populateMock = jest.fn(() => ({
        exec: execMock,
      }));

      mockFindById.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        populate: populateMock,
      });

      // Call the controller function
      await controller.fetchSingleProject(req, res);

      // Assertions
      expect(BuildingProject.findById).toHaveBeenCalledWith('project1');
      expect(populateMock).toHaveBeenCalled();
      expect(execMock).toHaveBeenCalled();
      expect(thenMock).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(mockProject);
    });

    it('should handle errors when fetching a project', async () => {
      // Setup mock error
      const mockError = new Error('Project not found');

      // Mock the complete chain with error
      const catchMock = jest.fn((errorCallback) => {
        errorCallback(mockError);
      });

      const thenMock = jest.fn(() => ({ catch: catchMock }));

      const execMock = jest.fn(() => ({ then: thenMock }));

      const populateMock = jest.fn(() => ({ exec: execMock }));

      mockFindById.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        populate: populateMock,
      });

      // Call the controller function
      await controller.fetchSingleProject(req, res);

      // Assertions
      expect(BuildingProject.findById).toHaveBeenCalledWith('project1');
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith(mockError);
    });

    it('should handle errors thrown during execution', async () => {
      // Setup a thrown error
      const mockError = new Error('Unexpected error');
      mockFindById.mockImplementation(() => {
        throw mockError;
      });

      // Call the controller function
      await controller.fetchSingleProject(req, res);

      // Assertions
      expect(BuildingProject.findById).toHaveBeenCalledWith('project1');
      expect(res.json).toHaveBeenCalledWith(mockError);
    });
  });

  describe('fetchProjectMembers', () => {
    const validProjectId = '507f1f77bcf86cd799439011';

    // Mock findById().populate().populate().lean().exec()
    const mockMembersQuery = (execImpl) => {
      const execMock = jest.fn(execImpl);
      const query = {};
      query.select = jest.fn(() => query);
      query.populate = jest.fn(() => query);
      query.lean = jest.fn(() => query);
      query.exec = execMock;
      mockFindById.mockReturnValue(query);
      return { query, execMock };
    };

    let consoleErrorSpy;

    beforeEach(() => {
      consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      consoleErrorSpy.mockRestore();
    });

    it('should return 400 for an invalid project ID without querying the database', async () => {
      req.params.projectId = '123';

      await controller.fetchProjectMembers(req, res);

      expect(BuildingProject.findById).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'Invalid project ID' });
    });

    it('should return 404 when the project does not exist', async () => {
      req.params.projectId = validProjectId;
      mockMembersQuery(() => Promise.resolve(null));

      await controller.fetchProjectMembers(req, res);

      expect(BuildingProject.findById).toHaveBeenCalledWith(validProjectId);
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Project not found' });
    });

    it('should return the project and drop members whose user no longer exists', async () => {
      req.params.projectId = validProjectId;
      const validMember = {
        user: { _id: 'user1', firstName: 'Jane', lastName: 'Doe', role: 'Volunteer', teams: [] },
        hours: 5,
      };
      mockMembersQuery(() =>
        Promise.resolve({
          _id: validProjectId,
          name: 'Test Project',
          members: [validMember, { user: null, hours: 2 }, null],
        }),
      );

      await controller.fetchProjectMembers(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(
        expect.objectContaining({ _id: validProjectId, members: [validMember] }),
      );
    });

    it('should return 500 when the query fails', async () => {
      req.params.projectId = validProjectId;
      mockMembersQuery(() => Promise.reject(new Error('DB down')));

      await controller.fetchProjectMembers(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'Internal Server Error' });
    });
  });
});
