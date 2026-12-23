jest.mock('../../models/instagramScheduledPost', () => ({
  find: jest.fn(),
  create: jest.fn(),
  findOneAndUpdate: jest.fn(),
  findOneAndDelete: jest.fn(),
}));

jest.mock('../../models/instagramPostHistory', () => ({
  find: jest.fn(),
  create: jest.fn(),
}));

jest.mock('../../models/metaToken', () => ({
  findOne: jest.fn(),
}));

jest.mock('../../services/instagramServices', () => ({
  publishInstagramPost: jest.fn(),
}));

jest.mock('../../services/saveMediaCloudinary', () => ({
  saveBase64Media: jest.fn(),
}));

const InstagramScheduledPost = require('../../models/instagramScheduledPost');
const InstagramPostHistory = require('../../models/instagramPostHistory');
const MetaToken = require('../../models/metaToken');
const { publishInstagramPost } = require('../../services/instagramServices');
const {
  createPost,
  schedulePost,
  getScheduledPosts,
  deleteScheduledPost,
  getHistory,
  retryScheduledPost,
} = require('../instagramController');
const { saveBase64Media } = require('../../services/saveMediaCloudinary');

// ─── test utilities ─────────────────────────────────────────────────────────

function futureDate() {
  return new Date(Date.now() + 60 * 60 * 1000).toISOString();
}

// ─── Test helpers ──────────────────────────────────────────────────────────

const VALID_USER_ID = '507f1f77bcf86cd799439011';
const VALID_POST_ID = '507f1f77bcf86cd799439012';

const VALID_MEDIA_BASE64 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function buildReq({ body = {}, params = {}, query = {}, requestorId = VALID_USER_ID } = {}) {
  return {
    body: {
      ...body,
      requestor: requestorId === undefined ? undefined : { requestorId },
    },
    params,
    query,
  };
}

function buildRes() {
  const res = {};
  res.status = jest.fn().mockReturnThis();
  res.json = jest.fn();
  return res;
}

const ORIGINAL_ENV = process.env;

beforeEach(() => {
  jest.clearAllMocks();
  process.env = {
    ...ORIGINAL_ENV,
    INSTAGRAM_ACCOUNT_ID: 'ig-account-123',
  };
  saveBase64Media.mockResolvedValue({
    mediaUrl: 'https://res.cloudinary.com/test/image/upload/instagram-autoposter/test-image.png',
    mediaType: 'IMAGE',
  });
});

afterEach(() => {
  process.env = ORIGINAL_ENV;
  jest.restoreAllMocks();
});

// ─── createPost ─────────────────────────────────────────────────────────────

