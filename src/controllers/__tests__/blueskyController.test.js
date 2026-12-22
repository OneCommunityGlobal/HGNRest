jest.mock('../../services/blueskyService', () => ({
  login: jest.fn(),
  createPost: jest.fn(),
  getPosts: jest.fn(),
  deletePost: jest.fn(),
  refreshSession: jest.fn(),
}));

const blueskyService = require('../../services/blueskyService');
const {
  connect,
  disconnect,
  createPost,
  getPosts,
  deletePost,
  checkSession,
} = require('../blueskyController');

const HOUR_MS = 60 * 60 * 1000;
const ISO_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const makeRes = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
});

const makeSession = (bluesky) => ({
  save: jest.fn((cb) => cb()),
  destroy: jest.fn((cb) => cb()),
  ...(bluesky && { bluesky }),
});

const authedBluesky = () => ({
  accessJwt: 'access-jwt',
  refreshJwt: 'refresh-jwt',
  did: 'did:plc:abc123',
  handle: 'user.bsky.social',
  loginTime: new Date().toISOString(),
});

// Shared 401 cases for handlers that require a Bluesky session
const unauthenticatedSessions = [
  ['no session', undefined],
  ['session without bluesky', makeSession()],
  ['missing accessJwt', makeSession({ did: 'did:plc:abc123' })],
  ['missing did', makeSession({ accessJwt: 'access-jwt' })],
];

