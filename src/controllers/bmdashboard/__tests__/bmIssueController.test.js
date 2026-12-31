// Mock the BuildingProject model - define mock functions BEFORE jest.mock
const mockBuildingProjectFind = jest.fn();

jest.mock('../../../models/bmdashboard/buildingProject', () => ({
  find: mockBuildingProjectFind,
}));

// Require controller AFTER the mock is set up
const bmIssueController = require('../bmIssueController');

// Shared test fixtures
const TEST_ISSUE_ID = '507f1f77bcf86cd799439011';

const MINIMAL_POST_BODY = {
  issueDate: new Date('2024-06-15'),
  createdBy: TEST_ISSUE_ID,
  issueTitle: ['Test'],
  issueText: ['Description'],
  projectId: TEST_ISSUE_ID,
  cost: 0,
  tag: 'In-person',
  status: 'open',
};

const INVALID_SEVERITY_MESSAGE = 'Invalid severity. Allowed values: Low, Medium, High, Critical.';

// Mocking the BuildingIssue Model
const mockBuildingIssue = {
  find: jest.fn(),
  create: jest.fn(),
  aggregate: jest.fn(),
  findByIdAndUpdate: jest.fn(),
  findByIdAndDelete: jest.fn(),
};

// Mocking the injuryIssue Model (used by getMostExpensiveIssues)
const mockInjuryIssue = {
  find: jest.fn(),
};

// Helper: call bmGetOpenIssue and return the find query that was used (for filter tests)
async function getOpenIssueFindQuery(controller, req, res, findResult = []) {
  mockBuildingIssue.find.mockResolvedValue(findResult);
  await controller.bmGetOpenIssue(req, res);
  return mockBuildingIssue.find.mock.calls[0][0];
}

// Helper: builds the chained find mock used by getLongestOpenIssues
const mockFindChain = (result) => ({
  select: jest.fn().mockReturnThis(),
  populate: jest.fn().mockReturnThis(),
  lean: jest.fn().mockResolvedValue(result),
});