describe('createPost', () => {
  test('returns 401 when req.body.requestor is undefined', async () => {
    const req = buildReq();
    req.body.requestor = undefined;
    const res = buildRes();
    await createPost(req, res);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({ detail: 'Not authenticated' });
  });

  test('returns 401 when requestorId is not a valid ObjectId', async () => {
    const req = buildReq({ requestorId: 'not-an-object-id' });
    const res = buildRes();

    await createPost(req, res);

    expect(res.status).toHaveBeenCalledWith(401);
  });

  test('returns 400 when caption is missing', async () => {
    const req = buildReq({ body: { media: { base64: VALID_MEDIA_BASE64 } } });
    const res = buildRes();

    await createPost(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Caption is required.' });
  });

  test('returns 400 when caption is only whitespace', async () => {
    const req = buildReq({ body: { caption: '   ', media: { base64: VALID_MEDIA_BASE64 } } });
    const res = buildRes();

    await createPost(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
  });

  test('returns 400 when media is missing', async () => {
    const req = buildReq({ body: { caption: 'Hello world' } });
    const res = buildRes();

    await createPost(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Media is required.' });
  });

  test('returns 500 when Instagram token is missing or expired', async () => {
    MetaToken.findOne.mockResolvedValue(null);
    const req = buildReq({
      body: { caption: 'Hello world', media: { base64: VALID_MEDIA_BASE64 } },
    });
    const res = buildRes();

    await createPost(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      error: 'Instagram access token is missing or expired. Refresh required.',
    });
  });

  test.each([undefined, 'invalid', new Date(0)])(
    'rejects unusable token expiry %s before uploading',
    async (expiresAt) => {
      MetaToken.findOne.mockResolvedValue({ accessToken: 'test-token', expiresAt });
      const req = buildReq({ body: { caption: 'Hello', media: { base64: VALID_MEDIA_BASE64 } } });
      const res = buildRes();
      await createPost(req, res);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(saveBase64Media).not.toHaveBeenCalled();
    },
  );

  test('returns 500 when Instagram token is expired', async () => {
    MetaToken.findOne.mockResolvedValue({
      accessToken: 'expired-token',
      expiresAt: new Date(Date.now() - 1000),
    });
    const req = buildReq({
      body: { caption: 'Hello world', media: { base64: VALID_MEDIA_BASE64 } },
    });
    const res = buildRes();

    await createPost(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
  });

  test('returns 500 when media base64 data is malformed', async () => {
    MetaToken.findOne.mockResolvedValue({
      accessToken: 'valid-token',
      expiresAt: new Date(Date.now() + 100000),
    });
    saveBase64Media.mockRejectedValue(new Error('Invalid media data.'));
    const req = buildReq({
      body: { caption: 'Hello world', media: { base64: 'not-a-real-data-url' } },
    });
    const res = buildRes();
    await createPost(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'Invalid media data.' });
  });

  test('returns 500 with the Graph API error message when publishing fails', async () => {
    MetaToken.findOne.mockResolvedValue({
      accessToken: 'valid-token',
      expiresAt: new Date(Date.now() + 100000),
    });
    publishInstagramPost.mockRejectedValue({
      response: { data: { error: { message: 'Invalid OAuth access token.' } } },
    });
    const req = buildReq({
      body: { caption: 'Hello world', media: { base64: VALID_MEDIA_BASE64 } },
    });
    const res = buildRes();

    await createPost(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'Invalid OAuth access token.' });
  });

  test('returns 500 with err.message when publishing fails without a Graph API response body', async () => {
    MetaToken.findOne.mockResolvedValue({
      accessToken: 'valid-token',
      expiresAt: new Date(Date.now() + 100000),
    });
    publishInstagramPost.mockRejectedValue(new Error('Network timeout'));
    const req = buildReq({
      body: { caption: 'Hello world', media: { base64: VALID_MEDIA_BASE64 } },
    });
    const res = buildRes();

    await createPost(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'Network timeout' });
  });

  test('publishes successfully, writes media to disk, records history, and returns 200', async () => {
    MetaToken.findOne.mockResolvedValue({
      accessToken: 'valid-token',
      expiresAt: new Date(Date.now() + 100000),
    });
    publishInstagramPost.mockResolvedValue({
      creationId: 'creation-1',
      instagramMediaId: 'media-1',
      permalink: 'https://instagram.com/p/abc123',
    });
    InstagramPostHistory.create.mockResolvedValue({ _id: 'history-1' });

    const req = buildReq({
      body: {
        caption: '  Hello world  ',
        media: { base64: VALID_MEDIA_BASE64 },
      },
    });
    const res = buildRes();

    await createPost(req, res);
    expect(saveBase64Media).toHaveBeenCalledWith({
      base64: VALID_MEDIA_BASE64,
    });

    expect(publishInstagramPost).toHaveBeenCalledWith({
      instagramAccountId: 'ig-account-123',
      accessToken: 'valid-token',
      caption: 'Hello world',
      mediaUrl: 'https://res.cloudinary.com/test/image/upload/instagram-autoposter/test-image.png',
      mediaType: 'IMAGE',
    });

    expect(InstagramPostHistory.create).toHaveBeenCalledWith(
      expect.objectContaining({
        caption: 'Hello world',
        mediaType: 'IMAGE',
        instagramMediaId: 'media-1',
        permalink: 'https://instagram.com/p/abc123',
        status: 'published',
      }),
    );

    const historyArg = InstagramPostHistory.create.mock.calls[0][0];
    expect(historyArg.userId).toBeDefined();
    expect(historyArg.userId.toString()).toBe(VALID_USER_ID);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      creationId: 'creation-1',
      instagramMediaId: 'media-1',
      permalink: 'https://instagram.com/p/abc123',
    });
  });

  test('classifies video media correctly', async () => {
    MetaToken.findOne.mockResolvedValue({
      accessToken: 'valid-token',
      expiresAt: new Date(Date.now() + 100000),
    });
    publishInstagramPost.mockResolvedValue({
      creationId: 'creation-2',
      instagramMediaId: 'media-2',
      permalink: null,
    });
    InstagramPostHistory.create.mockResolvedValue({ _id: 'history-2' });

    const videoBase64 = 'data:video/mp4;base64,AAAA';
    const req = buildReq({ body: { caption: 'A clip', media: { base64: videoBase64 } } });
    const res = buildRes();

    await createPost(req, res);

    saveBase64Media.mockResolvedValue({
      mediaUrl: 'https://res.cloudinary.com/test/video/upload/instagram-autoposter/test-video.mp4',
      mediaType: 'VIDEO',
    });
    expect(res.status).toHaveBeenCalledWith(200);
  });
});

