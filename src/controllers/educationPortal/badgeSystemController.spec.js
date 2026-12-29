jest.mock('../../services/educationPortal/badgeService', () => ({
  getAllBadges: jest.fn(),
  getBadgeById: jest.fn(),
  createBadge: jest.fn(),
  updateBadge: jest.fn(),
  deleteBadge: jest.fn(),
  getStudentBadges: jest.fn(),
  awardBadge: jest.fn(),
  revokeBadge: jest.fn(),
  getStudentBadgeStats: jest.fn(),
  bulkAwardBadges: jest.fn(),
  getBadgeLeaderboard: jest.fn(),
}));

const service = require('../../services/educationPortal/badgeService');
const controller = require('./badgeSystemController');

let req;
let res;
let originalEnvironment;
beforeEach(() => {
  jest.resetAllMocks();
  originalEnvironment = process.env.NODE_ENV;
  req = { body: {}, query: {}, headers: {} };
  res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  if (originalEnvironment === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalEnvironment;
  jest.restoreAllMocks();
});

const validRequest = () => ({
  body: { badge_id: 'badge-1', student_badge_id: 'award-1', awards: [{}], reason: 'milestone' },
  query: {},
  headers: { userid: 'student-1' },
});
const httpHandlers = [
  ['getAllBadges', 'getAllBadges', 'Error fetching badges'],
  ['getBadgeById', 'getBadgeById', 'Error fetching badge'],
  ['createBadge', 'createBadge', 'Error creating badge'],
  ['updateBadge', 'updateBadge', 'Error updating badge'],
  ['deleteBadge', 'deleteBadge', 'Error deleting badge'],
  ['getStudentBadges', 'getStudentBadges', 'Error fetching student badges'],
  ['getStudentBadgesByReason', 'getStudentBadges', 'Error fetching badges by reason'],
  ['awardBadge', 'awardBadge', 'Error awarding badge'],
  ['revokeBadge', 'revokeBadge', 'Error revoking badge'],
  ['getStudentBadgeStats', 'getStudentBadgeStats', 'Error fetching badge statistics'],
  ['bulkAwardBadges', 'bulkAwardBadges', 'Error in bulk badge award'],
  ['getBadgeLeaderboard', 'getBadgeLeaderboard', 'Error fetching badge leaderboard'],
];

describe('badge controller service failures', () => {
  test.each(httpHandlers)(
    '%s reports an unexpected service failure without leaking a stack',
    async (handler, method) => {
      process.env.NODE_ENV = 'production';
      service[method].mockRejectedValue(new Error('Database unavailable'));
      await controller[handler](validRequest(), res);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ success: false, message: 'Database unavailable' });
      expect(console.error).toHaveBeenCalledTimes(1);
    },
  );

  test.each(httpHandlers)(
    '%s uses its operation-specific fallback message',
    async (handler, method, message) => {
      process.env.NODE_ENV = 'test';
      service[method].mockRejectedValue(new Error(''));
      await controller[handler](validRequest(), res);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ success: false, message });
    },
  );

  test.each([
    [new Error('Badge not found'), 404],
    [Object.assign(new Error('Invalid award'), { statusCode: 422 }), 422],
    [Object.assign(new Error('Badge not found'), { statusCode: 409 }), 409],
  ])('preserves explicit status codes or maps a missing record (%s)', async (error, status) => {
    service.getAllBadges.mockRejectedValue(error);
    await controller.getAllBadges(req, res);
    expect(res.status).toHaveBeenCalledWith(status);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: error.message }));
  });

  test('includes the error stack only in development', async () => {
    process.env.NODE_ENV = 'development';
    const error = new Error('Database unavailable');
    service.getAllBadges.mockRejectedValue(error);
    await controller.getAllBadges(req, res);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: error.message,
      stack: error.stack,
    });
  });
});