describe('Building Issue Controller', () => {
  let controller;
  let req;
  let res;

  beforeEach(() => {
    controller = bmIssueController(mockBuildingIssue, mockInjuryIssue);

    req = {
      body: {},
      query: {},
      params: {},
    };
    res = {
      status: jest.fn().mockReturnThis(),
      send: jest.fn(),
      json: jest.fn(),
    };

    jest.clearAllMocks();
    mockBuildingProjectFind.mockClear();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // ==================== bmGetOpenIssue Tests ====================
  describe('bmGetOpenIssue', () => {
    it('should fetch all open issues when no filters provided', async () => {
      const mockIssues = [
        { _id: '1', status: 'open', issueTitle: ['Issue 1'] },
        { _id: '2', status: 'open', issueTitle: ['Issue 2'] },
      ];
      mockBuildingIssue.find.mockResolvedValue(mockIssues);

      await controller.bmGetOpenIssue(req, res);

      expect(mockBuildingIssue.find).toHaveBeenCalledWith({ status: 'open' });
      expect(res.json).toHaveBeenCalledWith(mockIssues);
    });

    it('should return empty array when no issues found', async () => {
      mockBuildingIssue.find.mockResolvedValue(null);

      await controller.bmGetOpenIssue(req, res);

      expect(res.json).toHaveBeenCalledWith([]);
    });

    it('should filter by projectIds when provided', async () => {
      const validId2 = '507f1f77bcf86cd799439012';
      req.query.projectIds = `${TEST_ISSUE_ID},${validId2}`;
      const callArgs = await getOpenIssueFindQuery(controller, req, res);
      expect(callArgs.status).toBe('open');
      expect(callArgs.projectId.$in).toHaveLength(2);
    });

    it('should ignore invalid projectIds', async () => {
      req.query.projectIds = `invalid-id,${TEST_ISSUE_ID}`;
      const callArgs = await getOpenIssueFindQuery(controller, req, res);
      expect(callArgs.projectId.$in).toHaveLength(1);
    });

    it('should not add projectId filter when all projectIds are invalid', async () => {
      req.query.projectIds = 'invalid-id1,invalid-id2';
      const callArgs = await getOpenIssueFindQuery(controller, req, res);
      expect(callArgs.projectId).toBeUndefined();
    });

    it('should filter by startDate and endDate when both provided', async () => {
      req.query.startDate = '2024-01-01';
      req.query.endDate = '2024-12-31';
      const callArgs = await getOpenIssueFindQuery(controller, req, res);
      expect(callArgs.$and).toBeDefined();
      expect(callArgs.$and[0].createdDate.$lte).toBeInstanceOf(Date);
      expect(callArgs.$and[1].$or).toBeDefined();
      expect(callArgs.$and[1].$or).toContainEqual({ status: 'open' });
      expect(callArgs.$and[1].$or[1].closedDate.$gte).toBeInstanceOf(Date);
    });

    it('should filter by startDate only when endDate not provided', async () => {
      req.query.startDate = '2024-01-01';
      const callArgs = await getOpenIssueFindQuery(controller, req, res);
      expect(callArgs.$or).toBeDefined();
      expect(callArgs.$or).toContainEqual({ status: 'open' });
      expect(callArgs.$or[1].closedDate.$gte).toBeInstanceOf(Date);
    });

    it('should filter by endDate only when startDate not provided', async () => {
      req.query.endDate = '2024-12-31';
      const callArgs = await getOpenIssueFindQuery(controller, req, res);
      expect(callArgs.createdDate.$lte).toBeInstanceOf(Date);
    });

    it('should show issue created before range and still open', async () => {
      req.query.startDate = '2024-06-01';
      req.query.endDate = '2024-06-30';
      const mockIssues = [
        {
          _id: '1',
          createdDate: new Date('2024-01-01'),
          status: 'open',
          closedDate: null,
        },
      ];
      mockBuildingIssue.find.mockResolvedValue(mockIssues);

      await controller.bmGetOpenIssue(req, res);

      const callArgs = mockBuildingIssue.find.mock.calls[0][0];
      expect(callArgs.$and).toBeDefined();
      expect(res.json).toHaveBeenCalledWith(mockIssues);
    });

    it('should show issue created before range and closed during range', async () => {
      req.query.startDate = '2024-06-01';
      req.query.endDate = '2024-06-30';
      const mockIssues = [
        {
          _id: '2',
          createdDate: new Date('2024-01-01'),
          status: 'closed',
          closedDate: new Date('2024-06-15'),
        },
      ];
      mockBuildingIssue.find.mockResolvedValue(mockIssues);

      await controller.bmGetOpenIssue(req, res);

      const callArgs = mockBuildingIssue.find.mock.calls[0][0];
      expect(callArgs.$and[1].$or[1].closedDate.$gte).toBeInstanceOf(Date);
      expect(res.json).toHaveBeenCalledWith(mockIssues);
    });

    it('should NOT show issue closed before range', async () => {
      req.query.startDate = '2024-06-01';
      req.query.endDate = '2024-06-30';
      mockBuildingIssue.find.mockResolvedValue([]);

      await controller.bmGetOpenIssue(req, res);

      const callArgs = mockBuildingIssue.find.mock.calls[0][0];
      expect(callArgs.$and[1].$or[1].closedDate.$gte).toBeInstanceOf(Date);
    });

    it('should show issue created during range regardless of closed status', async () => {
      req.query.startDate = '2024-06-01';
      req.query.endDate = '2024-06-30';
      const mockIssues = [
        {
          _id: '3',
          createdDate: new Date('2024-06-15'),
          status: 'closed',
          closedDate: new Date('2024-07-01'),
        },
      ];
      mockBuildingIssue.find.mockResolvedValue(mockIssues);

      await controller.bmGetOpenIssue(req, res);

      const callArgs = mockBuildingIssue.find.mock.calls[0][0];
      expect(callArgs.$and[0].createdDate.$lte).toBeInstanceOf(Date);
      expect(res.json).toHaveBeenCalledWith(mockIssues);
    });

    it('should return 400 error when the entire date range is in the future', async () => {
      req.query.startDate = '2099-01-01';
      req.query.endDate = '2099-12-31';

      await controller.bmGetOpenIssue(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error:
          'The selected date range is entirely in the future. No issue data exists for future dates.',
      });
      expect(mockBuildingIssue.find).not.toHaveBeenCalled();
    });

    it('should cap endDate to today when startDate is past and endDate is in the future', async () => {
      req.query.startDate = '2024-01-01';
      req.query.endDate = '2099-12-31';
      mockBuildingIssue.find.mockResolvedValue([]);

      await controller.bmGetOpenIssue(req, res);

      expect(mockBuildingIssue.find).toHaveBeenCalled();
      const callArgs = mockBuildingIssue.find.mock.calls[0][0];
      expect(callArgs.$and).toBeDefined();

      const effectiveEnd = callArgs.$and[0].createdDate.$lte;
      expect(effectiveEnd).toBeInstanceOf(Date);
      // effectiveEnd must be capped to today, not the far-future endDate
      const today = new Date();
      expect(effectiveEnd.getFullYear()).toBe(today.getFullYear());
      expect(effectiveEnd.getMonth()).toBe(today.getMonth());
      expect(effectiveEnd.getDate()).toBe(today.getDate());
    });

    it('should return 400 when startDate has an invalid format', async () => {
      req.query.startDate = 'not-a-date';
      req.query.endDate = '2024-12-31';

      await controller.bmGetOpenIssue(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'Invalid date format.' });
      expect(mockBuildingIssue.find).not.toHaveBeenCalled();
    });

    it('should return 400 when endDate has an invalid format', async () => {
      req.query.startDate = '2024-01-01';
      req.query.endDate = 'not-a-date';

      await controller.bmGetOpenIssue(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'Invalid date format.' });
      expect(mockBuildingIssue.find).not.toHaveBeenCalled();
    });

    it('should return 400 when startDate is after endDate', async () => {
      req.query.startDate = '2024-06-01';
      req.query.endDate = '2024-01-01';

      await controller.bmGetOpenIssue(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'startDate must not be after endDate.' });
      expect(mockBuildingIssue.find).not.toHaveBeenCalled();
    });

    it('should filter by tag when provided', async () => {
      req.query.tag = 'In-person';
      const callArgs = await getOpenIssueFindQuery(controller, req, res);
      expect(callArgs.tag).toBe('In-person');
    });

    it('should return 400 when tag is not a valid enum value', async () => {
      req.query.tag = 'InvalidTag';
      await controller.bmGetOpenIssue(req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Invalid tag. Allowed values: In-person, Virtual.',
      });
      expect(mockBuildingIssue.find).not.toHaveBeenCalled();
    });

    it('should return 400 when tag is a non-string value', async () => {
      req.query.tag = { $gt: '' };

      await controller.bmGetOpenIssue(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(mockBuildingIssue.find).not.toHaveBeenCalled();
    });

    it('should combine all filters when provided', async () => {
      req.query.projectIds = TEST_ISSUE_ID;
      req.query.startDate = '2024-01-01';
      req.query.endDate = '2024-12-31';
      req.query.tag = 'Virtual';
      const callArgs = await getOpenIssueFindQuery(controller, req, res);
      expect(callArgs.projectId.$in).toHaveLength(1);
      expect(callArgs.$and).toBeDefined();
      expect(callArgs.$and[0].createdDate.$lte).toBeInstanceOf(Date);
      expect(callArgs.$and[1].$or).toBeDefined();
      expect(callArgs.tag).toBe('Virtual');
    });

    it('should return 500 error when database error occurs', async () => {
      mockBuildingIssue.find.mockRejectedValue(new Error('Database error'));
      await controller.bmGetOpenIssue(req, res);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'Internal server error' });
    });
  });

  // ==================== getUniqueProjectIds Tests ====================
  describe('getUniqueProjectIds', () => {
    it('should fetch unique project IDs with names successfully', async () => {
      const mockAggregateResults = [
        { _id: TEST_ISSUE_ID, projectName: 'Project A' },
        { _id: '507f1f77bcf86cd799439012', projectName: 'Project B' },
      ];
      mockBuildingIssue.aggregate.mockResolvedValue(mockAggregateResults);

      await controller.getUniqueProjectIds(req, res);

      expect(mockBuildingIssue.aggregate).toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith([
        { projectId: TEST_ISSUE_ID, projectName: 'Project A' },
        { projectId: '507f1f77bcf86cd799439012', projectName: 'Project B' },
      ]);
    });

    const unknownProjectResponse = [{ projectId: TEST_ISSUE_ID, projectName: 'Unknown Project' }];
    it('should return "Unknown Project" when project name is null', async () => {
      mockBuildingIssue.aggregate.mockResolvedValue([{ _id: TEST_ISSUE_ID, projectName: null }]);
      await controller.getUniqueProjectIds(req, res);
      expect(res.json).toHaveBeenCalledWith(unknownProjectResponse);
    });

    it('should return "Unknown Project" when projectName is undefined', async () => {
      mockBuildingIssue.aggregate.mockResolvedValue([{ _id: TEST_ISSUE_ID }]);
      await controller.getUniqueProjectIds(req, res);
      expect(res.json).toHaveBeenCalledWith(unknownProjectResponse);
    });

    it('should return empty array when no projects found', async () => {
      mockBuildingIssue.aggregate.mockResolvedValue([]);

      await controller.getUniqueProjectIds(req, res);

      expect(res.json).toHaveBeenCalledWith([]);
    });

    it('should return 500 error when database error occurs', async () => {
      mockBuildingIssue.aggregate.mockRejectedValue(new Error('Aggregation error'));
      await controller.getUniqueProjectIds(req, res);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'Internal server error' });
    });
  });

  // ==================== bmUpdateIssue Tests ====================
  describe('bmUpdateIssue', () => {
    it('should update an issue successfully', async () => {
      const mockUpdatedIssue = {
        _id: TEST_ISSUE_ID,
        issueTitle: ['Updated Title'],
        status: 'closed',
      };
      req.params.id = TEST_ISSUE_ID;
      req.body = { issueTitle: ['Updated Title'], status: 'closed' };

      mockBuildingIssue.findByIdAndUpdate.mockResolvedValue(mockUpdatedIssue);

      await controller.bmUpdateIssue(req, res);

      const callArgs = mockBuildingIssue.findByIdAndUpdate.mock.calls[0];
      expect(callArgs[0]).toBe(TEST_ISSUE_ID);
      expect(callArgs[1].$set.issueTitle).toEqual(['Updated Title']);
      expect(callArgs[1].$set.status).toBe('closed');
      expect(callArgs[1].$set.closedDate).toBeInstanceOf(Date);
      expect(callArgs[2]).toEqual({ new: true });
      expect(res.json).toHaveBeenCalledWith(mockUpdatedIssue);
    });

    it('should return 400 when update data is null', async () => {
      req.params.id = TEST_ISSUE_ID;
      req.body = null;

      await controller.bmUpdateIssue(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ message: 'Invalid update data.' });
    });

    it('should return 400 when update data is not an object', async () => {
      req.params.id = TEST_ISSUE_ID;
      req.body = 'not an object';

      await controller.bmUpdateIssue(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ message: 'Invalid update data.' });
    });

    it('should return 404 when issue not found', async () => {
      req.params.id = TEST_ISSUE_ID;
      req.body = { status: 'closed' };
      mockBuildingIssue.findByIdAndUpdate.mockResolvedValue(null);
      await controller.bmUpdateIssue(req, res);
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ message: 'Issue not found.' });
    });

    it('should return 500 when database error occurs', async () => {
      req.params.id = TEST_ISSUE_ID;
      req.body = { status: 'closed' };
      mockBuildingIssue.findByIdAndUpdate.mockRejectedValue(new Error('Database error'));
      await controller.bmUpdateIssue(req, res);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'Database error' });
    });

    it('should return 400 when severity is invalid', async () => {
      req.params.id = TEST_ISSUE_ID;
      req.body = { severity: 'Urgent' };
      await controller.bmUpdateIssue(req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ message: INVALID_SEVERITY_MESSAGE });
      expect(mockBuildingIssue.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('should update severity when it is valid', async () => {
      const mockUpdatedIssue = { _id: TEST_ISSUE_ID, severity: 'High' };
      req.params.id = TEST_ISSUE_ID;
      req.body = { severity: 'High' };
      mockBuildingIssue.findByIdAndUpdate.mockResolvedValue(mockUpdatedIssue);
      await controller.bmUpdateIssue(req, res);
      const callArgs = mockBuildingIssue.findByIdAndUpdate.mock.calls[0];
      expect(callArgs[1].$set.severity).toBe('High');
      expect(res.json).toHaveBeenCalledWith(mockUpdatedIssue);
    });

    it('should return 500 when findByIdAndUpdate throws synchronously', async () => {
      const error = new Error('Unexpected error');
      req.params.id = TEST_ISSUE_ID;
      req.body = { status: 'closed' };
      mockBuildingIssue.findByIdAndUpdate.mockImplementation(() => {
        throw error;
      });
      await controller.bmUpdateIssue(req, res);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'Unexpected error' });
    });

    it('should set closedDate when closing an issue', async () => {
      req.params.id = TEST_ISSUE_ID;
      req.body = { status: 'closed' };

      const mockUpdatedIssue = {
        _id: TEST_ISSUE_ID,
        status: 'closed',
        closedDate: new Date(),
      };

      mockBuildingIssue.findByIdAndUpdate.mockResolvedValue(mockUpdatedIssue);

      await controller.bmUpdateIssue(req, res);

      const callArgs = mockBuildingIssue.findByIdAndUpdate.mock.calls[0][1];
      expect(callArgs.$set.closedDate).toBeInstanceOf(Date);
      expect(callArgs.$set.status).toBe('closed');
    });

    it('should clear closedDate when reopening an issue', async () => {
      req.params.id = TEST_ISSUE_ID;
      req.body = { status: 'open' };

      const mockUpdatedIssue = {
        _id: TEST_ISSUE_ID,
        status: 'open',
        closedDate: null,
      };

      mockBuildingIssue.findByIdAndUpdate.mockResolvedValue(mockUpdatedIssue);

      await controller.bmUpdateIssue(req, res);

      const callArgs = mockBuildingIssue.findByIdAndUpdate.mock.calls[0][1];
      expect(callArgs.$set.closedDate).toBeNull();
      expect(callArgs.$set.status).toBe('open');
    });
  });

  // ==================== bmDeleteIssue Tests ====================
  describe('bmDeleteIssue', () => {
    it('should delete an issue successfully', async () => {
      const mockDeletedIssue = { _id: TEST_ISSUE_ID };
      req.params.id = TEST_ISSUE_ID;

      mockBuildingIssue.findByIdAndDelete.mockResolvedValue(mockDeletedIssue);

      await controller.bmDeleteIssue(req, res);

      expect(mockBuildingIssue.findByIdAndDelete).toHaveBeenCalledWith(TEST_ISSUE_ID);
      expect(res.json).toHaveBeenCalledWith({ message: 'Issue deleted successfully.' });
    });

    it('should return 404 when issue not found', async () => {
      req.params.id = TEST_ISSUE_ID;

      mockBuildingIssue.findByIdAndDelete.mockResolvedValue(null);

      await controller.bmDeleteIssue(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ message: 'Issue not found.' });
    });

    it('should return 500 when database error occurs', async () => {
      req.params.id = TEST_ISSUE_ID;
      mockBuildingIssue.findByIdAndDelete.mockRejectedValue(new Error('Database error'));
      await controller.bmDeleteIssue(req, res);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'Database error' });
    });
  });

  // ==================== bmGetIssue Tests ====================
  describe('bmGetIssue', () => {
    it('should fetch all issues successfully', async () => {
      const mockIssues = [{ _id: '1', name: 'Issue 1' }];
      mockBuildingIssue.find.mockReturnValue({
        populate: jest.fn().mockResolvedValue(mockIssues),
      });

      await controller.bmGetIssue(req, res);

      expect(mockBuildingIssue.find).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(mockIssues);
    });

    it('should handle errors when fetching issues', async () => {
      const error = new Error('Database error');
      mockBuildingIssue.find.mockReturnValue({
        populate: jest.fn().mockRejectedValue(error),
      });

      await controller.bmGetIssue(req, res);

      expect(mockBuildingIssue.find).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith(error);
    });

    it('should handle thrown errors in try-catch', async () => {
      const error = new Error('Unexpected error');
      mockBuildingIssue.find.mockImplementation(() => {
        throw error;
      });

      await controller.bmGetIssue(req, res);

      expect(res.json).toHaveBeenCalledWith(error);
    });
  });

  // ==================== bmPostIssue Tests ====================
  describe('bmPostIssue', () => {
    it('should create a new issue successfully', async () => {
      const mockNewIssue = {
        createdDate: new Date(),
        issueDate: new Date(),
        createdBy: '64e65c659c3e2408c823aabb',
        staffInvolved: ['64e65c659c3e2408c823aabc'],
        issueTitle: ['New Issue'],
        issueText: ['Issue details'],
        issueType: 'Safety',
        imageUrl: [],
        projectId: '6823e200a3475f85a80d5d9c',
        status: 'open',
      };
      req.body = mockNewIssue;

      mockBuildingIssue.create.mockResolvedValue(mockNewIssue);

      await controller.bmPostIssue(req, res);

      expect(mockBuildingIssue.create).toHaveBeenCalledWith(
        expect.objectContaining({ issueTitle: mockNewIssue.issueTitle, tag: mockNewIssue.tag }),
      );
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith(mockNewIssue);
    });

    it('should handle errors when creating a new issue', async () => {
      req.body = { ...MINIMAL_POST_BODY };
      mockBuildingIssue.create.mockRejectedValue(new Error('Creation error'));
      await controller.bmPostIssue(req, res);
      expect(mockBuildingIssue.create).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith(expect.any(Error));
    });

    it('should handle thrown errors in try-catch', async () => {
      const error = new Error('Unexpected error');
      req.body = { ...MINIMAL_POST_BODY };
      mockBuildingIssue.create.mockImplementation(() => {
        throw error;
      });
      await controller.bmPostIssue(req, res);
      expect(res.json).toHaveBeenCalledWith(error);
    });

    it.each([
      [
        'tag',
        { ...MINIMAL_POST_BODY, tag: 'BadTag' },
        { error: 'Invalid tag. Allowed values: In-person, Virtual.' },
      ],
      [
        'status',
        { ...MINIMAL_POST_BODY, status: 'pending' },
        { error: 'Invalid status. Allowed values: open, closed.' },
      ],
      [
        'severity',
        { ...MINIMAL_POST_BODY, severity: 'Urgent' },
        { error: INVALID_SEVERITY_MESSAGE },
      ],
      [
        'issueDate',
        { ...MINIMAL_POST_BODY, issueDate: 'not-a-date' },
        { error: 'Invalid issueDate.' },
      ],
      ['projectId', { ...MINIMAL_POST_BODY, projectId: 'bad-id' }, { error: 'Invalid projectId.' }],
      ['cost', { ...MINIMAL_POST_BODY, cost: 'free' }, { error: 'Invalid cost.' }],
    ])('should return 400 when %s is invalid', async (_, body, expectedError) => {
      req.body = body;
      await controller.bmPostIssue(req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(expectedError);
      expect(mockBuildingIssue.create).not.toHaveBeenCalled();
    });

    it('should save a valid severity on the new issue', async () => {
      req.body = { ...MINIMAL_POST_BODY, severity: 'Critical' };
      mockBuildingIssue.create.mockResolvedValue({ ...req.body });
      await controller.bmPostIssue(req, res);
      expect(mockBuildingIssue.create).toHaveBeenCalledWith(
        expect.objectContaining({ severity: 'Critical' }),
      );
      expect(res.status).toHaveBeenCalledWith(201);
    });
  });

  // ==================== bmGetIssueChart Tests ====================
  describe('bmGetIssueChart', () => {
    it('should fetch issue chart data without filters', async () => {
      const mockAggregateResults = [
        { _id: 'Safety', years: [{ year: 2024, count: 5 }] },
        { _id: 'Labor', years: [{ year: 2024, count: 3 }] },
      ];
      mockBuildingIssue.aggregate.mockResolvedValue(mockAggregateResults);

      await controller.bmGetIssueChart(req, res);

      expect(mockBuildingIssue.aggregate).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        Safety: { 2024: 5 },
        Labor: { 2024: 3 },
      });
    });

    it('should filter by issueType when provided', async () => {
      req.query.issueType = 'Safety';
      mockBuildingIssue.aggregate.mockResolvedValue([]);

      await controller.bmGetIssueChart(req, res);

      const aggregationPipeline = mockBuildingIssue.aggregate.mock.calls[0][0];
      expect(aggregationPipeline[0].$match.issueType).toBe('Safety');
    });

    it('should return 400 when issueType is not a string', async () => {
      req.query.issueType = { $gt: '' };

      await controller.bmGetIssueChart(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error:
          'Invalid issueType. Allowed values: Safety, Labor, Weather, Other, METs quality / functionality.',
      });
      expect(mockBuildingIssue.aggregate).not.toHaveBeenCalled();
    });

    it('should return 400 when issueType is a string not in the allowed list', async () => {
      req.query.issueType = 'UnknownType';

      await controller.bmGetIssueChart(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error:
          'Invalid issueType. Allowed values: Safety, Labor, Weather, Other, METs quality / functionality.',
      });
      expect(mockBuildingIssue.aggregate).not.toHaveBeenCalled();
    });

    it('should filter by year when provided', async () => {
      req.query.year = '2024';
      mockBuildingIssue.aggregate.mockResolvedValue([]);

      await controller.bmGetIssueChart(req, res);

      const aggregationPipeline = mockBuildingIssue.aggregate.mock.calls[0][0];
      expect(aggregationPipeline[0].$match.issueDate.$gte).toBeInstanceOf(Date);
      expect(aggregationPipeline[0].$match.issueDate.$lte).toBeInstanceOf(Date);
    });

    it.each([
      ['notayear', 'non-integer'],
      ['99999', 'out of range'],
    ])('should return 400 when year is invalid (%s)', async (yearValue) => {
      req.query.year = yearValue;
      await controller.bmGetIssueChart(req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Invalid year. Must be a 4-digit integer.',
      });
      expect(mockBuildingIssue.aggregate).not.toHaveBeenCalled();
    });

    it('should combine issueType and year filters', async () => {
      req.query.issueType = 'Safety';
      req.query.year = '2024';
      mockBuildingIssue.aggregate.mockResolvedValue([]);

      await controller.bmGetIssueChart(req, res);

      const aggregationPipeline = mockBuildingIssue.aggregate.mock.calls[0][0];
      expect(aggregationPipeline[0].$match.issueType).toBe('Safety');
      expect(aggregationPipeline[0].$match.issueDate).toBeDefined();
    });

    it('should return empty object when no data found', async () => {
      mockBuildingIssue.aggregate.mockResolvedValue([]);

      await controller.bmGetIssueChart(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({});
    });

    it('should handle multiple years for same issue type', async () => {
      const mockAggregateResults = [
        {
          _id: 'Safety',
          years: [
            { year: 2023, count: 3 },
            { year: 2024, count: 5 },
          ],
        },
      ];
      mockBuildingIssue.aggregate.mockResolvedValue(mockAggregateResults);

      await controller.bmGetIssueChart(req, res);

      expect(res.json).toHaveBeenCalledWith({
        Safety: { 2023: 3, 2024: 5 },
      });
    });

    it('should return 500 error when database error occurs', async () => {
      const error = new Error('Aggregation error');
      mockBuildingIssue.aggregate.mockRejectedValue(error);
      await controller.bmGetIssueChart(req, res);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ message: 'Server error', error });
    });
  });

  // ==================== getLongestOpenIssues Tests ====================
  describe('getLongestOpenIssues', () => {
    const mockIssueDate = new Date('2022-01-15');

    beforeEach(() => {
      mockBuildingIssue.find.mockReturnValue(mockFindChain([]));
    });

    it('should fetch longest open issues without filters', async () => {
      const mockIssues = [
        {
          _id: TEST_ISSUE_ID,
          projectId: TEST_ISSUE_ID,
          issueTitle: ['Old Issue'],
          issueDate: mockIssueDate,
        },
      ];

      mockBuildingIssue.find.mockReturnValue(mockFindChain(mockIssues));

      await controller.getLongestOpenIssues(req, res);

      expect(mockBuildingIssue.find).toHaveBeenCalledWith({ status: 'open' });
      expect(res.json).toHaveBeenCalled();
      const result = res.json.mock.calls[0][0];
      expect(result.data).toHaveLength(1);
      expect(result.data[0].issueId).toBe(TEST_ISSUE_ID);
      expect(result.data[0].projectId).toBe(TEST_ISSUE_ID);
      expect(result.data[0].title).toBe('Old Issue');
      expect(result.data[0].daysOpen).toBeGreaterThan(0);
    });

    it('should fall back to description or issueText when issueTitle is missing and include projectId', async () => {
      const mockIssues = [
        {
          _id: TEST_ISSUE_ID,
          projectId: 'proj-desc',
          issueTitle: [],
          description: '  Description fallback text  ',
          issueDate: mockIssueDate,
        },
        {
          _id: '507f1f77bcf86cd799439012',
          projectId: 'proj-text',
          issueTitle: ['   '],
          issueText: ['Labor shortage causing project delays'],
          issueDate: mockIssueDate,
        },
        {
          _id: '507f1f77bcf86cd799439013',
          projectId: 'proj-empty',
          issueTitle: [],
          issueText: [],
          issueDate: mockIssueDate,
        },
      ];

      mockBuildingIssue.find.mockReturnValue(mockFindChain(mockIssues));

      await controller.getLongestOpenIssues(req, res);

      const { data } = res.json.mock.calls[0][0];
      expect(data[0]).toMatchObject({
        projectId: 'proj-desc',
        title: 'Description fallback text',
      });
      expect(data[1]).toMatchObject({
        projectId: 'proj-text',
        title: 'Labor shortage causing project delays',
      });
      expect(data[2]).toMatchObject({
        projectId: 'proj-empty',
        title: 'Untitled',
      });
    });

    it('should filter by projectIds when provided', async () => {
      req.query.projectIds = TEST_ISSUE_ID;

      mockBuildingIssue.find.mockReturnValue(mockFindChain([]));

      await controller.getLongestOpenIssues(req, res);

      const callArgs = mockBuildingIssue.find.mock.calls[0][0];
      expect(callArgs.projectId.$in).toContain(TEST_ISSUE_ID);
    });

    it('shows issues open during the range: caps issueDate at the end date, no start filter', async () => {
      req.query.startDate = '2026-11-11';
      req.query.endDate = '2026-11-21';
      mockBuildingIssue.find.mockReturnValue(mockFindChain([]));

      await controller.getLongestOpenIssues(req, res);

      const callArgs = mockBuildingIssue.find.mock.calls[0][0];
      expect(callArgs.issueDate.$gte).toBeUndefined();
      expect(callArgs.issueDate.$lte).toBeInstanceOf(Date);
      expect(callArgs.issueDate.$lte.getTime()).toBeGreaterThanOrEqual(
        new Date('2026-11-21T00:00:00').getTime(),
      );
    });

    it('keeps issues opened before the start date that are still open', async () => {
      req.query.startDate = '2026-11-11';
      req.query.endDate = '2026-11-21';
      const openedLongAgo = {
        _id: TEST_ISSUE_ID,
        issueTitle: ['Elevator door not closing'],
        issueDate: new Date('2024-11-19'),
      };
      mockBuildingIssue.find.mockReturnValue(mockFindChain([openedLongAgo]));

      await controller.getLongestOpenIssues(req, res);

      const callArgs = mockBuildingIssue.find.mock.calls[0][0];
      expect(openedLongAgo.issueDate <= callArgs.issueDate.$lte).toBe(true);
      expect(res.json.mock.calls[0][0].data[0].title).toBe('Elevator door not closing');
    });

    it('does not filter by a start date alone', async () => {
      req.query.startDate = '2026-11-11';
      mockBuildingIssue.find.mockReturnValue(mockFindChain([]));

      await controller.getLongestOpenIssues(req, res);

      expect(mockBuildingIssue.find).toHaveBeenCalledWith({ status: 'open' });
    });

    it('returns 400 for an invalid end date', async () => {
      req.query.endDate = 'not-a-date';

      await controller.getLongestOpenIssues(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('should filter by projects and dates query params when provided', async () => {
      req.query = { projects: `${TEST_ISSUE_ID}, `, dates: '2022-01-01,2024-12-31' };
      await controller.getLongestOpenIssues(req, res);

      expect(mockBuildingIssue.find).toHaveBeenCalledWith({
        status: 'open',
        projectId: { $in: [TEST_ISSUE_ID] },
        issueDate: {
          $lte: new Date('2024-12-31T23:59:59.999Z'),
        },
      });
    });

    it('should return top 5 issues sorted by daysOpen', async () => {
      const mockIssues = Array.from({ length: 10 }, (_, i) => ({
        _id: `50000000000000000000000${i}`,
        issueTitle: [`Issue ${i + 1}`],
        issueDate: new Date(Date.now() - (i + 1) * 30 * 24 * 60 * 60 * 1000),
      }));

      mockBuildingIssue.find.mockReturnValue(mockFindChain(mockIssues));

      await controller.getLongestOpenIssues(req, res);

      const { data: result } = res.json.mock.calls[0][0];
      expect(result).toHaveLength(5);
      result.forEach((item) => {
        expect(item.title).toBeDefined();
        expect(typeof item.daysOpen).toBe('number');
      });
      for (let i = 1; i < result.length; i += 1) {
        expect(result[i - 1].daysOpen).toBeGreaterThanOrEqual(result[i].daysOpen);
      }
    });

    it('should return 500 error when database error occurs', async () => {
      const error = new Error('Database error');
      mockBuildingIssue.find.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockRejectedValue(error),
      });

      await controller.getLongestOpenIssues(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ message: 'Error fetching longest open issues' });
    });
  });

  describe('getMostExpensiveIssues', () => {
    const mockOpenDate = new Date('2022-01-15');

    beforeEach(() => {
      mockInjuryIssue.find.mockReturnValue(mockFindChain([]));
    });

    it('should fetch most expensive issues without filters', async () => {
      const mockIssues = [
        {
          _id: TEST_ISSUE_ID,
          projectId: TEST_ISSUE_ID,
          name: 'Expensive Issue',
          openDate: mockOpenDate,
          totalCost: 5000,
        },
      ];

      mockInjuryIssue.find.mockReturnValue(mockFindChain(mockIssues));

      await controller.getMostExpensiveIssues(req, res);

      expect(mockInjuryIssue.find).toHaveBeenCalledWith({});
      expect(res.json).toHaveBeenCalled();
      const result = res.json.mock.calls[0][0];
      expect(result.data).toHaveLength(1);
      expect(result.data[0]).toMatchObject({
        issueId: TEST_ISSUE_ID,
        projectId: TEST_ISSUE_ID,
        title: 'Expensive Issue',
        name: 'Expensive Issue',
        issueName: 'Expensive Issue',
        openDate: mockOpenDate,
        totalCost: 5000,
        cost: 5000,
      });
      expect(result.data[0].daysOpen).toBeGreaterThan(0);
    });

    it('should filter by projectIds when provided', async () => {
      req.query.projectIds = TEST_ISSUE_ID;

      mockInjuryIssue.find.mockReturnValue(mockFindChain([]));

      await controller.getMostExpensiveIssues(req, res);

      const callArgs = mockInjuryIssue.find.mock.calls[0][0];
      expect(callArgs.projectId.$in).toContain(TEST_ISSUE_ID);
    });

    it('shows issues open during the range: caps openDate at the end date, no start filter', async () => {
      req.query.startDate = '2026-11-11';
      req.query.endDate = '2026-11-21';
      mockInjuryIssue.find.mockReturnValue(mockFindChain([]));

      await controller.getMostExpensiveIssues(req, res);

      const callArgs = mockInjuryIssue.find.mock.calls[0][0];
      expect(callArgs.openDate.$gte).toBeUndefined();
      expect(callArgs.openDate.$lte).toBeInstanceOf(Date);
      expect(callArgs.openDate.$lte.getTime()).toBeGreaterThanOrEqual(
        new Date('2026-11-21T00:00:00').getTime(),
      );
    });

    it('keeps issues opened before the start date', async () => {
      req.query.startDate = '2026-11-11';
      req.query.endDate = '2026-11-21';
      const openedLongAgo = {
        _id: TEST_ISSUE_ID,
        name: 'Elevator door not closing',
        openDate: new Date('2024-11-19'),
        totalCost: 2200,
      };
      mockInjuryIssue.find.mockReturnValue(mockFindChain([openedLongAgo]));

      await controller.getMostExpensiveIssues(req, res);

      const callArgs = mockInjuryIssue.find.mock.calls[0][0];
      expect(openedLongAgo.openDate <= callArgs.openDate.$lte).toBe(true);
      expect(res.json.mock.calls[0][0].data[0].title).toBe('Elevator door not closing');
    });

    it('does not filter by a start date alone', async () => {
      req.query.startDate = '2026-11-11';
      mockInjuryIssue.find.mockReturnValue(mockFindChain([]));

      await controller.getMostExpensiveIssues(req, res);

      expect(mockInjuryIssue.find).toHaveBeenCalledWith({});
    });

    it('returns 400 for an invalid end date', async () => {
      req.query.endDate = 'not-a-date';

      await controller.getMostExpensiveIssues(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('should support projects and dates aliases for most expensive issues', async () => {
      req.query = { projects: TEST_ISSUE_ID, dates: '2023-03-01,2023-09-01' };
      await controller.getMostExpensiveIssues(req, res);

      expect(mockInjuryIssue.find).toHaveBeenCalledWith({
        projectId: { $in: [TEST_ISSUE_ID] },
        openDate: {
          $lte: new Date('2023-09-01T23:59:59.999Z'),
        },
      });
    });

    it('should exclude issues with null or undefined totalCost', async () => {
      const mockIssues = [
        { _id: '1', name: 'No Cost', openDate: mockOpenDate, totalCost: null },
        { _id: '2', name: 'Has Cost', openDate: mockOpenDate, totalCost: 100 },
      ];

      mockInjuryIssue.find.mockReturnValue(mockFindChain(mockIssues));

      await controller.getMostExpensiveIssues(req, res);

      const { data: result } = res.json.mock.calls[0][0];
      expect(result).toHaveLength(1);
      expect(result[0].title).toBe('Has Cost');
    });

    it('should return top 5 issues sorted by totalCost', async () => {
      const mockIssues = Array.from({ length: 10 }, (_, i) => ({
        _id: `50000000000000000000000${i}`,
        name: `Issue ${i + 1}`,
        openDate: mockOpenDate,
        totalCost: (i + 1) * 100,
      }));

      mockInjuryIssue.find.mockReturnValue(mockFindChain(mockIssues));

      await controller.getMostExpensiveIssues(req, res);

      const { data: result } = res.json.mock.calls[0][0];
      expect(result).toHaveLength(5);
      for (let i = 1; i < result.length; i += 1) {
        expect(result[i - 1].totalCost).toBeGreaterThanOrEqual(result[i].totalCost);
      }
    });

    it('should return 500 error when database error occurs', async () => {
      const error = new Error('Database error');
      mockInjuryIssue.find.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockRejectedValue(error),
      });

      await controller.getMostExpensiveIssues(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ message: 'Error fetching most expensive issues' });
    });
  });

  describe('buildIssueFilterQuery', () => {
    it('normalizes projectIds and projects aliases while ignoring blanks', () => {
      const fromProjectIds = bmIssueController.buildIssueFilterQuery(
        { projectIds: ` ${TEST_ISSUE_ID} , , proj-2 ` },
        'issueDate',
        { status: 'open' },
      );
      expect(fromProjectIds).toEqual({
        status: 'open',
        projectId: { $in: [TEST_ISSUE_ID, 'proj-2'] },
      });

      const fromProjects = bmIssueController.buildIssueFilterQuery(
        { projects: ` ${TEST_ISSUE_ID} ` },
        'openDate',
        {},
      );
      expect(fromProjects).toEqual({
        projectId: { $in: [TEST_ISSUE_ID] },
      });

      const emptyProjects = bmIssueController.buildIssueFilterQuery(
        { projects: ' ,  ' },
        'openDate',
        {},
      );
      expect(emptyProjects).toEqual({});
    });

    it('normalizes startDate, endDate, and comma-separated dates aliases', () => {
      const fromStartEnd = bmIssueController.buildIssueFilterQuery(
        { startDate: '2023-01-01', endDate: '2023-06-30' },
        'issueDate',
        {},
      );
      expect(fromStartEnd).toEqual({
        issueDate: {
          $lte: new Date('2023-06-30T23:59:59.999Z'),
        },
      });

      const fromDatesOnlyStart = bmIssueController.buildIssueFilterQuery(
        { dates: '2023-02-01,' },
        'openDate',
        {},
      );
      expect(fromDatesOnlyStart).toEqual({});

      const fromDatesRange = bmIssueController.buildIssueFilterQuery(
        { dates: '2023-02-01, 2023-12-31' },
        'openDate',
        {},
      );
      expect(fromDatesRange).toEqual({
        openDate: { $lte: new Date('2023-12-31T23:59:59.999Z') },
      });

      const fromEndOnly = bmIssueController.buildIssueFilterQuery(
        { endDate: '2023-12-31T10:30:00.000Z' },
        'openDate',
        {},
      );
      expect(fromEndOnly.openDate.$lte).toBeInstanceOf(Date);
    });
  });
});
