jest.mock('axios');
jest.mock('node-schedule', () => ({
  scheduleJob: jest.fn(),
}));
jest.mock('../models/imgurPosts');
jest.mock('../startup/logger', () => ({
  logInfo: jest.fn(),
  logException: jest.fn(),
}));

const axios = require('axios');
const mongoose = require('mongoose');
const schedule = require('node-schedule');
const ImgurPost = require('../models/imgurPosts');
const imgurPostController = require('./imgurPostController');

const TEST_USER_ID = '507f1f77bcf86cd799439011';
const TEST_POST_ID = '507f1f77bcf86cd799439012';

const originalClientId = process.env.IMGUR_CLIENT_ID;
const originalClientSecret = process.env.IMGUR_CLIENT_SECRET;
const originalAccessToken = process.env.IMGUR_ACCESS_TOKEN;

const makeRes = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
});

const makeAuthUser = (requestorId = TEST_USER_ID) => ({
  requestorId,
  role: 'Owner',
});

describe('imgurPostController', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    imgurPostController.clearScheduledJobs();
    process.env.IMGUR_CLIENT_ID = 'test-client-id';
    process.env.IMGUR_ACCESS_TOKEN = 'test-access-token';
    delete process.env.IMGUR_CLIENT_SECRET;

    schedule.scheduleJob.mockReturnValue({
      cancel: jest.fn(),
    });
  });

  afterAll(() => {
    if (originalClientId === undefined) {
      delete process.env.IMGUR_CLIENT_ID;
    } else {
      process.env.IMGUR_CLIENT_ID = originalClientId;
    }
    if (originalClientSecret === undefined) {
      delete process.env.IMGUR_CLIENT_SECRET;
    } else {
      process.env.IMGUR_CLIENT_SECRET = originalClientSecret;
    }
    if (originalAccessToken === undefined) {
      delete process.env.IMGUR_ACCESS_TOKEN;
    } else {
      process.env.IMGUR_ACCESS_TOKEN = originalAccessToken;
    }
  });

  describe('postToImgur', () => {
    test('returns 401 when verified requestor is missing (ignoring forged body.userId)', async () => {
      const controller = imgurPostController();
      const req = {
        body: { title: 'Test Album', userId: TEST_USER_ID },
        files: [],
      };
      const res = makeRes();

      await controller.postToImgur(req, res);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Authentication required' }),
      );
    });

    test('returns 400 when verified requestorId is not a valid ObjectId', async () => {
      const controller = imgurPostController();
      const req = {
        user: { requestorId: 'not-an-object-id', role: 'Owner' },
        body: { title: 'Test Album' },
        files: [],
      };
      const res = makeRes();

      await controller.postToImgur(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Invalid user ID format' }),
      );
    });

    test('returns 400 when title is missing', async () => {
      const controller = imgurPostController();
      const req = {
        user: makeAuthUser(),
        body: {},
        files: [],
      };
      const res = makeRes();

      await controller.postToImgur(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Title is required' }),
      );
    });

    test('returns 400 when scheduleTime is invalid', async () => {
      const controller = imgurPostController();
      const req = {
        user: makeAuthUser(),
        body: {
          title: 'Test Album',
          scheduleTime: 'invalid-date',
        },
        files: [],
      };
      const res = makeRes();

      await controller.postToImgur(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Schedule time is invalid' }),
      );
    });

    test('returns 400 when scheduleTime is in the past', async () => {
      const controller = imgurPostController();
      const pastDate = new Date(Date.now() - 60000).toISOString();
      const req = {
        user: makeAuthUser(),
        body: {
          title: 'Test Album',
          scheduleTime: pastDate,
        },
        files: [],
      };
      const res = makeRes();

      await controller.postToImgur(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Schedule time must be in the future' }),
      );
    });

    test('schedules post using req.body.requestor fallback when scheduleTime is in the future', async () => {
      const controller = imgurPostController();
      const futureDate = new Date(Date.now() + 3600000).toISOString();
      const mockPostRecord = {
        _id: TEST_POST_ID,
        title: 'Test Album',
      };

      ImgurPost.create.mockResolvedValue(mockPostRecord);

      const req = {
        body: {
          requestor: makeAuthUser(),
          title: 'Test Album',
          description: 'Test Description',
          scheduleTime: futureDate,
        },
        files: [],
      };
      const res = makeRes();

      await controller.postToImgur(req, res);

      expect(ImgurPost.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: expect.any(mongoose.Types.ObjectId),
          title: 'Test Album',
          description: 'Test Description',
          status: 'pending',
        }),
      );
      expect(schedule.scheduleJob).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: 'Post scheduled successfully',
        }),
      );
    });

    test('posts immediately when no scheduleTime is provided (including Client-ID auth header fallback)', async () => {
      delete process.env.IMGUR_ACCESS_TOKEN;
      const controller = imgurPostController();
      const mockPostRecord = {
        _id: TEST_POST_ID,
        title: 'Test Album',
      };

      axios.post.mockResolvedValueOnce({ data: { success: true, data: { id: 'album123' } } });
      axios.post.mockResolvedValueOnce({ data: { success: true, data: { id: 'image123' } } });
      axios.post.mockResolvedValueOnce({ data: { success: true } });
      ImgurPost.create.mockResolvedValue(mockPostRecord);

      const req = {
        user: makeAuthUser(),
        body: {
          title: 'Test Album',
          description: 'Test Description',
        },
        files: [
          {
            originalname: 'test.jpg',
            mimetype: 'image/jpeg',
            size: 1024,
            buffer: Buffer.from('test-image-data'),
          },
        ],
      };
      const res = makeRes();

      await controller.postToImgur(req, res);

      expect(axios.post).toHaveBeenCalledTimes(3);
      expect(axios.post.mock.calls[0][2].headers.Authorization).toBe('Client-ID test-client-id');
      expect(ImgurPost.create).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'posted',
          albumId: 'album123',
          imgurUrl: 'https://imgur.com/a/album123',
        }),
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          albumId: 'album123',
          imgurUrl: 'https://imgur.com/a/album123',
        }),
      );
    });

    test('uses mock fallback when neither IMGUR_CLIENT_ID nor IMGUR_ACCESS_TOKEN is configured', async () => {
      delete process.env.IMGUR_CLIENT_ID;
      delete process.env.IMGUR_ACCESS_TOKEN;
      const controller = imgurPostController();
      ImgurPost.create.mockResolvedValue({ _id: TEST_POST_ID });
      const res = makeRes();

      await controller.postToImgur(
        {
          user: makeAuthUser(),
          body: { title: 'Mock Album' },
          files: [
            { originalname: 'a.png', mimetype: 'image/png', size: 5, buffer: Buffer.from('a') },
          ],
        },
        res,
      );

      expect(axios.post).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          albumId: expect.stringContaining('mock_album_'),
        }),
      );
    });

    test('returns 500 when Imgur returns an unsafe non-alphanumeric albumId', async () => {
      const controller = imgurPostController();
      axios.post
        .mockResolvedValueOnce({ data: { success: true, data: { id: '../unsafe' } } })
        .mockResolvedValueOnce({ data: { success: true, data: { id: 'image123' } } });
      const res = makeRes();

      await controller.postToImgur(
        {
          user: makeAuthUser(),
          body: { title: 'Test Album' },
          files: [
            { originalname: 'a.jpg', mimetype: 'image/jpeg', size: 5, buffer: Buffer.from('a') },
          ],
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(500);
      expect(ImgurPost.create).not.toHaveBeenCalled();
    });

    test('returns 500 when album creation, image upload, or album image addition fails', async () => {
      const controller = imgurPostController();

      axios.post.mockResolvedValueOnce({
        data: { success: false, data: { error: 'Album rejected' } },
      });
      const resAlbum = makeRes();
      await controller.postToImgur(
        { user: makeAuthUser(), body: { title: 'Test Album' }, files: [] },
        resAlbum,
      );
      expect(resAlbum.status).toHaveBeenCalledWith(500);

      axios.post
        .mockResolvedValueOnce({ data: { success: true, data: { id: 'album123' } } })
        .mockResolvedValueOnce({ data: { success: false, data: { error: 'Image rejected' } } });
      const resUpload = makeRes();
      await controller.postToImgur(
        {
          user: makeAuthUser(),
          body: { title: 'Test Album' },
          files: [
            { originalname: 'a.jpg', mimetype: 'image/jpeg', size: 10, buffer: Buffer.from('a') },
          ],
        },
        resUpload,
      );
      expect(resUpload.status).toHaveBeenCalledWith(500);

      axios.post
        .mockResolvedValueOnce({ data: { success: true, data: { id: 'album123' } } })
        .mockResolvedValueOnce({ data: { success: true, data: { id: 'image123' } } })
        .mockResolvedValueOnce({ data: { success: false, data: { error: 'Unable to add' } } });
      const resAdd = makeRes();
      await controller.postToImgur(
        {
          user: makeAuthUser(),
          body: { title: 'Test Album' },
          files: [
            { originalname: 'a.jpg', mimetype: 'image/jpeg', size: 10, buffer: Buffer.from('a') },
          ],
        },
        resAdd,
      );
      expect(resAdd.status).toHaveBeenCalledWith(500);
    });
  });

  describe('scheduled job execution and startup recovery (reloadPendingImgurPosts)', () => {
    const schedulePost = async (controller, postId = TEST_POST_ID) => {
      ImgurPost.create.mockResolvedValue({ _id: postId });
      await controller.postToImgur(
        {
          user: makeAuthUser(),
          body: {
            title: 'Scheduled Album',
            scheduleTime: new Date(Date.now() + 3600000).toISOString(),
          },
          files: [],
        },
        makeRes(),
      );
    };

    test('atomically claims a pending post and publishes it', async () => {
      const controller = imgurPostController();
      const postRecord = {
        _id: TEST_POST_ID,
        title: 'Scheduled Album',
        description: 'Scheduled description',
        images: [],
        userId: TEST_USER_ID,
        status: 'publishing',
        attempts: 1,
        save: jest.fn().mockResolvedValue({}),
      };
      ImgurPost.findOneAndUpdate.mockResolvedValue(postRecord);
      axios.post.mockResolvedValueOnce({
        data: { success: true, data: { id: 'scheduled-album' } },
      });
      await schedulePost(controller, TEST_POST_ID);

      await schedule.scheduleJob.mock.calls[0][1]();

      expect(ImgurPost.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: TEST_POST_ID, status: 'pending' },
        expect.objectContaining({
          $set: expect.objectContaining({ status: 'publishing' }),
          $inc: { attempts: 1 },
        }),
        { new: true },
      );
      expect(postRecord.status).toBe('posted');
      expect(postRecord.albumId).toBe('scheduled-album');
      expect(postRecord.remotePostId).toBe('scheduled-album');
      expect(postRecord.imgurUrl).toBe('https://imgur.com/a/scheduled-album');
      expect(postRecord.lockOwner).toBeNull();
      expect(postRecord.lockedUntil).toBeNull();
      expect(postRecord.save).toHaveBeenCalledTimes(1);
    });

    test('marks a post failed when scheduled publication throws', async () => {
      const controller = imgurPostController();
      const postRecord = {
        _id: TEST_POST_ID,
        title: 'Scheduled Album',
        description: '',
        images: [],
        userId: TEST_USER_ID,
        status: 'publishing',
        attempts: 1,
        lockOwner: 'worker',
        lockedUntil: new Date(),
        save: jest.fn().mockResolvedValue({}),
      };
      ImgurPost.findOneAndUpdate.mockResolvedValue(postRecord);
      axios.post.mockRejectedValueOnce(new Error('Imgur unavailable'));
      await schedulePost(controller, TEST_POST_ID);

      await schedule.scheduleJob.mock.calls[0][1]();

      expect(postRecord.status).toBe('failed');
      expect(postRecord.lastError).toContain('Imgur unavailable');
      expect(postRecord.lockOwner).toBeNull();
      expect(postRecord.lockedUntil).toBeNull();
      expect(postRecord.save).toHaveBeenCalledTimes(1);
    });

    test('skips safely when post was already claimed, published, or deleted', async () => {
      const controller = imgurPostController();
      await schedulePost(controller, TEST_POST_ID);
      ImgurPost.findOneAndUpdate.mockResolvedValue(null);

      await schedule.scheduleJob.mock.calls[0][1]();

      expect(axios.post).not.toHaveBeenCalled();
    });

    test('reloadPendingImgurPosts expires stale claims, executes overdue posts, and re-schedules future posts across restarts', async () => {
      const futurePostId = '507f1f77bcf86cd799439021';
      const overduePostId = '507f1f77bcf86cd799439022';
      const futureTime = new Date(Date.now() + 7200000);
      const overdueTime = new Date(Date.now() - 60000);
      const reloadedFutureJob = { cancel: jest.fn() };
      schedule.scheduleJob.mockReturnValueOnce(reloadedFutureJob);

      ImgurPost.updateMany.mockResolvedValue({ modifiedCount: 1 });
      ImgurPost.find.mockReturnValue({
        select: jest.fn().mockReturnValue({
          sort: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue([
              { _id: overduePostId, title: 'Overdue Post', scheduledTime: overdueTime },
              { _id: futurePostId, title: 'Future Post', scheduledTime: futureTime },
            ]),
          }),
        }),
      });

      const overdueRecord = {
        _id: overduePostId,
        title: 'Overdue Post',
        description: 'Missed during restart',
        images: [],
        status: 'publishing',
        save: jest.fn().mockResolvedValue({}),
      };
      ImgurPost.findOneAndUpdate.mockResolvedValueOnce(overdueRecord);
      axios.post.mockResolvedValueOnce({
        data: { success: true, data: { id: 'overdue-album' } },
      });

      const summary = await imgurPostController.reloadPendingImgurPosts();

      expect(summary).toEqual({ rescheduledCount: 1, executedOverdueCount: 1 });
      expect(ImgurPost.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'publishing' }),
        expect.objectContaining({
          $set: expect.objectContaining({ status: 'failed' }),
        }),
      );
      expect(overdueRecord.status).toBe('posted');
      expect(overdueRecord.albumId).toBe('overdue-album');
      expect(schedule.scheduleJob).toHaveBeenCalledWith(futureTime, expect.any(Function));

      // Verify deleting the reloaded future post cancels the boot-reloaded job from the shared registry
      const controller = imgurPostController();
      ImgurPost.deleteOne.mockResolvedValueOnce({ deletedCount: 1 });
      const res = makeRes();
      await controller.deleteScheduledPost({ params: { postId: futurePostId } }, res);

      expect(reloadedFutureJob.cancel).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  describe('getScheduledPosts', () => {
    test('returns 401 when verified requestor is missing (even if query.userId is passed)', async () => {
      const controller = imgurPostController();
      const req = { query: { userId: TEST_USER_ID } };
      const res = makeRes();

      await controller.getScheduledPosts(req, res);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(ImgurPost.find).not.toHaveBeenCalled();
    });

    test('returns scheduled posts scoped to verified req.user.requestorId and excludes image buffers', async () => {
      const controller = imgurPostController();
      const mockPosts = [
        { _id: TEST_POST_ID, title: 'Test Album 1', status: 'pending' },
        { _id: '507f1f77bcf86cd799439013', title: 'Test Album 2', status: 'publishing' },
      ];

      const mockQuery = {
        select: jest.fn().mockReturnThis(),
        sort: jest.fn().mockResolvedValue(mockPosts),
      };
      ImgurPost.find.mockReturnValue(mockQuery);

      const req = {
        user: makeAuthUser(),
        query: {},
      };
      const res = makeRes();

      await controller.getScheduledPosts(req, res);

      expect(ImgurPost.find).toHaveBeenCalledWith({
        status: { $ne: 'posted' },
        userId: expect.any(mongoose.Types.ObjectId),
      });
      expect(mockQuery.select).toHaveBeenCalledWith('-images.buffer');
      expect(mockQuery.sort).toHaveBeenCalledWith({ scheduledTime: 1 });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        posts: mockPosts,
      });
    });

    test('returns 500 when database query fails', async () => {
      const controller = imgurPostController();
      ImgurPost.find.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        sort: jest.fn().mockRejectedValue(new Error('Database error')),
      });

      const res = makeRes();
      await controller.getScheduledPosts({ user: makeAuthUser(), query: {} }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: false,
          message: 'Failed to fetch scheduled posts',
        }),
      );
    });
  });

  describe('deleteScheduledPost', () => {
    test('returns 400 when postId is invalid', async () => {
      const controller = imgurPostController();
      const res = makeRes();

      await controller.deleteScheduledPost({ params: { postId: 'not-an-id' } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(ImgurPost.deleteOne).not.toHaveBeenCalled();
    });

    test('deletes a pending post and cancels its scheduled job', async () => {
      const controller = imgurPostController();
      const job = { cancel: jest.fn() };
      schedule.scheduleJob.mockReturnValue(job);
      ImgurPost.create.mockResolvedValue({ _id: TEST_POST_ID });
      ImgurPost.deleteOne.mockResolvedValue({ deletedCount: 1 });

      await controller.postToImgur(
        {
          user: makeAuthUser(),
          body: {
            title: 'Scheduled post',
            scheduleTime: new Date(Date.now() + 3600000).toISOString(),
          },
          files: [],
        },
        makeRes(),
      );

      const res = makeRes();
      await controller.deleteScheduledPost({ params: { postId: TEST_POST_ID } }, res);

      expect(ImgurPost.deleteOne).toHaveBeenCalledWith({
        _id: expect.any(mongoose.Types.ObjectId),
        status: { $in: ['pending'] },
      });
      expect(job.cancel).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    test('returns 404 when post is not found or already being published', async () => {
      const controller = imgurPostController();
      ImgurPost.deleteOne.mockResolvedValue({ deletedCount: 0 });
      const res = makeRes();

      await controller.deleteScheduledPost({ params: { postId: TEST_POST_ID } }, res);

      expect(res.status).toHaveBeenCalledWith(404);
    });

    test('returns 500 when deletion fails', async () => {
      const controller = imgurPostController();
      ImgurPost.deleteOne.mockRejectedValue(new Error('Deletion failed'));
      const res = makeRes();

      await controller.deleteScheduledPost({ params: { postId: TEST_POST_ID } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
    });
  });

  describe('updateScheduledPost', () => {
    test('returns 400 when postId is invalid', async () => {
      const controller = imgurPostController();
      const res = makeRes();

      await controller.updateScheduledPost({ params: { postId: 'bad-id' }, body: {} }, res);

      expect(res.status).toHaveBeenCalledWith(400);
    });

    test('cancels the previous job and schedules the updated time and files', async () => {
      const controller = imgurPostController();
      const oldJob = { cancel: jest.fn() };
      const newJob = { cancel: jest.fn() };
      schedule.scheduleJob.mockReturnValueOnce(oldJob).mockReturnValueOnce(newJob);

      const mockPost = {
        _id: TEST_POST_ID,
        title: 'Original Title',
        description: 'Original Description',
        images: [],
        status: 'pending',
        save: jest.fn().mockResolvedValue({}),
      };
      ImgurPost.create.mockResolvedValue({ _id: TEST_POST_ID });
      ImgurPost.findOne.mockResolvedValue(mockPost);

      await controller.postToImgur(
        {
          user: makeAuthUser(),
          body: {
            title: 'Original Title',
            scheduleTime: new Date(Date.now() + 3600000).toISOString(),
          },
          files: [],
        },
        makeRes(),
      );

      const newScheduleTime = new Date(Date.now() + 7200000).toISOString();
      const res = makeRes();
      await controller.updateScheduledPost(
        {
          params: { postId: TEST_POST_ID },
          body: {
            title: 'Updated Title',
            description: 'Updated Description',
            scheduleTime: newScheduleTime,
          },
          files: [
            { originalname: 'u.png', mimetype: 'image/png', size: 12, buffer: Buffer.from('u') },
          ],
        },
        res,
      );

      expect(oldJob.cancel).toHaveBeenCalledTimes(1);
      expect(schedule.scheduleJob).toHaveBeenCalledTimes(2);
      expect(schedule.scheduleJob.mock.calls[1][0]).toEqual(new Date(newScheduleTime));
      expect(mockPost.title).toBe('Updated Title');
      expect(mockPost.description).toBe('Updated Description');
      expect(mockPost.images).toHaveLength(1);
      expect(mockPost.save).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    test('returns 404 when post is not found', async () => {
      const controller = imgurPostController();
      ImgurPost.findOne.mockResolvedValue(null);
      const res = makeRes();

      await controller.updateScheduledPost(
        { params: { postId: TEST_POST_ID }, body: { title: 'Updated' }, files: [] },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(404);
    });

    test('returns 400 when new scheduleTime is invalid', async () => {
      const controller = imgurPostController();
      ImgurPost.findOne.mockResolvedValue({ _id: TEST_POST_ID, status: 'pending' });
      const res = makeRes();

      await controller.updateScheduledPost(
        { params: { postId: TEST_POST_ID }, body: { scheduleTime: 'not-a-date' }, files: [] },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(400);
    });

    test('returns 500 when update fails', async () => {
      const controller = imgurPostController();
      ImgurPost.findOne.mockRejectedValue(new Error('Update failed'));
      const res = makeRes();

      await controller.updateScheduledPost(
        { params: { postId: TEST_POST_ID }, body: { title: 'Updated' }, files: [] },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(500);
    });
  });

  describe('authorizeImgur', () => {
    test('returns 400 when authorization code is missing', async () => {
      const controller = imgurPostController();
      const res = makeRes();

      await controller.authorizeImgur({ body: {} }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Authorization code is required' }),
      );
    });

    test('returns 500 when Imgur OAuth credentials are not configured', async () => {
      delete process.env.IMGUR_CLIENT_ID;
      delete process.env.IMGUR_CLIENT_SECRET;
      const controller = imgurPostController();
      const res = makeRes();

      await controller.authorizeImgur({ body: { code: 'auth-code-123' } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Imgur OAuth not configured on server' }),
      );
    });

    test('handles successful token exchange when credentials are configured', async () => {
      process.env.IMGUR_CLIENT_SECRET = 'test-client-secret';
      const controller = imgurPostController();
      axios.post.mockResolvedValueOnce({
        data: {
          access_token: 'new-access-token',
          refresh_token: 'new-refresh-token',
          expires_in: 3600,
        },
      });
      const res = makeRes();

      await controller.authorizeImgur({ body: { code: 'auth-code-123' } }, res);

      expect(axios.post).toHaveBeenCalledWith(
        'https://api.imgur.com/oauth2/token',
        expect.objectContaining({ code: 'auth-code-123' }),
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          accessToken: 'new-access-token',
          refreshToken: 'new-refresh-token',
          expiresIn: 3600,
        }),
      );
    });

    test('returns 500 when OAuth token exchange fails or omits access_token', async () => {
      process.env.IMGUR_CLIENT_SECRET = 'test-client-secret';
      const controller = imgurPostController();
      const error = new Error('Token exchange failed');
      error.response = { data: { error: 'invalid_grant' } };
      axios.post.mockRejectedValueOnce(error);

      const resFail = makeRes();
      await controller.authorizeImgur({ body: { code: 'invalid-code' } }, resFail);
      expect(resFail.status).toHaveBeenCalledWith(500);

      axios.post.mockResolvedValueOnce({ data: { refresh_token: 'refresh-only' } });
      const resNoToken = makeRes();
      await controller.authorizeImgur({ body: { code: 'code-123' } }, resNoToken);
      expect(resNoToken.status).toHaveBeenCalledWith(500);
    });
  });
});