// ─── schedulePost ───────────────────────────────────────────────────────────

describe('schedulePost', () => {
  test('returns 401 when req.body.requestor is undefined', async () => {
    const req = buildReq();
    req.body.requestor = undefined;
    const res = buildRes();

    await schedulePost(req, res);

    expect(res.status).toHaveBeenCalledWith(401);
  });

  test('returns 401 when requestorId is not a valid ObjectId', async () => {
    const req = buildReq({ requestorId: 'not-an-object-id' });
    const res = buildRes();

    await schedulePost(req, res);

    expect(res.status).toHaveBeenCalledWith(401);
  });

  test('returns 400 when caption is missing', async () => {
    const req = buildReq({
      body: { media: { base64: VALID_MEDIA_BASE64 }, scheduledTime: futureDate() },
    });
    const res = buildRes();

    await schedulePost(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Caption is required.' });
  });

  test('returns 400 when media is missing', async () => {
    const req = buildReq({ body: { caption: 'Hello', scheduledTime: futureDate() } });
    const res = buildRes();

    await schedulePost(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Media is required.' });
  });

  test('returns 400 when scheduledTime is missing', async () => {
    const req = buildReq({ body: { caption: 'Hello', media: { base64: VALID_MEDIA_BASE64 } } });
    const res = buildRes();

    await schedulePost(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Scheduled time is required.' });
  });

  test('returns 400 when scheduledTime is not a valid date', async () => {
    const req = buildReq({
      body: {
        caption: 'Hello',
        media: { base64: VALID_MEDIA_BASE64 },
        scheduledTime: 'not-a-date',
      },
    });
    const res = buildRes();

    await schedulePost(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Scheduled time must be in the future.' });
  });

  test('returns 400 when scheduledTime is in the past', async () => {
    const req = buildReq({
      body: {
        caption: 'Hello',
        media: { base64: VALID_MEDIA_BASE64 },
        scheduledTime: new Date(Date.now() - 100000).toISOString(),
      },
    });
    const res = buildRes();

    await schedulePost(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Scheduled time must be in the future.' });
  });

  test('returns 500 when media is malformed', async () => {
    saveBase64Media.mockRejectedValue(new Error('Invalid media data.'));
    const req = buildReq({
      body: { caption: 'Hello', media: { base64: 'garbage' }, scheduledTime: futureDate() },
    });
    const res = buildRes();
    await schedulePost(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'Invalid media data.' });
  });

  test('creates a scheduled post and returns 201 on success', async () => {
    const scheduledTime = futureDate();
    InstagramScheduledPost.create.mockResolvedValue({
      _id: VALID_POST_ID,
      userId: VALID_USER_ID,
      caption: 'Hello',
      status: 'scheduled',
    });

    const req = buildReq({
      body: {
        caption: '  Hello  ',
        media: { base64: VALID_MEDIA_BASE64 },
        scheduledTime,
      },
    });
    const res = buildRes();

    await schedulePost(req, res);

    expect(InstagramScheduledPost.create).toHaveBeenCalledWith(
      expect.objectContaining({
        caption: 'Hello',
        mediaType: 'IMAGE',
        status: 'scheduled',
      }),
    );

    const historyArg = InstagramScheduledPost.create.mock.calls[0][0];
    expect(historyArg.userId).toBeDefined();
    expect(historyArg.userId.toString()).toBe(VALID_USER_ID);

    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: 'Post scheduled.' }));
  });

  test('returns 500 when InstagramScheduledPost.create throws', async () => {
    InstagramScheduledPost.create.mockRejectedValue(new Error('DB write failed'));
    const req = buildReq({
      body: {
        caption: 'Hello',
        media: { base64: VALID_MEDIA_BASE64 },
        scheduledTime: futureDate(),
      },
    });
    const res = buildRes();

    await schedulePost(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'DB write failed' });
  });
});

