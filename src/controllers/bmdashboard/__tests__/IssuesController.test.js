const mongoose = require('mongoose');

jest.mock('../../../models/bmdashboard/Issues', () => {
  const MockIssue = jest.fn();
  MockIssue.find = jest.fn();
  MockIssue.findByIdAndUpdate = jest.fn();
  MockIssue.findByIdAndDelete = jest.fn();
  return MockIssue;
});

jest.mock('../../../models/bmdashboard/buildingIssue', () => ({
  aggregate: jest.fn(),
  distinct: jest.fn(),
}));

jest.mock('../../../models/bmdashboard/buildingProject', () => ({
  find: jest.fn(),
}));

const Issue = require('../../../models/bmdashboard/Issues');
const BuildingIssue = require('../../../models/bmdashboard/buildingIssue');
const BuildingProject = require('../../../models/bmdashboard/buildingProject');
const controller = require('../IssuesController');

const PROJECT_ID = '507f1f77bcf86cd799439011';
const SECOND_PROJECT_ID = '507f1f77bcf86cd799439012';
const THIRD_PROJECT_ID = '507f1f77bcf86cd799439013';
const ISSUE_ID = '507f1f77bcf86cd799439014';

const EQUIPMENT = 'Equipment Issues';
const LABOR = 'Labor Issues';
const MATERIALS = 'Materials Issues';

const EQUIPMENT_TYPES = ['Electrical', 'Mechanical', 'Maintenance'];

const MATERIAL_TYPES = [
  'Safety',
  'Technical',
  'Technical1',
  'Technical2',
  'Weather',
  'METs quality / functionality',
];