describe('blueskyController', () => {
  let req;
  let res;

  beforeEach(() => {
    jest.clearAllMocks();
    res = makeRes();
    req = { body: {}, params: {}, session: makeSession() };
  });

  describe('connect', () => {
    it.each([
      ['handle', { password: 'secret' }],
      ['password', { handle: 'user.bsky.social' }],
    ])('returns 400 when %s is missing', async (_field, body) => {
      req.body = body;

      await connect(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'Handle and password are required',
      });
      expect(blueskyService.login).not.toHaveBeenCalled();
    });

    it('logs in, stores the session and returns the did', async () => {
      req.body = { handle: 'user.bsky.social', password: 'secret' };
      blueskyService.login.mockResolvedValue({
        accessJwt: 'access-jwt',
        refreshJwt: 'refresh-jwt',
        did: 'did:plc:abc123',
      });

      await connect(req, res);

      expect(blueskyService.login).toHaveBeenCalledWith('user.bsky.social', 'secret');
      expect(req.session.bluesky).toEqual({
        accessJwt: 'access-jwt',
        refreshJwt: 'refresh-jwt',
        did: 'did:plc:abc123',
        handle: 'user.bsky.social',
        loginTime: expect.stringMatching(ISO_REGEX),
      });
      expect(req.session.save).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        message: 'Successfully connected to Bluesky',
        did: 'did:plc:abc123',
      });
    });

    it('returns 500 when the session cannot be saved', async () => {
      req.body = { handle: 'user.bsky.social', password: 'secret' };
      blueskyService.login.mockResolvedValue({ accessJwt: 'a', refreshJwt: 'r', did: 'd' });
      req.session.save.mockImplementation((cb) => cb(new Error('store down')));

      await connect(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'Failed to save session',
      });
    });

    it('returns 401 with the login error message', async () => {
      req.body = { handle: 'user.bsky.social', password: 'wrong' };
      blueskyService.login.mockRejectedValue(new Error('Invalid identifier or password'));

      await connect(req, res);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'Invalid identifier or password',
      });
      expect(req.session.save).not.toHaveBeenCalled();
    });

    it('returns 401 with a default message when the error has none', async () => {
      req.body = { handle: 'user.bsky.social', password: 'wrong' };
      blueskyService.login.mockRejectedValue(new Error());

      await connect(req, res);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'Failed to connect to Bluesky',
      });
    });
  });

  describe('disconnect', () => {
    it('reports already disconnected when there is no session', async () => {
      req.session = undefined;

      await disconnect(req, res);

      expect(res.status).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        message: 'Already disconnected',
      });
    });

    it('destroys the session and confirms', async () => {
      await disconnect(req, res);

      expect(req.session.destroy).toHaveBeenCalledTimes(1);
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        message: 'Successfully disconnected from Bluesky',
      });
    });

    it('returns 500 when destroying the session fails', async () => {
      req.session.destroy.mockImplementation((cb) => cb(new Error('store down')));

      await disconnect(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'Failed to clear session',
      });
    });

    it('returns 500 with the error message when destroy throws', async () => {
      req.session.destroy.mockImplementation(() => {
        throw new Error('destroy exploded');
      });

      await disconnect(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ success: false, error: 'destroy exploded' });
    });

    it('returns 500 with a default message when the thrown error has none', async () => {
      req.session.destroy.mockImplementation(() => {
        throw new Error();
      });

      await disconnect(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Failed to disconnect' });
    });
  });

  describe('createPost', () => {
    beforeEach(() => {
      req.session = makeSession(authedBluesky());
    });

    it.each(unauthenticatedSessions)('returns 401 with %s', async (_label, session) => {
      req.session = session;
      req.body = { text: 'hello' };

      await createPost(req, res);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'Not authenticated with Bluesky',
      });
      expect(blueskyService.createPost).not.toHaveBeenCalled();
    });

    it.each([
      ['no text', {}],
      ['empty text', { text: '' }],
      ['whitespace-only text', { text: '   ' }],
    ])('returns 400 with %s and no image', async (_label, body) => {
      req.body = body;

      await createPost(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'Either text or image is required for a post',
      });
      expect(blueskyService.createPost).not.toHaveBeenCalled();
    });

    it('creates a text-only post with trimmed text', async () => {
      req.body = { text: '  hello world  ' };
      blueskyService.createPost.mockResolvedValue({ uri: 'at://post/1', cid: 'cid1' });

      await createPost(req, res);

      expect(blueskyService.createPost).toHaveBeenCalledWith(
        'access-jwt',
        'did:plc:abc123',
        'hello world',
        null,
      );
      expect(res.json).toHaveBeenCalledWith({ success: true, uri: 'at://post/1', cid: 'cid1' });
    });

    it('creates an image-only post with empty text', async () => {
      const buffer = Buffer.from('image-bytes');
      req.file = { buffer, mimetype: 'image/png', originalname: 'pic.png' };
      blueskyService.createPost.mockResolvedValue({ uri: 'at://post/2' });

      await createPost(req, res);

      expect(blueskyService.createPost).toHaveBeenCalledWith('access-jwt', 'did:plc:abc123', '', {
        data: buffer,
        type: 'image/png',
        name: 'pic.png',
      });
      expect(res.json).toHaveBeenCalledWith({ success: true, uri: 'at://post/2' });
    });

    it('creates a post with both text and image', async () => {
      const buffer = Buffer.from('image-bytes');
      req.body = { text: 'caption' };
      req.file = { buffer, mimetype: 'image/jpeg', originalname: 'pic.jpg' };
      blueskyService.createPost.mockResolvedValue({ uri: 'at://post/3' });

      await createPost(req, res);

      expect(blueskyService.createPost).toHaveBeenCalledWith(
        'access-jwt',
        'did:plc:abc123',
        'caption',
        { data: buffer, type: 'image/jpeg', name: 'pic.jpg' },
      );
      expect(res.json).toHaveBeenCalledWith({ success: true, uri: 'at://post/3' });
    });

    it('returns 500 with the service error message', async () => {
      req.body = { text: 'hello' };
      blueskyService.createPost.mockRejectedValue(new Error('Upload failed'));

      await createPost(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Upload failed' });
    });

    it('returns 500 with a default message when the error has none', async () => {
      req.body = { text: 'hello' };
      blueskyService.createPost.mockRejectedValue(new Error());

      await createPost(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Failed to create post' });
    });
  });

  describe('getPosts', () => {
    beforeEach(() => {
      req.session = makeSession(authedBluesky());
    });

    it.each(unauthenticatedSessions)('returns 401 with %s', async (_label, session) => {
      req.session = session;

      await getPosts(req, res);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'Not authenticated with Bluesky',
      });
      expect(blueskyService.getPosts).not.toHaveBeenCalled();
    });

    it('returns the posts from the service', async () => {
      const posts = [{ uri: 'at://post/1' }, { uri: 'at://post/2' }];
      blueskyService.getPosts.mockResolvedValue({ posts, cursor: 'next' });

      await getPosts(req, res);

      expect(blueskyService.getPosts).toHaveBeenCalledWith('access-jwt', 'did:plc:abc123');
      expect(res.json).toHaveBeenCalledWith({ success: true, posts, cursor: 'next' });
    });

    it('returns 500 with the service error message', async () => {
      blueskyService.getPosts.mockRejectedValue(new Error('Feed unavailable'));

      await getPosts(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Feed unavailable' });
    });

    it('returns 500 with a default message when the error has none', async () => {
      blueskyService.getPosts.mockRejectedValue(new Error());

      await getPosts(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Failed to get posts' });
    });
  });

  describe('deletePost', () => {
    beforeEach(() => {
      req.session = makeSession(authedBluesky());
      req.params = { uri: 'at://did:plc:abc123/app.bsky.feed.post/xyz' };
    });

    it.each(unauthenticatedSessions)('returns 401 with %s', async (_label, session) => {
      req.session = session;

      await deletePost(req, res);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'Not authenticated with Bluesky',
      });
      expect(blueskyService.deletePost).not.toHaveBeenCalled();
    });

    it('returns 400 when the uri is missing', async () => {
      req.params = {};

      await deletePost(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Post URI is required' });
      expect(blueskyService.deletePost).not.toHaveBeenCalled();
    });

    it('deletes the post', async () => {
      blueskyService.deletePost.mockResolvedValue();

      await deletePost(req, res);

      expect(blueskyService.deletePost).toHaveBeenCalledWith(
        'access-jwt',
        'did:plc:abc123',
        'at://did:plc:abc123/app.bsky.feed.post/xyz',
      );
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        message: 'Post deleted successfully',
      });
    });

    it('returns 500 with the service error message', async () => {
      blueskyService.deletePost.mockRejectedValue(new Error('Record not found'));

      await deletePost(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Record not found' });
    });

    it('returns 500 with a default message when the error has none', async () => {
      blueskyService.deletePost.mockRejectedValue(new Error());

      await deletePost(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Failed to delete post' });
    });
  });

  describe('checkSession', () => {
    let consoleErrorSpy;

    beforeEach(() => {
      consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      consoleErrorSpy.mockRestore();
    });

    it('reports not connected when there is no bluesky session', async () => {
      await checkSession(req, res);

      expect(res.json).toHaveBeenCalledWith({ success: true, isConnected: false });
      expect(blueskyService.refreshSession).not.toHaveBeenCalled();
    });

    it('reports connected without refreshing when login was under an hour ago', async () => {
      req.session = makeSession({
        ...authedBluesky(),
        loginTime: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
      });

      await checkSession(req, res);

      expect(blueskyService.refreshSession).not.toHaveBeenCalled();
      expect(req.session.save).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        isConnected: true,
        handle: 'user.bsky.social',
      });
    });

    it('refreshes and saves the session when login was an hour or more ago', async () => {
      const oldLoginTime = new Date(Date.now() - 2 * HOUR_MS).toISOString();
      req.session = makeSession({ ...authedBluesky(), loginTime: oldLoginTime });
      blueskyService.refreshSession.mockResolvedValue({
        accessJwt: 'new-access-jwt',
        refreshJwt: 'new-refresh-jwt',
      });

      await checkSession(req, res);

      expect(blueskyService.refreshSession).toHaveBeenCalledWith('refresh-jwt');
      expect(req.session.bluesky).toEqual({
        accessJwt: 'new-access-jwt',
        refreshJwt: 'new-refresh-jwt',
        did: 'did:plc:abc123',
        handle: 'user.bsky.social',
        loginTime: expect.stringMatching(ISO_REGEX),
      });
      expect(new Date(req.session.bluesky.loginTime).getTime()).toBeGreaterThan(
        new Date(oldLoginTime).getTime(),
      );
      expect(req.session.save).toHaveBeenCalledTimes(1);
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        isConnected: true,
        handle: 'user.bsky.social',
      });
    });

    it('reports not connected when the refresh fails', async () => {
      req.session = makeSession({
        ...authedBluesky(),
        loginTime: new Date(Date.now() - 2 * HOUR_MS).toISOString(),
      });
      blueskyService.refreshSession.mockRejectedValue(new Error('Token expired'));

      await checkSession(req, res);

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        '[Bluesky] Session refresh failed:',
        'Token expired',
      );
      expect(req.session.save).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith({ success: true, isConnected: false });
    });

    it('reports not connected when saving the refreshed session fails', async () => {
      req.session = makeSession({
        ...authedBluesky(),
        loginTime: new Date(Date.now() - 2 * HOUR_MS).toISOString(),
      });
      req.session.save.mockImplementation((cb) => cb(new Error('store down')));
      blueskyService.refreshSession.mockResolvedValue({
        accessJwt: 'new-access-jwt',
        refreshJwt: 'new-refresh-jwt',
      });

      await checkSession(req, res);

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        '[Bluesky] Session refresh failed:',
        'store down',
      );
      expect(res.json).toHaveBeenCalledWith({ success: true, isConnected: false });
    });

    // Documents current behaviour: an invalid loginTime yields NaN hours, so no refresh happens.
    it('reports connected without refreshing when loginTime is missing', async () => {
      const { loginTime: _loginTime, ...withoutLoginTime } = authedBluesky();
      req.session = makeSession(withoutLoginTime);

      await checkSession(req, res);

      expect(blueskyService.refreshSession).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        isConnected: true,
        handle: 'user.bsky.social',
      });
    });

    // Documents current behaviour: unlike the other handlers, a missing session is not guarded.
    it('returns 500 when there is no session at all', async () => {
      req.session = undefined;

      await checkSession(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: expect.stringContaining('bluesky'),
      });
    });

    it('returns 500 with a default message when the error has none', async () => {
      Object.defineProperty(req, 'session', {
        get: () => {
          throw new Error();
        },
      });

      await checkSession(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Failed to check session' });
    });
  });
});