// ─── getScheduledPosts ──────────────────────────────────────────────────────

describe('getScheduledPosts', () => {
  test('returns 401 when req.body.requestor is undefined', async () => {
    const req = buildReq();
    req.body.requestor = undefined;
    const res = buildRes();

    await getScheduledPosts(req, res);

    expect(res.status).toHaveBeenCalledWith(401);
  });

  test('returns 401 when requestorId is not a valid ObjectId', async () => {
    const req = buildReq({ requestorId: 'not-an-object-id' });
    const res = buildRes();

    await getScheduledPosts(req, res);

    expect(res.status).toHaveBeenCalledWith(401);
  });

  test('queries with the correct filter and returns 200', async () => {
    const lean = jest.fn().mockResolvedValue([{ _id: VALID_POST_ID, status: 'scheduled' }]);
    const sort = jest.fn().mockReturnValue({ lean });
    InstagramScheduledPost.find.mockReturnValue({ sort });

    const req = buildReq();
    const res = buildRes();

    await getScheduledPosts(req, res);
    const findArg = InstagramScheduledPost.find.mock.calls[0][0];

    expect(findArg).toEqual(
      expect.objectContaining({
        status: { $in: ['scheduled', 'publishing', 'failed', 'review'] },
      }),
    );

    expect(findArg.userId.toString()).toBe(VALID_USER_ID);

    expect(sort).toHaveBeenCalledWith({ scheduledTime: 1 });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith([{ _id: VALID_POST_ID, status: 'scheduled' }]);
  });

  test('returns 500 when the query throws', async () => {
    InstagramScheduledPost.find.mockImplementation(() => {
      throw new Error('DB unavailable');
    });
    const req = buildReq();
    const res = buildRes();

    await getScheduledPosts(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'DB unavailable' });
  });
});

// ─── deleteScheduledPost ────────────────────────────────────────────────────

describe('deleteScheduledPost', () => {
  test('returns 401 when req.body.requestor is undefined', async () => {
    const req = buildReq();
    req.body.requestor = undefined;
    req.body.params = { id: VALID_POST_ID };
    const res = buildRes();

    await deleteScheduledPost(req, res);

    expect(res.status).toHaveBeenCalledWith(401);
  });

  test('returns 401 when requestorId is not a valid ObjectId', async () => {
    const req = buildReq({ requestorId: 'not-an-object-id', params: { id: VALID_POST_ID } });
    const res = buildRes();

    await deleteScheduledPost(req, res);

    expect(res.status).toHaveBeenCalledWith(401);
  });

  test('returns 404 when the post does not exist or belongs to another user', async () => {
    InstagramScheduledPost.findOneAndDelete.mockResolvedValue(null);
    const req = buildReq({ params: { id: VALID_POST_ID } });
    const res = buildRes();

    await deleteScheduledPost(req, res);

    const deleteArg = InstagramScheduledPost.findOneAndDelete.mock.calls[0][0];
    expect(deleteArg._id).toBe(VALID_POST_ID);
    expect(deleteArg.userId.toString()).toBe(VALID_USER_ID);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ error: 'Scheduled post not found.' });
  });

  test('returns 200 when the post is deleted', async () => {
    InstagramScheduledPost.findOneAndDelete.mockResolvedValue({ _id: VALID_POST_ID });
    const req = buildReq({ params: { id: VALID_POST_ID } });
    const res = buildRes();

    await deleteScheduledPost(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ message: 'Deleted.' });
  });

  test('returns 500 when the query throws', async () => {
    InstagramScheduledPost.findOneAndDelete.mockRejectedValue(new Error('DB error'));
    const req = buildReq({ params: { id: VALID_POST_ID } });
    const res = buildRes();

    await deleteScheduledPost(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'DB error' });
  });
});

// ─── getHistory ─────────────────────────────────────────────────────────────