describe('badge listing and lookups', () => {
  test('lists active badges with default pagination and preserves pagination metadata', async () => {
    const result = { badges: [{ name: 'First Lesson' }], pagination: { total: 1, pages: 1 } };
    service.getAllBadges.mockResolvedValue(result);
    await controller.getAllBadges(req, res);
    expect(service.getAllBadges).toHaveBeenCalledWith({
      page: 1,
      limit: 50,
      category: undefined,
      isActive: true,
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, ...result });
  });

  test.each([
    ['true', true],
    ['false', false],
  ])('converts the active filter %s and numeric pagination', async (active, expected) => {
    req.query = { page: '2', limit: '5', category: 'capstone', is_active: active };
    service.getAllBadges.mockResolvedValue({ badges: [] });
    await controller.getAllBadges(req, res);
    expect(service.getAllBadges).toHaveBeenCalledWith({
      page: 2,
      limit: 5,
      category: 'capstone',
      isActive: expected,
    });
  });

  test.each(['0', 'invalid', ''])(
    'uses pagination defaults for %p when called directly',
    async (value) => {
      req.query = { page: value, limit: value };
      service.getAllBadges.mockResolvedValue({ badges: [] });
      await controller.getAllBadges(req, res);
      expect(service.getAllBadges).toHaveBeenCalledWith(
        expect.objectContaining({ page: 1, limit: 50 }),
      );
    },
  );

  test.each(['body', 'query'])('accepts a badge ID from the %s', async (source) => {
    req[source].badge_id = 'badge-1';
    service.getBadgeById.mockResolvedValue({ _id: 'badge-1' });
    await controller.getBadgeById(req, res);
    expect(service.getBadgeById).toHaveBeenCalledWith('badge-1');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { _id: 'badge-1' } });
  });

  test('prefers the body badge ID when both locations are populated', async () => {
    req.body.badge_id = 'body-badge';
    req.query.badge_id = 'query-badge';
    await controller.getBadgeById(req, res);
    expect(service.getBadgeById).toHaveBeenCalledWith('body-badge');
  });

  test('returns 404 for an unknown badge', async () => {
    req.body.badge_id = 'missing';
    service.getBadgeById.mockResolvedValue(null);
    await controller.getBadgeById(req, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ success: false, message: 'Badge not found' });
  });
});

describe('badge changes', () => {
  test('creates a badge with defaults and excludes unrecognized input', async () => {
    req.body = {
      name: 'First Lesson',
      description: 'Completed a lesson',
      image_url: 'https://example.test/badge.png',
      unknown: 'ignored',
    };
    service.createBadge.mockResolvedValue({ _id: 'new' });
    await controller.createBadge(req, res);
    expect(service.createBadge).toHaveBeenCalledWith({
      name: 'First Lesson',
      description: 'Completed a lesson',
      image_url: 'https://example.test/badge.png',
      category: 'achievement',
      points: 0,
      ranking: 0,
      allow_multiple: false,
      criteria: undefined,
      metadata: undefined,
    });
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      message: 'Badge created successfully',
      data: { _id: 'new' },
    });
  });

  test('preserves explicitly supplied badge options', async () => {
    req.body = {
      name: 'Capstone',
      description: 'Completed capstone',
      image_url: 'https://example.test/a.png',
      category: 'capstone',
      points: 25,
      ranking: 2,
      allow_multiple: true,
      criteria: { lessons: 3 },
      metadata: { group: 'A' },
    };
    await controller.createBadge(req, res);
    expect(service.createBadge).toHaveBeenCalledWith(req.body);
  });

  test('updates allowed fields, preserving false, zero and null while ignoring extra fields', async () => {
    req.body = {
      badge_id: 'badge-1',
      points: 0,
      ranking: 0,
      is_active: false,
      allow_multiple: false,
      criteria: null,
      metadata: {},
      name: 'Renamed',
      description: 'Updated description',
      image_url: 'https://example.test/a.png',
      category: 'milestone',
      unknown: true,
      requestor: { role: 'Owner' },
    };
    const update = {
      points: 0,
      ranking: 0,
      is_active: false,
      allow_multiple: false,
      criteria: null,
      metadata: {},
      name: 'Renamed',
      description: 'Updated description',
      image_url: 'https://example.test/a.png',
      category: 'milestone',
    };
    service.updateBadge.mockResolvedValue({ _id: 'badge-1', ...update });
    await controller.updateBadge(req, res);
    expect(service.updateBadge).toHaveBeenCalledWith('badge-1', update);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      message: 'Badge updated successfully',
      data: { _id: 'badge-1', ...update },
    });
  });

  test('omits fields that were not supplied in a partial update', async () => {
    req.body = { badge_id: 'badge-1', name: undefined, points: 5 };
    await controller.updateBadge(req, res);
    expect(service.updateBadge).toHaveBeenCalledWith('badge-1', { points: 5 });
  });

  test('delegates deletion and confirms completion', async () => {
    req.body.badge_id = 'badge-1';
    await controller.deleteBadge(req, res);
    expect(service.deleteBadge).toHaveBeenCalledWith('badge-1');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, message: 'Badge deleted successfully' });
  });
});