describe('IssuesController', () => {
  let req;
  let res;
  let mockSave;
  let mockAggregateOption;
  let mockProjectSelect;
  let mockProjectLean;

  beforeEach(() => {
    jest.resetAllMocks();

    req = {
      params: {},
      body: {},
      query: {},
    };

    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    mockSave = jest.fn().mockResolvedValue(undefined);

    Issue.mockImplementation((data) => ({
      ...data,
      save: mockSave,
    }));

    mockAggregateOption = jest.fn().mockResolvedValue([]);

    BuildingIssue.aggregate.mockReturnValue({
      option: mockAggregateOption,
    });

    mockProjectLean = jest.fn().mockResolvedValue([]);

    mockProjectSelect = jest.fn().mockReturnValue({
      lean: mockProjectLean,
    });

    BuildingProject.find.mockReturnValue({
      select: mockProjectSelect,
    });

    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // ==================== getIssuesByProject ====================

  describe('getIssuesByProject', () => {
    it('should retrieve issues for the specified project', async () => {
      const issues = [
        {
          _id: ISSUE_ID,
          projectId: PROJECT_ID,
          projectName: 'Project A',
          equipmentIssues: 3,
          laborIssues: 2,
          materialIssues: 1,
        },
      ];

      req.params.projectId = PROJECT_ID;
      Issue.find.mockResolvedValue(issues);

      await controller.getIssuesByProject(req, res);

      expect(Issue.find).toHaveBeenCalledTimes(1);
      expect(Issue.find).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
      });
      expect(res.json).toHaveBeenCalledWith(issues);
      expect(res.status).not.toHaveBeenCalled();
    });

    it('should return an empty array when no issues exist', async () => {
      req.params.projectId = PROJECT_ID;
      Issue.find.mockResolvedValue([]);

      await controller.getIssuesByProject(req, res);

      expect(Issue.find).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
      });
      expect(res.json).toHaveBeenCalledWith([]);
    });

    it('should return 500 when the database query fails', async () => {
      req.params.projectId = PROJECT_ID;
      Issue.find.mockRejectedValue(new Error('Database error'));

      await controller.getIssuesByProject(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Database error',
      });
    });
  });

  // ==================== getIssuesByType ====================

  describe('getIssuesByType', () => {
    it('should query issues by project and issue type', async () => {
      const issues = [
        {
          _id: ISSUE_ID,
          projectId: PROJECT_ID,
          issueType: 'Electrical',
        },
      ];

      req.params = {
        projectId: PROJECT_ID,
        issueType: 'Electrical',
      };

      Issue.find.mockResolvedValue(issues);

      await controller.getIssuesByType(req, res);

      expect(Issue.find).toHaveBeenCalledTimes(1);
      expect(Issue.find).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        issueType: 'Electrical',
      });
      expect(res.json).toHaveBeenCalledWith(issues);
    });

    it('should return an empty array when no matching issues exist', async () => {
      req.params = {
        projectId: PROJECT_ID,
        issueType: 'Labor',
      };

      Issue.find.mockResolvedValue([]);

      await controller.getIssuesByType(req, res);

      expect(Issue.find).toHaveBeenCalledWith(req.params);
      expect(res.json).toHaveBeenCalledWith([]);
    });

    it('should return 500 when retrieving issues fails', async () => {
      req.params = {
        projectId: PROJECT_ID,
        issueType: 'Labor',
      };

      Issue.find.mockRejectedValue(new Error('Query failed'));

      await controller.getIssuesByType(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Query failed',
      });
    });
  });

  // ==================== createIssue ====================

  describe('createIssue', () => {
    it('should create an issue with the supplied counts', async () => {
      req.body = {
        projectName: 'Project A',
        equipmentIssues: 5,
        laborIssues: 3,
        materialIssues: 2,
      };

      await controller.createIssue(req, res);

      expect(Issue).toHaveBeenCalledTimes(1);
      expect(Issue).toHaveBeenCalledWith(req.body);
      expect(mockSave).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith({
        ...req.body,
        save: mockSave,
      });
    });

    it('should default omitted issue counts to zero', async () => {
      req.body = {
        projectName: 'Project A',
      };

      await controller.createIssue(req, res);

      const expectedIssue = {
        projectName: 'Project A',
        equipmentIssues: 0,
        laborIssues: 0,
        materialIssues: 0,
      };

      expect(Issue).toHaveBeenCalledWith(expectedIssue);
      expect(mockSave).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith({
        ...expectedIssue,
        save: mockSave,
      });
    });

    it('should preserve supplied counts when other counts are omitted', async () => {
      req.body = {
        projectName: 'Project A',
        equipmentIssues: 4,
        laborIssues: 0,
      };

      await controller.createIssue(req, res);

      expect(Issue).toHaveBeenCalledWith({
        projectName: 'Project A',
        equipmentIssues: 4,
        laborIssues: 0,
        materialIssues: 0,
      });
      expect(res.status).toHaveBeenCalledWith(201);
    });

    it('should return 400 when saving the issue fails', async () => {
      req.body = {
        projectName: 'Project A',
      };

      mockSave.mockRejectedValue(new Error('Validation failed'));

      await controller.createIssue(req, res);

      expect(mockSave).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Validation failed',
      });
      expect(res.status).not.toHaveBeenCalledWith(201);
    });
  });

  // ==================== updateIssue ====================

  describe('updateIssue', () => {
    it('should update an issue and return the updated record', async () => {
      req.params.id = ISSUE_ID;
      req.body = {
        equipmentIssues: 8,
        laborIssues: 4,
      };

      const updatedIssue = {
        _id: ISSUE_ID,
        projectName: 'Project A',
        ...req.body,
      };

      Issue.findByIdAndUpdate.mockResolvedValue(updatedIssue);

      await controller.updateIssue(req, res);

      expect(Issue.findByIdAndUpdate).toHaveBeenCalledTimes(1);
      expect(Issue.findByIdAndUpdate).toHaveBeenCalledWith(ISSUE_ID, req.body, { new: true });
      expect(res.json).toHaveBeenCalledWith(updatedIssue);
    });

    it('should return 404 when the issue does not exist', async () => {
      req.params.id = ISSUE_ID;
      req.body = { equipmentIssues: 8 };

      Issue.findByIdAndUpdate.mockResolvedValue(null);

      await controller.updateIssue(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Issue not found',
      });
      expect(res.json).toHaveBeenCalledTimes(1);
    });

    it('should return 400 when updating the issue fails', async () => {
      req.params.id = ISSUE_ID;
      req.body = { equipmentIssues: 8 };

      Issue.findByIdAndUpdate.mockRejectedValue(new Error('Update failed'));

      await controller.updateIssue(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Update failed',
      });
    });
  });

  // ==================== deleteIssue ====================

  describe('deleteIssue', () => {
    it('should delete an issue successfully', async () => {
      req.params.id = ISSUE_ID;

      Issue.findByIdAndDelete.mockResolvedValue({
        _id: ISSUE_ID,
      });

      await controller.deleteIssue(req, res);

      expect(Issue.findByIdAndDelete).toHaveBeenCalledTimes(1);
      expect(Issue.findByIdAndDelete).toHaveBeenCalledWith(ISSUE_ID);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Issue deleted successfully',
      });
    });

    it('should return 404 when the issue does not exist', async () => {
      req.params.id = ISSUE_ID;
      Issue.findByIdAndDelete.mockResolvedValue(null);

      await controller.deleteIssue(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Issue not found',
      });
      expect(res.json).toHaveBeenCalledTimes(1);
    });

    it('should return 500 when deleting the issue fails', async () => {
      req.params.id = ISSUE_ID;

      Issue.findByIdAndDelete.mockRejectedValue(new Error('Deletion failed'));

      await controller.deleteIssue(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Deletion failed',
      });
    });
  });

  // ==================== getIssueStatistics ====================

  describe('getIssueStatistics', () => {
    const getPipeline = () => BuildingIssue.aggregate.mock.calls[0][0];

    const getMatchQuery = () => getPipeline()[0].$match;

    describe('query parameter validation', () => {
      it('should reject invalid project IDs', async () => {
        req.query.projects = 'invalid-id';

        await controller.getIssueStatistics(req, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({
          error: 'Invalid project IDs: invalid-id',
        });
        expect(BuildingIssue.aggregate).not.toHaveBeenCalled();
        expect(BuildingProject.find).not.toHaveBeenCalled();
      });

      it('should reject mixed valid and invalid project IDs', async () => {
        req.query.projects = `${PROJECT_ID}, invalid-id`;

        await controller.getIssueStatistics(req, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({
          error: 'Invalid project IDs: invalid-id',
        });
        expect(BuildingIssue.aggregate).not.toHaveBeenCalled();
      });

      it.each([
        'not-a-date',
        '2024/01/01',
        '2024-1-01',
        '2024-00-01',
        '2024-13-01',
        '2024-01-00',
        '2024-01-32',
        '2024-04-31',
        '2023-02-29',
      ])('should reject invalid startDate %s', async (date) => {
        req.query.startDate = date;

        await controller.getIssueStatistics(req, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({
          error: `Invalid startDate format: ${date}. Expected YYYY-MM-DD format.`,
        });
        expect(BuildingIssue.aggregate).not.toHaveBeenCalled();
      });

      it.each(['invalid-date', '2024-02-30', '2024-13-01'])(
        'should reject invalid endDate %s',
        async (date) => {
          req.query.endDate = date;

          await controller.getIssueStatistics(req, res);

          expect(res.status).toHaveBeenCalledWith(400);
          expect(res.json).toHaveBeenCalledWith({
            error: `Invalid endDate format: ${date}. Expected YYYY-MM-DD format.`,
          });
          expect(BuildingIssue.aggregate).not.toHaveBeenCalled();
        },
      );

      it('should report multiple validation errors together', async () => {
        req.query = {
          projects: 'invalid-id',
          startDate: 'invalid-start',
          endDate: 'invalid-end',
        };

        await controller.getIssueStatistics(req, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({
          error: [
            'Invalid project IDs: invalid-id',
            'Invalid startDate format: invalid-start. Expected YYYY-MM-DD format.',
            'Invalid endDate format: invalid-end. Expected YYYY-MM-DD format.',
          ].join(' '),
        });
        expect(BuildingIssue.aggregate).not.toHaveBeenCalled();
      });
    });

    describe('project and date filtering', () => {
      it('should use an empty match query when no filters are provided', async () => {
        await controller.getIssueStatistics(req, res);

        expect(getMatchQuery()).toEqual({});
        expect(mockAggregateOption).toHaveBeenCalledWith({
          allowDiskUse: true,
        });
        expect(BuildingProject.find).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.json).toHaveBeenCalledWith([]);
      });

      it('should convert project IDs into MongoDB ObjectIds', async () => {
        req.query.projects = `${PROJECT_ID}, ${SECOND_PROJECT_ID}, `;

        await controller.getIssueStatistics(req, res);

        expect(getMatchQuery()).toEqual({
          projectId: {
            $in: [
              new mongoose.Types.ObjectId(PROJECT_ID),
              new mongoose.Types.ObjectId(SECOND_PROJECT_ID),
            ],
          },
        });

        expect(res.status).toHaveBeenCalledWith(200);
      });

      it('should ignore empty project CSV entries', async () => {
        req.query.projects = ' , , ';

        await controller.getIssueStatistics(req, res);

        expect(getMatchQuery()).toEqual({});
        expect(BuildingProject.find).not.toHaveBeenCalled();
        expect(res.json).toHaveBeenCalledWith([]);
      });

      it('should apply startDate at the beginning of the UTC day', async () => {
        req.query.startDate = '2024-06-15';

        await controller.getIssueStatistics(req, res);

        expect(getMatchQuery()).toEqual({
          issueDate: {
            $gte: new Date('2024-06-15T00:00:00.000Z'),
          },
        });
        expect(res.status).toHaveBeenCalledWith(200);
      });

      it('should apply endDate inclusively through the end of the UTC day', async () => {
        req.query.endDate = '2024-06-15';

        await controller.getIssueStatistics(req, res);

        expect(getMatchQuery()).toEqual({
          issueDate: {
            $lte: new Date('2024-06-15T23:59:59.999Z'),
          },
        });
        expect(res.status).toHaveBeenCalledWith(200);
      });

      it('should combine startDate and endDate filters', async () => {
        req.query = {
          startDate: '2024-01-01',
          endDate: '2024-12-31',
        };

        await controller.getIssueStatistics(req, res);

        expect(getMatchQuery()).toEqual({
          issueDate: {
            $gte: new Date('2024-01-01T00:00:00.000Z'),
            $lte: new Date('2024-12-31T23:59:59.999Z'),
          },
        });
      });

      it('should accept a valid leap-year date', async () => {
        req.query = {
          startDate: '2024-02-29',
          endDate: '2024-02-29',
        };

        await controller.getIssueStatistics(req, res);

        expect(getMatchQuery()).toEqual({
          issueDate: {
            $gte: new Date('2024-02-29T00:00:00.000Z'),
            $lte: new Date('2024-02-29T23:59:59.999Z'),
          },
        });
        expect(res.status).toHaveBeenCalledWith(200);
      });

      it('should treat empty date parameters as omitted filters', async () => {
        req.query = {
          startDate: '',
          endDate: '',
        };

        await controller.getIssueStatistics(req, res);

        expect(getMatchQuery()).toEqual({});
        expect(res.status).toHaveBeenCalledWith(200);
      });
    });

    describe('issue category filtering', () => {
      it.each([
        [EQUIPMENT, EQUIPMENT_TYPES],
        [LABOR, ['Labor']],
        [MATERIALS, MATERIAL_TYPES],
      ])(
        'should map %s to the corresponding database issue types',
        async (category, expectedTypes) => {
          req.query.issueTypes = category;

          await controller.getIssueStatistics(req, res);

          expect(getMatchQuery()).toEqual({
            issueType: {
              $in: expectedTypes,
            },
          });
          expect(res.status).toHaveBeenCalledWith(200);
        },
      );

      it('should ignore invalid categories when valid categories exist', async () => {
        req.query.issueTypes = ` ${EQUIPMENT}, Invalid, ${LABOR}, `;

        await controller.getIssueStatistics(req, res);

        expect(getMatchQuery()).toEqual({
          issueType: {
            $in: [...EQUIPMENT_TYPES, 'Labor'],
          },
        });
        expect(res.status).toHaveBeenCalledWith(200);
      });

      it('should return an empty array when all categories are invalid', async () => {
        req.query.issueTypes = 'Invalid,Unknown';

        await controller.getIssueStatistics(req, res);

        expect(getMatchQuery()).toEqual({
          issueType: {
            $in: [],
          },
        });
        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.json).toHaveBeenCalledWith([]);
        expect(BuildingProject.find).not.toHaveBeenCalled();
      });

      it('should combine project, date and category filters', async () => {
        req.query = {
          projects: PROJECT_ID,
          startDate: '2024-01-01',
          endDate: '2024-12-31',
          issueTypes: `${EQUIPMENT},${LABOR}`,
        };

        await controller.getIssueStatistics(req, res);

        expect(getMatchQuery()).toEqual({
          projectId: {
            $in: [new mongoose.Types.ObjectId(PROJECT_ID)],
          },
          issueDate: {
            $gte: new Date('2024-01-01T00:00:00.000Z'),
            $lte: new Date('2024-12-31T23:59:59.999Z'),
          },
          issueType: {
            $in: [...EQUIPMENT_TYPES, 'Labor'],
          },
        });

        expect(res.status).toHaveBeenCalledWith(200);
      });
    });

    describe('aggregation pipeline', () => {
      it('should build the expected issue statistics aggregation pipeline', async () => {
        await controller.getIssueStatistics(req, res);

        expect(BuildingIssue.aggregate).toHaveBeenCalledTimes(1);

        expect(getPipeline()).toEqual([
          {
            $match: {},
          },
          {
            $addFields: {
              mappedIssueType: {
                $cond: [
                  {
                    $in: ['$issueType', EQUIPMENT_TYPES],
                  },
                  EQUIPMENT,
                  {
                    $cond: [
                      {
                        $in: ['$issueType', ['Labor']],
                      },
                      LABOR,
                      MATERIALS,
                    ],
                  },
                ],
              },
            },
          },
          {
            $group: {
              _id: {
                projectId: '$projectId',
                issueType: '$mappedIssueType',
              },
              count: {
                $sum: 1,
              },
            },
          },
          {
            $lookup: {
              from: 'buildingProjects',
              localField: '_id.projectId',
              foreignField: '_id',
              as: 'project',
            },
          },
          {
            $unwind: {
              path: '$project',
              preserveNullAndEmptyArrays: true,
            },
          },
          {
            $project: {
              _id: 0,
              projectId: {
                $toString: '$_id.projectId',
              },
              projectName: {
                $ifNull: [
                  '$project.name',
                  {
                    $concat: [
                      'Unknown Project (',
                      {
                        $toString: '$_id.projectId',
                      },
                      ')',
                    ],
                  },
                ],
              },
              issueType: '$_id.issueType',
              count: 1,
            },
          },
          {
            $sort: {
              projectName: 1,
            },
          },
        ]);

        expect(mockAggregateOption).toHaveBeenCalledWith({
          allowDiskUse: true,
        });
      });
    });

    describe('response transformation', () => {
      it('should group issue counts by project and initialize missing categories to zero', async () => {
        mockAggregateOption.mockResolvedValue([
          {
            projectId: PROJECT_ID,
            projectName: 'Project A',
            issueType: EQUIPMENT,
            count: 5,
          },
          {
            projectId: PROJECT_ID,
            projectName: 'Project A',
            issueType: LABOR,
            count: 3,
          },
          {
            projectId: SECOND_PROJECT_ID,
            projectName: 'Project B',
            issueType: MATERIALS,
            count: 7,
          },
        ]);

        await controller.getIssueStatistics(req, res);

        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.json).toHaveBeenCalledWith([
          {
            projectId: PROJECT_ID,
            projectName: 'Project A',
            [EQUIPMENT]: 5,
            [LABOR]: 3,
            [MATERIALS]: 0,
          },
          {
            projectId: SECOND_PROJECT_ID,
            projectName: 'Project B',
            [EQUIPMENT]: 0,
            [LABOR]: 0,
            [MATERIALS]: 7,
          },
        ]);
      });

      it('should sort projects alphabetically by project name', async () => {
        mockAggregateOption.mockResolvedValue([
          {
            projectId: PROJECT_ID,
            projectName: 'Zeta Project',
            issueType: EQUIPMENT,
            count: 2,
          },
          {
            projectId: SECOND_PROJECT_ID,
            projectName: 'Alpha Project',
            issueType: LABOR,
            count: 4,
          },
        ]);

        await controller.getIssueStatistics(req, res);

        expect(res.json).toHaveBeenCalledWith([
          {
            projectId: SECOND_PROJECT_ID,
            projectName: 'Alpha Project',
            [EQUIPMENT]: 0,
            [LABOR]: 4,
            [MATERIALS]: 0,
          },
          {
            projectId: PROJECT_ID,
            projectName: 'Zeta Project',
            [EQUIPMENT]: 2,
            [LABOR]: 0,
            [MATERIALS]: 0,
          },
        ]);
      });

      it('should include only the requested categories in the response', async () => {
        req.query.issueTypes = `${LABOR},${EQUIPMENT}`;

        mockAggregateOption.mockResolvedValue([
          {
            projectId: PROJECT_ID,
            projectName: 'Project A',
            issueType: EQUIPMENT,
            count: 5,
          },
          {
            projectId: PROJECT_ID,
            projectName: 'Project A',
            issueType: MATERIALS,
            count: 9,
          },
        ]);

        await controller.getIssueStatistics(req, res);

        expect(res.json).toHaveBeenCalledWith([
          {
            projectId: PROJECT_ID,
            projectName: 'Project A',
            [EQUIPMENT]: 5,
            [LABOR]: 0,
          },
        ]);
      });

      it('should skip aggregated categories outside the required categories', async () => {
        mockAggregateOption.mockResolvedValue([
          {
            projectId: PROJECT_ID,
            projectName: 'Project A',
            issueType: 'Unsupported Category',
            count: 10,
          },
        ]);

        await controller.getIssueStatistics(req, res);

        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.json).toHaveBeenCalledWith([]);
      });

      it('should preserve the fallback project name returned by aggregation', async () => {
        const projectName = `Unknown Project (${PROJECT_ID})`;

        mockAggregateOption.mockResolvedValue([
          {
            projectId: PROJECT_ID,
            projectName,
            issueType: LABOR,
            count: 2,
          },
        ]);

        await controller.getIssueStatistics(req, res);

        expect(res.json).toHaveBeenCalledWith([
          {
            projectId: PROJECT_ID,
            projectName,
            [EQUIPMENT]: 0,
            [LABOR]: 2,
            [MATERIALS]: 0,
          },
        ]);
      });

      it('should return an empty array when aggregation has no results', async () => {
        mockAggregateOption.mockResolvedValue([]);

        await controller.getIssueStatistics(req, res);

        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.json).toHaveBeenCalledWith([]);
      });
    });

    describe('projects without matching issues', () => {
      it('should include filtered projects with zero issue counts', async () => {
        req.query.projects = `${PROJECT_ID},${SECOND_PROJECT_ID}`;

        mockAggregateOption.mockResolvedValue([
          {
            projectId: PROJECT_ID,
            projectName: 'Project A',
            issueType: EQUIPMENT,
            count: 6,
          },
        ]);

        mockProjectLean.mockResolvedValue([
          {
            _id: new mongoose.Types.ObjectId(SECOND_PROJECT_ID),
            name: 'Project B',
          },
        ]);

        await controller.getIssueStatistics(req, res);

        expect(BuildingProject.find).toHaveBeenCalledWith({
          _id: {
            $in: [new mongoose.Types.ObjectId(SECOND_PROJECT_ID)],
          },
        });

        expect(mockProjectSelect).toHaveBeenCalledWith('_id name');
        expect(mockProjectLean).toHaveBeenCalledTimes(1);

        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.json).toHaveBeenCalledWith([
          {
            projectId: PROJECT_ID,
            projectName: 'Project A',
            [EQUIPMENT]: 6,
            [LABOR]: 0,
            [MATERIALS]: 0,
          },
          {
            projectId: SECOND_PROJECT_ID,
            projectName: 'Project B',
            [EQUIPMENT]: 0,
            [LABOR]: 0,
            [MATERIALS]: 0,
          },
        ]);
      });

      it('should initialize only requested categories for projects without issues', async () => {
        req.query = {
          projects: PROJECT_ID,
          issueTypes: LABOR,
        };

        mockProjectLean.mockResolvedValue([
          {
            _id: new mongoose.Types.ObjectId(PROJECT_ID),
            name: 'Project A',
          },
        ]);

        await controller.getIssueStatistics(req, res);

        expect(res.json).toHaveBeenCalledWith([
          {
            projectId: PROJECT_ID,
            projectName: 'Project A',
            [LABOR]: 0,
          },
        ]);
      });

      it('should use Unknown when a retrieved project has no name', async () => {
        req.query.projects = PROJECT_ID;

        mockProjectLean.mockResolvedValue([
          {
            _id: new mongoose.Types.ObjectId(PROJECT_ID),
          },
        ]);

        await controller.getIssueStatistics(req, res);

        expect(res.json).toHaveBeenCalledWith([
          {
            projectId: PROJECT_ID,
            projectName: 'Unknown',
            [EQUIPMENT]: 0,
            [LABOR]: 0,
            [MATERIALS]: 0,
          },
        ]);
      });

      it('should not query missing projects when all filtered projects have issues', async () => {
        req.query.projects = PROJECT_ID;

        mockAggregateOption.mockResolvedValue([
          {
            projectId: PROJECT_ID,
            projectName: 'Project A',
            issueType: LABOR,
            count: 3,
          },
        ]);

        await controller.getIssueStatistics(req, res);

        expect(BuildingProject.find).not.toHaveBeenCalled();

        expect(res.json).toHaveBeenCalledWith([
          {
            projectId: PROJECT_ID,
            projectName: 'Project A',
            [EQUIPMENT]: 0,
            [LABOR]: 3,
            [MATERIALS]: 0,
          },
        ]);
      });

      it('should return an empty array when filtered projects do not exist', async () => {
        req.query.projects = THIRD_PROJECT_ID;

        mockProjectLean.mockResolvedValue([]);

        await controller.getIssueStatistics(req, res);

        expect(BuildingProject.find).toHaveBeenCalledWith({
          _id: {
            $in: [new mongoose.Types.ObjectId(THIRD_PROJECT_ID)],
          },
        });
        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.json).toHaveBeenCalledWith([]);
      });
    });

    describe('error handling', () => {
      it('should return 500 when aggregation fails', async () => {
        mockAggregateOption.mockRejectedValue(new Error('Aggregation failed'));

        await controller.getIssueStatistics(req, res);

        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.json).toHaveBeenCalledWith({
          error: 'Internal server error',
          message: 'Aggregation failed',
        });
        expect(BuildingProject.find).not.toHaveBeenCalled();
      });

      it('should return 500 when retrieving missing projects fails', async () => {
        req.query.projects = PROJECT_ID;

        mockProjectLean.mockRejectedValue(new Error('Project lookup failed'));

        await controller.getIssueStatistics(req, res);

        expect(BuildingProject.find).toHaveBeenCalledTimes(1);
        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.json).toHaveBeenCalledWith({
          error: 'Internal server error',
          message: 'Project lookup failed',
        });
      });
    });
  });

  // ==================== getIssueTypes ====================

  describe('getIssueTypes', () => {
    it('should retrieve issue types, remove falsy values and sort alphabetically', async () => {
      BuildingIssue.distinct.mockResolvedValue([
        'Weather',
        null,
        'Safety',
        '',
        'Labor',
        undefined,
        'Electrical',
      ]);

      await controller.getIssueTypes(req, res);

      expect(BuildingIssue.distinct).toHaveBeenCalledTimes(1);
      expect(BuildingIssue.distinct).toHaveBeenCalledWith('issueType');

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        issueTypes: ['Electrical', 'Labor', 'Safety', 'Weather'],
      });
    });

    it('should return an empty array when no issue types exist', async () => {
      BuildingIssue.distinct.mockResolvedValue([]);

      await controller.getIssueTypes(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        issueTypes: [],
      });
    });

    it('should return 500 when retrieving issue types fails', async () => {
      BuildingIssue.distinct.mockRejectedValue(new Error('Distinct query failed'));

      await controller.getIssueTypes(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Internal server error',
      });
    });
  });
});