describe('getHistory', () => {
  test('returns 401 when req.body.requestor is undefined', async () => {
    const req = buildReq();
    req.body.requestor = undefined;
    const res = buildRes();

    await getHistory(req, res);

    expect(res.status).toHaveBeenCalledWith(401);
  });

  test('returns 401 when requestorId is not a valid ObjectId', async () => {
    const req = buildReq({ requestorId: 'not-an-object-id' });
    const res = buildRes();

    await getHistory(req, res);

    expect(res.status).toHaveBeenCalledWith(401);
  });

  test('defaults to a limit of 20 when none is provided', async () => {
    const lean = jest.fn().mockResolvedValue([]);
    const limitFn = jest.fn().mockReturnValue({ lean });
    const sort = jest.fn().mockReturnValue({ limit: limitFn });
    InstagramPostHistory.find.mockReturnValue({ sort });

    const req = buildReq();
    const res = buildRes();

    await getHistory(req, res);

    const findArg = InstagramPostHistory.find.mock.calls[0][0];
    expect(findArg.userId.toString()).toBe(VALID_USER_ID);
    expect(sort).toHaveBeenCalledWith({ postedAt: -1 });
    expect(limitFn).toHaveBeenCalledWith(20);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test('respects a custom limit under the cap', async () => {
    const lean = jest.fn().mockResolvedValue([]);
    const limitFn = jest.fn().mockReturnValue({ lean });
    const sort = jest.fn().mockReturnValue({ limit: limitFn });
    InstagramPostHistory.find.mockReturnValue({ sort });

    const req = buildReq({ query: { limit: '5' } });
    const res = buildRes();

    await getHistory(req, res);

    expect(limitFn).toHaveBeenCalledWith(5);
  });

  test('caps the limit at 100 when a larger value is requested', async () => {
    const lean = jest.fn().mockResolvedValue([]);
    const limitFn = jest.fn().mockReturnValue({ lean });
    const sort = jest.fn().mockReturnValue({ limit: limitFn });
    InstagramPostHistory.find.mockReturnValue({ sort });

    const req = buildReq({ query: { limit: '500' } });
    const res = buildRes();

    await getHistory(req, res);

    expect(limitFn).toHaveBeenCalledWith(100);
  });

  test('returns 500 when the query throws', async () => {
    InstagramPostHistory.find.mockImplementation(() => {
      throw new Error('DB unavailable');
    });
    const req = buildReq();
    const res = buildRes();

    await getHistory(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'DB unavailable' });
  });
});

// ─── retryScheduledPost ─────────────────────────────────────────────────────

describe('retryScheduledPost', () => {
  test('returns 401 when req.body.requestor is undefined', async () => {
    const req = buildReq();
    req.body.requestor = undefined;
    req.body.params = { id: VALID_POST_ID };
    const res = buildRes();

    await retryScheduledPost(req, res);

    expect(res.status).toHaveBeenCalledWith(401);
  });

  test('returns 401 when requestorId is not a valid ObjectId', async () => {
    const req = buildReq({ requestorId: 'not-an-object-id', params: { id: VALID_POST_ID } });
    const res = buildRes();

    await retryScheduledPost(req, res);

    expect(res.status).toHaveBeenCalledWith(401);
  });

  test('returns 404 when the post does not exist or belongs to another user', async () => {
    InstagramScheduledPost.findOneAndUpdate.mockResolvedValue(null);
    const req = buildReq({ params: { id: VALID_POST_ID } });
    const res = buildRes();

    await retryScheduledPost(req, res);

    const findArg = InstagramScheduledPost.findOneAndUpdate.mock.calls[0][0];
    expect(findArg._id).toBe(VALID_POST_ID);
    expect(findArg.userId.toString()).toBe(VALID_USER_ID);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ error: 'Scheduled post not found.' });
  });

  test('resets status to scheduled, clears lastError, saves, and returns 200', async () => {
    const post = { status: 'scheduled', lastError: null };
    InstagramScheduledPost.findOneAndUpdate.mockResolvedValue(post);

    const req = buildReq({ params: { id: VALID_POST_ID } });
    const res = buildRes();

    await retryScheduledPost(req, res);

    expect(post.status).toBe('scheduled');
    expect(post.lastError).toBeNull();
    expect(InstagramScheduledPost.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed', attempts: { $lt: 3 }, _id: VALID_POST_ID }),
      { $set: { status: 'scheduled', lastError: null } },
      { new: true },
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ message: 'Post re-queued.', post });
  });

  test('returns 500 when the retry update fails', async () => {
    InstagramScheduledPost.findOneAndUpdate.mockRejectedValue(new Error('DB write failed'));

    const req = buildReq({ params: { id: VALID_POST_ID } });
    const res = buildRes();

    await retryScheduledPost(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'DB write failed' });
  });
});

