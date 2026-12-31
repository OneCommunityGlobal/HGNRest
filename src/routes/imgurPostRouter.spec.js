jest.mock('../utilities/permissions', () => ({
  hasPermission: jest.fn(),
}));
jest.mock('../startup/logger', () => ({
  logInfo: jest.fn(),
  logException: jest.fn(),
}));
jest.mock('../controllers/imgurPostController', () =>
  jest.fn(() => ({
    postToImgur: jest.fn((_req, res) => res.status(200).json({ success: true })),
    getScheduledPosts: jest.fn((_req, res) => res.status(200).json({ success: true, posts: [] })),
    deleteScheduledPost: jest.fn((_req, res) => res.status(200).json({ success: true })),
    updateScheduledPost: jest.fn((_req, res) => res.status(200).json({ success: true })),
  })),
);

const multer = require('multer');
const logger = require('../startup/logger');
const { hasPermission } = require('../utilities/permissions');
const imgurPostRouter = require('./imgurPostRouter');

const getRouteHandlers = (router) => {
  const routes = {};
  router.stack
    .filter((layer) => layer.route)
    .forEach((layer) => {
      const methods = Object.keys(layer.route.methods).map((m) => m.toUpperCase());
      methods.forEach((method) => {
        const key = `${method} ${layer.route.path}`;
        routes[key] = layer.route.stack.map((routeLayer) => routeLayer.handle);
      });
    });
  return routes;
};

const makeRes = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
});