describe('student badge requests', () => {
  test.each(['userid', 'userId'])(
    'uses the %s header with default listing pagination',
    async (header) => {
      req.headers[header] = 'student-1';
      const result = { badges: [{ _id: 'award-1' }], pagination: { total: 1 } };
      service.getStudentBadges.mockResolvedValue(result);
      await controller.getStudentBadges(req, res);
      expect(service.getStudentBadges).toHaveBeenCalledWith('student-1', { page: 1, limit: 50 });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ success: true, ...result });
    },
  );

  test('prefers the lowercase user header and forwards explicit pagination', async () => {
    req.headers = { userid: 'first', userId: 'second' };
    req.query = { page: '3', limit: '2' };
    await controller.getStudentBadges(req, res);
    expect(service.getStudentBadges).toHaveBeenCalledWith('first', { page: 3, limit: 2 });
  });

  test.each(['userid', 'userId'])('filters student badges by reason using %s', async (header) => {
    req.headers[header] = 'student-1';
    req.body.reason = 'milestone';
    req.query = { page: '2', limit: '4' };
    service.getStudentBadges.mockResolvedValue({ badges: [] });
    await controller.getStudentBadgesByReason(req, res);
    expect(service.getStudentBadges).toHaveBeenCalledWith('student-1', {
      page: 2,
      limit: 4,
      reason: 'milestone',
    });
    expect(res.json).toHaveBeenCalledWith({ success: true, badges: [] });
  });

  test('uses default pagination on a reason-filtered request', async () => {
    req.headers.userid = 'student-1';
    req.body.reason = 'milestone';
    await controller.getStudentBadgesByReason(req, res);
    expect(service.getStudentBadges).toHaveBeenCalledWith('student-1', {
      page: 1,
      limit: 50,
      reason: 'milestone',
    });
  });

  test.each(['userid', 'userId'])('returns statistics for the %s header', async (header) => {
    req.headers[header] = 'student-1';
    const stats = { totalBadges: 2, totalPoints: 30, byCategory: [] };
    service.getStudentBadgeStats.mockResolvedValue(stats);
    await controller.getStudentBadgeStats(req, res);
    expect(service.getStudentBadgeStats).toHaveBeenCalledWith('student-1');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: stats });
  });

  test.each([
    ['getBadgeById', 'getBadgeById', 'Badge ID is required'],
    ['updateBadge', 'updateBadge', 'Badge ID is required'],
    ['deleteBadge', 'deleteBadge', 'Badge ID is required'],
    ['getStudentBadges', 'getStudentBadges', 'Student ID is required in headers (userId)'],
    ['getStudentBadgesByReason', 'getStudentBadges', 'Student ID is required in headers (userId)'],
    ['getStudentBadgeStats', 'getStudentBadgeStats', 'Student ID is required in headers (userId)'],
    ['revokeBadge', 'revokeBadge', 'Student badge ID is required'],
  ])(
    '%s rejects a missing required ID before calling the service',
    async (handler, method, message) => {
      await controller[handler](req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ success: false, message });
      expect(service[method]).not.toHaveBeenCalled();
    },
  );

  test('rejects a missing reason before querying student badges', async () => {
    req.headers.userid = 'student-1';
    await controller.getStudentBadgesByReason(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: 'Reason is required in request body',
    });
    expect(service.getStudentBadges).not.toHaveBeenCalled();
  });
});