test.each([null, { _id: VALID_POST_ID }])(
  'edit keeps the original media and never deletes the post (%j)',
  async (updated) => {
    InstagramScheduledPost.findOneAndUpdate.mockResolvedValue(updated);
    const req = buildReq({
      params: { id: VALID_POST_ID },
      body: {
        caption: 'edited',
        scheduledTime: futureDate(),
        existingMediaUrl: 'https://example.org/ignore.jpg',
      },
    });
    const res = buildRes();
    await schedulePost(req, res);
    expect(res.status).toHaveBeenCalledWith(updated ? 200 : 404);
    const [filter, update] = InstagramScheduledPost.findOneAndUpdate.mock.calls[0];
    expect(filter.userId.toString()).toBe(VALID_USER_ID);
    expect(filter.status.$in).toEqual(['scheduled', 'failed']);
    expect(update.$set).not.toHaveProperty('mediaUrl');
    expect(InstagramScheduledPost.findOneAndDelete).not.toHaveBeenCalled();
    expect(InstagramScheduledPost.create).not.toHaveBeenCalled();
  },
);

test('returns success when history persistence fails after immediate publication', async () => {
  MetaToken.findOne.mockResolvedValue({
    accessToken: 'valid-token',
    expiresAt: new Date(Date.now() + 60000),
  });
  publishInstagramPost.mockResolvedValueOnce({ instagramMediaId: 'published' });
  InstagramPostHistory.create.mockRejectedValueOnce(new Error('history unavailable'));
  const res = buildRes();
  await createPost(
    buildReq({ body: { caption: 'caption', media: { base64: VALID_MEDIA_BASE64 } } }),
    res,
  );
  expect(res.status).toHaveBeenCalledWith(200);
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ instagramMediaId: 'published' }));
});

test('does not upload replacement media for an invalid schedule ID', async () => {
  const req = buildReq({
    params: { id: 'bad' },
    body: { caption: 'edited', media: { base64: VALID_MEDIA_BASE64 }, scheduledTime: futureDate() },
  });
  const res = buildRes();
  await schedulePost(req, res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(saveBase64Media).not.toHaveBeenCalled();
});

test('applies the replacement media URL and type to the same scheduled post', async () => {
  InstagramScheduledPost.findOneAndUpdate.mockResolvedValueOnce({ _id: VALID_POST_ID });
  saveBase64Media.mockResolvedValueOnce({
    mediaUrl: 'https://example.org/new.mp4',
    mediaType: 'VIDEO',
  });
  const req = buildReq({
    params: { id: VALID_POST_ID },
    body: {
      caption: 'edited',
      media: { base64: 'data:video/mp4;base64,YWJj' },
      scheduledTime: futureDate(),
    },
  });
  const res = buildRes();
  await schedulePost(req, res);
  expect(res.status).toHaveBeenCalledWith(200);
  const [filter, update] = InstagramScheduledPost.findOneAndUpdate.mock.calls[0];
  expect(filter._id).toBe(VALID_POST_ID);
  expect(update.$set).toMatchObject({
    mediaUrl: 'https://example.org/new.mp4',
    mediaType: 'VIDEO',
  });
});

test.each([createPost, schedulePost])(
  'rejects an oversized caption before uploading media',
  async (handler) => {
    const res = buildRes();
    await handler(
      buildReq({ body: { caption: 'a'.repeat(2201), media: { base64: VALID_MEDIA_BASE64 } } }),
      res,
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(saveBase64Media).not.toHaveBeenCalled();
  },
);

test('warns against reposting if the immediate publication outcome is unknown', async () => {
  MetaToken.findOne.mockResolvedValue({
    accessToken: 'valid-token',
    expiresAt: new Date(Date.now() + 60000),
  });
  publishInstagramPost.mockRejectedValueOnce(
    Object.assign(new Error('timeout'), { uncertainCreationId: 'container' }),
  );
  const res = buildRes();
  await createPost(
    buildReq({ body: { caption: 'caption', media: { base64: VALID_MEDIA_BASE64 } } }),
    res,
  );
  expect(res.status).toHaveBeenCalledWith(502);
  expect(res.json).toHaveBeenCalledWith({
    error: expect.stringMatching(/Check Instagram before reposting/),
  });
});