describe('imgurPostRouter', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('Route protection, field compatibility, and pre-multer middleware order', () => {
    const protectedRoutes = [
      'POST /imgur/post',
      'GET /imgur/posts',
      'DELETE /imgur/posts/:postId',
      'PUT /imgur/posts/:postId',
    ];

    test.each(protectedRoutes)(
      '%s runs requireImgurPostingPermission first (before multer or controller)',
      (routeKey) => {
        const router = imgurPostRouter();
        const routeMap = getRouteHandlers(router);
        const handlers = routeMap[routeKey];

        expect(handlers).toBeDefined();
        expect(handlers[0]).toBe(imgurPostRouter.requireImgurPostingPermission);
      },
    );

    test('does not expose unused POST /imgur/authorize token-echo endpoint', () => {
      const router = imgurPostRouter();
      const routeMap = getRouteHandlers(router);

      expect(routeMap['POST /imgur/authorize']).toBeUndefined();
    });

    test('accepts both plural "images" and singular "image" multipart upload fields', () => {
      expect(imgurPostRouter.IMAGE_UPLOAD_FIELDS).toEqual([
        { name: 'images', maxCount: 10 },
        { name: 'image', maxCount: 10 },
      ]);
    });

    test('POST /imgur/post and PUT /imgur/posts/:postId place handleMulterErrors after upload middleware', () => {
      const router = imgurPostRouter();
      const routeMap = getRouteHandlers(router);

      const postHandlers = routeMap['POST /imgur/post'];
      expect(postHandlers).toHaveLength(4);
      expect(postHandlers[0]).toBe(imgurPostRouter.requireImgurPostingPermission);
      expect(postHandlers[2]).toBe(imgurPostRouter.handleMulterErrors);

      const putHandlers = routeMap['PUT /imgur/posts/:postId'];
      expect(putHandlers).toHaveLength(4);
      expect(putHandlers[0]).toBe(imgurPostRouter.requireImgurPostingPermission);
      expect(putHandlers[2]).toBe(imgurPostRouter.handleMulterErrors);
    });
  });

  describe('requireImgurPostingPermission', () => {
    const { requireImgurPostingPermission, IMGUR_POSTING_PERMISSION } = imgurPostRouter;

    test('uses dedicated postImgurContent permission key', () => {
      expect(IMGUR_POSTING_PERMISSION).toBe('postImgurContent');
    });

    test('rejects unauthenticated requests with 401 and ignores forged client body.userId', async () => {
      const req = {
        user: undefined,
        body: { userId: '507f1f77bcf86cd799439011' },
        query: { userId: '507f1f77bcf86cd799439011' },
      };
      const res = makeRes();
      const next = jest.fn();

      await requireImgurPostingPermission(req, res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'Authentication required.',
      });
      expect(hasPermission).not.toHaveBeenCalled();
      expect(next).not.toHaveBeenCalled();
    });

    test('authorizes GET requests with no body using verified req.user from JWT middleware', async () => {
      const verifiedUser = { requestorId: '507f1f77bcf86cd799439011', role: 'Owner' };
      const req = { user: verifiedUser };
      const res = makeRes();
      const next = jest.fn();
      hasPermission.mockResolvedValueOnce(true);

      await requireImgurPostingPermission(req, res, next);

      expect(hasPermission).toHaveBeenCalledWith(verifiedUser, 'postImgurContent');
      expect(next).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalled();
    });

    test('falls back to req.body.requestor when req.user is not set', async () => {
      const requestor = { requestorId: '507f1f77bcf86cd799439011', role: 'Administrator' };
      const req = { body: { requestor, userId: 'forged-other-user' } };
      const res = makeRes();
      const next = jest.fn();
      hasPermission.mockResolvedValueOnce(true);

      await requireImgurPostingPermission(req, res, next);

      expect(hasPermission).toHaveBeenCalledWith(requestor, 'postImgurContent');
      expect(next).toHaveBeenCalledTimes(1);
    });

    test('returns 403 when user lacks postImgurContent permission', async () => {
      const verifiedUser = { requestorId: '507f1f77bcf86cd799439011', role: 'Volunteer' };
      const req = { user: verifiedUser };
      const res = makeRes();
      const next = jest.fn();
      hasPermission.mockResolvedValueOnce(false);

      await requireImgurPostingPermission(req, res, next);

      expect(hasPermission).toHaveBeenCalledWith(verifiedUser, 'postImgurContent');
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'You are not authorized to post to Imgur.',
      });
      expect(next).not.toHaveBeenCalled();
    });

    test('returns 500 when permission check throws', async () => {
      const req = { user: { requestorId: '507f1f77bcf86cd799439011', role: 'Owner' } };
      const res = makeRes();
      const next = jest.fn();
      hasPermission.mockRejectedValueOnce(new Error('DB failure'));

      await requireImgurPostingPermission(req, res, next);

      expect(logger.logException).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'Failed to check permissions.',
      });
      expect(next).not.toHaveBeenCalled();
    });
  });

  describe('Multer fileFilter and error handling', () => {
    const { fileFilter, handleMulterErrors } = imgurPostRouter;

    test.each(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])(
      'accepts allowed image mimetype %s',
      (mimetype) => {
        const cb = jest.fn();
        fileFilter({}, { mimetype }, cb);
        expect(cb).toHaveBeenCalledWith(null, true);
      },
    );

    test('rejects disallowed file mimetype', () => {
      const cb = jest.fn();
      fileFilter({}, { mimetype: 'text/plain' }, cb);
      expect(cb).toHaveBeenCalledTimes(1);
      expect(cb.mock.calls[0][0]).toBeInstanceOf(Error);
      expect(cb.mock.calls[0][0].message).toContain('Invalid file type: text/plain');
    });

    test('handleMulterErrors returns 400 on LIMIT_FILE_SIZE', () => {
      const res = makeRes();
      const next = jest.fn();
      handleMulterErrors(new multer.MulterError('LIMIT_FILE_SIZE'), {}, res, next);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        message: 'File size exceeds the limit of 5MB',
      });
      expect(next).not.toHaveBeenCalled();
    });

    test('handleMulterErrors returns 400 on LIMIT_FILE_COUNT', () => {
      const res = makeRes();
      const next = jest.fn();
      handleMulterErrors(new multer.MulterError('LIMIT_FILE_COUNT'), {}, res, next);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        message: 'Too many files. Maximum 10 files allowed.',
      });
      expect(next).not.toHaveBeenCalled();
    });

    test('handleMulterErrors returns 400 on generic upload error and calls next when no error', () => {
      const res = makeRes();
      const next = jest.fn();
      handleMulterErrors(new Error('Invalid file type'), {}, res, next);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        message: 'Invalid file type',
      });

      const cleanNext = jest.fn();
      handleMulterErrors(null, {}, makeRes(), cleanNext);
      expect(cleanNext).toHaveBeenCalledTimes(1);
    });
  });
});