describe('awards and leaderboard', () => {
  test('awards with the requestor identity and supplied reason and metadata', async () => {
    req.body = {
      student_id: 'student-1',
      badge_id: 'badge-1',
      reason: 'milestone',
      metadata: { lesson: 1 },
      requestor: { requestorId: 'teacher-1' },
    };
    service.awardBadge.mockResolvedValue({ _id: 'award-1' });
    await controller.awardBadge(req, res);
    expect(service.awardBadge).toHaveBeenCalledWith({
      studentId: 'student-1',
      badgeId: 'badge-1',
      reason: 'milestone',
      metadata: { lesson: 1 },
      awardedBy: 'teacher-1',
    });
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      message: 'Badge awarded successfully',
      data: { _id: 'award-1' },
    });
  });

  test('uses a manual award reason when no reason or requestor is supplied', async () => {
    req.body = { student_id: 'student-1', badge_id: 'badge-1' };
    await controller.awardBadge(req, res);
    expect(service.awardBadge).toHaveBeenCalledWith({
      studentId: 'student-1',
      badgeId: 'badge-1',
      reason: 'manual_award',
      metadata: undefined,
      awardedBy: undefined,
    });
  });

  test('revokes an award with the supplied reason', async () => {
    req.body = { student_badge_id: 'award-1', revoke_reason: 'Mistaken award' };
    service.revokeBadge.mockResolvedValue({ is_revoked: true });
    await controller.revokeBadge(req, res);
    expect(service.revokeBadge).toHaveBeenCalledWith('award-1', 'Mistaken award');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      message: 'Badge revoked successfully',
      data: { is_revoked: true },
    });
  });

  test.each([undefined, null, [], {}, 'award'])(
    'rejects an invalid award batch %p',
    async (awards) => {
      req.body.awards = awards;
      await controller.bulkAwardBadges(req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(service.bulkAwardBadges).not.toHaveBeenCalled();
    },
  );

  test('uses the requestor for every award without mutating the incoming batch', async () => {
    const awards = [
      { studentId: 'first', badgeId: 'badge-1', awardedBy: 'spoofed' },
      { studentId: 'second', badgeId: 'badge-2' },
    ];
    const results = { successful: [awards[0]], failed: [{ error: 'Duplicate award' }] };
    req.body = { awards, requestor: { requestorId: 'teacher-1' } };
    service.bulkAwardBadges.mockResolvedValue(results);
    await controller.bulkAwardBadges(req, res);
    expect(service.bulkAwardBadges).toHaveBeenCalledWith([
      { ...awards[0], awardedBy: 'teacher-1' },
      { ...awards[1], awardedBy: 'teacher-1' },
    ]);
    expect(awards[0].awardedBy).toBe('spoofed');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      message: 'Bulk badge award completed',
      data: results,
    });
  });

  test('handles a valid award batch without requestor metadata', async () => {
    req.body.awards = [{ studentId: 'first', badgeId: 'badge-1' }];
    await controller.bulkAwardBadges(req, res);
    expect(service.bulkAwardBadges).toHaveBeenCalledWith([
      { studentId: 'first', badgeId: 'badge-1', awardedBy: undefined },
    ]);
  });

  test.each([
    [{}, 10, undefined],
    [{ limit: '3', category: 'capstone' }, 3, 'capstone'],
  ])('returns leaderboard data with options %j', async (query, limit, category) => {
    req.query = query;
    service.getBadgeLeaderboard.mockResolvedValue([{ totalPoints: 20 }]);
    await controller.getBadgeLeaderboard(req, res);
    expect(service.getBadgeLeaderboard).toHaveBeenCalledWith({ limit, category });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: [{ totalPoints: 20 }] });
  });

  test('automatically awards with system provenance and default metadata', async () => {
    service.awardBadge.mockResolvedValue({ _id: 'auto-1' });
    await expect(
      controller.awardBadgeAutomatically('student-1', 'badge-1', 'lesson_completion'),
    ).resolves.toEqual({ _id: 'auto-1' });
    expect(service.awardBadge).toHaveBeenCalledWith({
      studentId: 'student-1',
      badgeId: 'badge-1',
      reason: 'lesson_completion',
      awardedBy: 'system',
      metadata: {},
    });
  });

  test('passes explicit metadata to an automatic award', async () => {
    await controller.awardBadgeAutomatically('student-1', 'badge-1', 'milestone', { task: 1 });
    expect(service.awardBadge).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { task: 1 } }),
    );
  });

  test('returns null and records a failed automatic award', async () => {
    const error = new Error('Badge not found');
    service.awardBadge.mockRejectedValue(error);
    await expect(
      controller.awardBadgeAutomatically('student-1', 'badge-1', 'milestone'),
    ).resolves.toBeNull();
    expect(console.error).toHaveBeenCalledWith('Error awarding badge automatically:', error);
  });
});
