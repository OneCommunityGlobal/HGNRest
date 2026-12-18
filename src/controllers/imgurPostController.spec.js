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
const logger = require('../startup/logger');
const imgurPostController = require('./imgurPostController');

const TEST_USER_ID = '507f1f77bcf86cd799439011';
const TEST_POST_ID = '507f1f77bcf86cd799439012';
const FOUR_POINT_FIVE_MB = Math.floor(4.5 * 1024 * 1024);

const originalClientId = process.env.IMGUR_CLIENT_ID;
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

    schedule.scheduleJob.mockReturnValue({
      cancel: jest.fn(),
    });
  });

  afterAll(() => {
    imgurPostController.clearScheduledJobs();
    if (originalClientId === undefined) {
      delete process.env.IMGUR_CLIENT_ID;
    } else {
      process.env.IMGUR_CLIENT_ID = originalClientId;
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
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        message: 'Authentication required',
      });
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
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        message: 'Invalid user ID format',
      });
    });

    test('returns 400 when title is missing', async () => {
      const controller = imgurPostController();
      const res = makeRes();

      await controller.postToImgur({ user: makeAuthUser(), body: {}, files: [] }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        message: 'Title is required',
      });
    });

    test('returns 400 when scheduleTime is invalid or in the past', async () => {
      const controller = imgurPostController();

      const resInvalid = makeRes();
      await controller.postToImgur(
        {
          user: makeAuthUser(),
          body: { title: 'Test Album', scheduleTime: 'invalid-date' },
          files: [],
        },
        resInvalid,
      );
      expect(resInvalid.status).toHaveBeenCalledWith(400);
      expect(resInvalid.json).toHaveBeenCalledWith({
        success: false,
        message: 'Schedule time is invalid',
      });

      const resPast = makeRes();
      await controller.postToImgur(
        {
          user: makeAuthUser(),
          body: {
            title: 'Test Album',
            scheduleTime: new Date(Date.now() - 60000).toISOString(),
          },
          files: [],
        },
        resPast,
      );
      expect(resPast.status).toHaveBeenCalledWith(400);
      expect(resPast.json).toHaveBeenCalledWith({
        success: false,
        message: 'Schedule time must be in the future',
      });
    });

    test('supports split scheduledDate + scheduledTime with explicit offset and singular req.files.image field', async () => {
      const controller = imgurPostController();
      ImgurPost.create.mockResolvedValue({ _id: TEST_POST_ID, title: 'Frontend Post' });

      const req = {
        user: makeAuthUser(),
        body: {
          title: 'Frontend Post',
          description: 'Scheduled from #5664 with explicit offset',
          scheduledDate: '2099-12-25',
          scheduledTime: '14:30:00-08:00',
        },
        files: {
          image: [
            {
              originalname: 'single.png',
              mimetype: 'image/png',
              size: 16,
              buffer: Buffer.from('0123456789abcdef'),
            },
          ],
        },
      };
      const res = makeRes();

      await controller.postToImgur(req, res);

      expect(ImgurPost.create).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Frontend Post',
          status: 'pending',
          scheduledTime: new Date('2099-12-25T22:30:00.000Z'),
          images: [
            expect.objectContaining({
              filename: 'single.png',
              mimetype: 'image/png',
              size: 16,
              buffer: expect.any(Buffer),
            }),
          ],
        }),
      );
      expect(schedule.scheduleJob).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    test('rejects offset-less local date/time strings with 400 so scheduling never depends on server TZ', async () => {
      const controller = imgurPostController();

      const resSplitNoOffset = makeRes();
      await controller.postToImgur(
        {
          user: makeAuthUser(),
          body: {
            title: 'Naive Local Schedule',
            scheduledDate: '2099-12-25',
            scheduledTime: '14:30',
          },
          files: [],
        },
        resSplitNoOffset,
      );
      expect(resSplitNoOffset.status).toHaveBeenCalledWith(400);
      expect(resSplitNoOffset.json).toHaveBeenCalledWith({
        success: false,
        message: 'Schedule time must include a timezone offset (e.g. ISO 8601 with Z or +/-HH:MM)',
      });

      const resDirectNoOffset = makeRes();
      await controller.postToImgur(
        {
          user: makeAuthUser(),
          body: {
            title: 'Naive Direct Schedule',
            scheduleTime: '2099-12-25T14:30:00',
          },
          files: [],
        },
        resDirectNoOffset,
      );
      expect(resDirectNoOffset.status).toHaveBeenCalledWith(400);
      expect(resDirectNoOffset.json).toHaveBeenCalledWith({
        success: false,
        message: 'Schedule time must include a timezone offset (e.g. ISO 8601 with Z or +/-HH:MM)',
      });
      expect(ImgurPost.create).not.toHaveBeenCalled();
    });

    test('returns 400 when only scheduledDate or only scheduledTime is provided', async () => {
      const controller = imgurPostController();
      const res = makeRes();

      await controller.postToImgur(
        {
          user: makeAuthUser(),
          body: { title: 'Partial Schedule', scheduledDate: '2099-12-25' },
          files: [],
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        message: 'Both scheduledDate and scheduledTime are required when scheduling',
      });
      expect(ImgurPost.create).not.toHaveBeenCalled();
    });

    test('rejects scheduled posts exceeding 15MB total size with 400 before MongoDB save', async () => {
      const controller = imgurPostController();
      const futureDate = new Date(Date.now() + 3600000).toISOString();
      // 4 files x 4.5 MB = 18 MB (> 15 MB cap, previously caused MongoDB 16 MB BSON 500 error)
      const fourLargeFiles = Array.from({ length: 4 }, (_, idx) => ({
        originalname: `photo-${idx}.jpg`,
        mimetype: 'image/jpeg',
        size: FOUR_POINT_FIVE_MB,
        buffer: Buffer.alloc(FOUR_POINT_FIVE_MB),
      }));

      const res = makeRes();
      await controller.postToImgur(
        {
          user: makeAuthUser(),
          body: { title: 'Big Scheduled Album', scheduleTime: futureDate },
          files: { images: fourLargeFiles },
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        message: 'Total scheduled post size must not exceed 15MB',
      });
      expect(ImgurPost.create).not.toHaveBeenCalled();
      expect(schedule.scheduleJob).not.toHaveBeenCalled();
    });

    test('posts immediately without storing raw image buffers in MongoDB', async () => {
      delete process.env.IMGUR_ACCESS_TOKEN;
      const controller = imgurPostController();
      ImgurPost.create.mockResolvedValue({ _id: TEST_POST_ID, title: 'Immediate Album' });

      axios.post
        .mockResolvedValueOnce({ data: { success: true, data: { id: 'album123' } } })
        .mockResolvedValueOnce({ data: { success: true, data: { id: 'image123' } } })
        .mockResolvedValueOnce({ data: { success: true } });

      const req = {
        user: makeAuthUser(),
        body: { title: 'Immediate Album', description: 'Immediate Description' },
        file: {
          originalname: 'test.jpg',
          mimetype: 'image/jpeg',
          size: 15,
          buffer: Buffer.from('test-image-data'),
        },
      };
      const res = makeRes();

      await controller.postToImgur(req, res);

      expect(axios.post).toHaveBeenCalledTimes(3);
      expect(axios.post.mock.calls[0][2].headers.Authorization).toBe('Client-ID test-client-id');

      const savedDoc = ImgurPost.create.mock.calls[0][0];
      expect(savedDoc).toMatchObject({
        status: 'posted',
        albumId: 'album123',
        imgurUrl: 'https://imgur.com/a/album123',
        images: [{ filename: 'test.jpg', mimetype: 'image/jpeg', size: 15 }],
      });
      expect(savedDoc.images[0].buffer).toBeUndefined();
      expect(res.status).toHaveBeenCalledWith(200);
    });

    test('still returns 200 when Imgur publish succeeds even if history record write fails', async () => {
      const controller = imgurPostController();
      axios.post.mockResolvedValueOnce({ data: { success: true, data: { id: 'albumLive' } } });
      ImgurPost.create.mockRejectedValueOnce(new Error('Transient Mongo failure'));
      const res = makeRes();

      await controller.postToImgur(
        { user: makeAuthUser(), body: { title: 'Live Album' }, files: [] },
        res,
      );

      expect(logger.logException).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        message: 'Posted successfully to Imgur',
        postId: null,
        albumId: 'albumLive',
        imgurUrl: 'https://imgur.com/a/albumLive',
      });
    });

    test('returns 503 (no fake mock success) for immediate posts when Imgur credentials are missing', async () => {
      delete process.env.IMGUR_CLIENT_ID;
      delete process.env.IMGUR_ACCESS_TOKEN;
      const controller = imgurPostController();
      const res = makeRes();

      await controller.postToImgur(
        {
          user: makeAuthUser(),
          body: { title: 'Misconfigured Server Post' },
          files: [],
        },
        res,
      );

      expect(axios.post).not.toHaveBeenCalled();
      expect(ImgurPost.create).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(503);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        message: 'Imgur is not configured on this server',
      });
    });

    test('still accepts scheduled posts when Imgur credentials are missing (publishing happens later)', async () => {
      delete process.env.IMGUR_CLIENT_ID;
      delete process.env.IMGUR_ACCESS_TOKEN;
      const controller = imgurPostController();
      ImgurPost.create.mockResolvedValue({ _id: TEST_POST_ID, title: 'Scheduled Unconfigured' });
      const futureDate = new Date(Date.now() + 3600000).toISOString();
      const res = makeRes();

      await controller.postToImgur(
        {
          user: makeAuthUser(),
          body: { title: 'Scheduled Unconfigured', scheduleTime: futureDate },
          files: [],
        },
        res,
      );

      expect(axios.post).not.toHaveBeenCalled();
      expect(ImgurPost.create).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Scheduled Unconfigured', status: 'pending' }),
      );
      expect(schedule.scheduleJob).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ success: true, message: 'Post scheduled successfully' }),
      );
    });

    test('returns generic 500 without leaking raw internal error text when Imgur API fails', async () => {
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
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        message: 'Failed to post to Imgur',
      });
      expect(ImgurPost.create).not.toHaveBeenCalled();
    });

    test('returns 500 when album creation, image upload, or album image addition reports API failure', async () => {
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
            { originalname: 'a.jpg', mimetype: 'image/jpeg', size: 1, buffer: Buffer.from('a') },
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
            { originalname: 'a.jpg', mimetype: 'image/jpeg', size: 1, buffer: Buffer.from('a') },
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

    test('atomically claims a pending post, publishes it, and strips buffers from stored images', async () => {
      const controller = imgurPostController();
      const postRecord = {
        _id: TEST_POST_ID,
        title: 'Scheduled Album',
        description: 'Scheduled description',
        images: [
          {
            filename: 'queued.png',
            mimetype: 'image/png',
            size: 4,
            buffer: Buffer.from('data'),
          },
        ],
        userId: TEST_USER_ID,
        status: 'publishing',
        attempts: 1,
        save: jest.fn().mockResolvedValue({}),
      };
      ImgurPost.findOneAndUpdate.mockResolvedValue(postRecord);
      axios.post
        .mockResolvedValueOnce({ data: { success: true, data: { id: 'scheduledAlbum1' } } })
        .mockResolvedValueOnce({ data: { success: true, data: { id: 'img1' } } })
        .mockResolvedValueOnce({ data: { success: true } });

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
      expect(postRecord.images).toEqual([
        { filename: 'queued.png', mimetype: 'image/png', size: 4 },
      ]);
      expect(postRecord.albumId).toBe('scheduledAlbum1');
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
        data: { success: true, data: { id: 'overdueAlbum1' } },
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
      expect(overdueRecord.albumId).toBe('overdueAlbum1');
      expect(schedule.scheduleJob).toHaveBeenCalledWith(futureTime, expect.any(Function));

      // Verify deleting the reloaded future post cancels the boot-reloaded job from the shared registry
      const controller = imgurPostController();
      ImgurPost.deleteOne.mockResolvedValueOnce({ deletedCount: 1 });
      const res = makeRes();
      await controller.deleteScheduledPost(
        { user: makeAuthUser(), params: { postId: futurePostId } },
        res,
      );

      expect(reloadedFutureJob.cancel).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);

      // Also logs startup notice when Imgur credentials are absent
      delete process.env.IMGUR_CLIENT_ID;
      delete process.env.IMGUR_ACCESS_TOKEN;
      ImgurPost.find.mockReturnValueOnce({
        select: jest.fn().mockReturnValue({
          sort: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue([]),
          }),
        }),
      });
      await imgurPostController.reloadPendingImgurPosts();
      expect(logger.logInfo).toHaveBeenCalledWith(
        expect.stringContaining(
          'Imgur credentials (IMGUR_CLIENT_ID / IMGUR_ACCESS_TOKEN) are not configured',
        ),
      );
    });
  });

  describe('getScheduledPosts', () => {
    test('returns 401 when verified requestor is missing (even if query.userId is passed)', async () => {
      const controller = imgurPostController();
      const res = makeRes();

      await controller.getScheduledPosts({ query: { userId: TEST_USER_ID } }, res);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(ImgurPost.find).not.toHaveBeenCalled();
    });

    test('returns both posts and scheduledPosts with ISO scheduledTime and scheduledDate fields', async () => {
      const controller = imgurPostController();
      const scheduledAt = new Date('2099-12-25T22:30:00.000Z');
      const mockPosts = [
        {
          toObject: () => ({
            _id: TEST_POST_ID,
            title: 'Test Album 1',
            status: 'pending',
            scheduledTime: scheduledAt,
          }),
        },
      ];

      const mockQuery = {
        select: jest.fn().mockReturnThis(),
        sort: jest.fn().mockResolvedValue(mockPosts),
      };
      ImgurPost.find.mockReturnValue(mockQuery);

      const res = makeRes();
      await controller.getScheduledPosts({ user: makeAuthUser(), query: {} }, res);

      expect(ImgurPost.find).toHaveBeenCalledWith({
        status: { $ne: 'posted' },
        userId: expect.any(mongoose.Types.ObjectId),
      });
      expect(mockQuery.select).toHaveBeenCalledWith('-images.buffer');
      expect(mockQuery.sort).toHaveBeenCalledWith({ scheduledTime: 1 });
      const expectedList = [
        {
          _id: TEST_POST_ID,
          title: 'Test Album 1',
          status: 'pending',
          scheduledDate: '2099-12-25',
          scheduledTime: '2099-12-25T22:30:00.000Z',
        },
      ];
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        posts: expectedList,
        scheduledPosts: expectedList,
      });
    });

    test('returns generic 500 without leaking raw error message when database query fails', async () => {
      const controller = imgurPostController();
      ImgurPost.find.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        sort: jest.fn().mockRejectedValue(new Error('Internal Mongo error details')),
      });

      const res = makeRes();
      await controller.getScheduledPosts({ user: makeAuthUser(), query: {} }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        message: 'Failed to fetch scheduled posts',
      });
    });
  });

  describe('deleteScheduledPost', () => {
    test('returns 401 without verified user and 400 when postId is invalid', async () => {
      const controller = imgurPostController();

      const resUnauth = makeRes();
      await controller.deleteScheduledPost({ params: { postId: TEST_POST_ID } }, resUnauth);
      expect(resUnauth.status).toHaveBeenCalledWith(401);

      const resBadId = makeRes();
      await controller.deleteScheduledPost(
        { user: makeAuthUser(), params: { postId: 'not-an-id' } },
        resBadId,
      );
      expect(resBadId.status).toHaveBeenCalledWith(400);
      expect(ImgurPost.deleteOne).not.toHaveBeenCalled();
    });

    test('scopes deletion to verified userId, allows pending or failed posts, and cancels scheduled job', async () => {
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
      await controller.deleteScheduledPost(
        { user: makeAuthUser(), params: { postId: TEST_POST_ID } },
        res,
      );

      expect(ImgurPost.deleteOne).toHaveBeenCalledWith({
        _id: new mongoose.Types.ObjectId(TEST_POST_ID),
        userId: new mongoose.Types.ObjectId(TEST_USER_ID),
        status: { $in: ['pending', 'failed'] },
      });
      expect(job.cancel).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    test('returns 404 when post belongs to another user, is missing, or is publishing', async () => {
      const controller = imgurPostController();
      ImgurPost.deleteOne.mockResolvedValue({ deletedCount: 0 });
      const res = makeRes();

      await controller.deleteScheduledPost(
        { user: makeAuthUser(), params: { postId: TEST_POST_ID } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(404);
    });

    test('returns generic 500 when deletion fails', async () => {
      const controller = imgurPostController();
      ImgurPost.deleteOne.mockRejectedValue(new Error('Sensitive DB error'));
      const res = makeRes();

      await controller.deleteScheduledPost(
        { user: makeAuthUser(), params: { postId: TEST_POST_ID } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        message: 'Failed to delete scheduled post',
      });
    });
  });

  describe('updateScheduledPost', () => {
    test('returns 401 without verified user and 400 when postId is invalid', async () => {
      const controller = imgurPostController();

      const resUnauth = makeRes();
      await controller.updateScheduledPost(
        { params: { postId: TEST_POST_ID }, body: {} },
        resUnauth,
      );
      expect(resUnauth.status).toHaveBeenCalledWith(401);

      const resBadId = makeRes();
      await controller.updateScheduledPost(
        { user: makeAuthUser(), params: { postId: 'bad-id' }, body: {} },
        resBadId,
      );
      expect(resBadId.status).toHaveBeenCalledWith(400);
    });

    test('scopes lookup to verified userId, persists post.save() BEFORE registering new job, and cancels old job', async () => {
      const controller = imgurPostController();
      const oldJob = { cancel: jest.fn() };
      const newJob = { cancel: jest.fn() };
      schedule.scheduleJob.mockReturnValueOnce(oldJob);

      const callOrder = [];
      const mockPost = {
        _id: TEST_POST_ID,
        title: 'Original Title',
        description: 'Original Description',
        images: [],
        status: 'pending',
        save: jest.fn(async () => {
          callOrder.push('save');
          return mockPost;
        }),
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

      schedule.scheduleJob.mockImplementationOnce((time, cb) => {
        callOrder.push('scheduleJob');
        return newJob || cb;
      });

      const newScheduleTime = new Date(Date.now() + 7200000).toISOString();
      const res = makeRes();
      await controller.updateScheduledPost(
        {
          user: makeAuthUser(),
          params: { postId: TEST_POST_ID },
          body: {
            title: 'Updated Title',
            description: 'Updated Description',
            scheduleTime: newScheduleTime,
          },
          files: {
            image: [
              { originalname: 'u.png', mimetype: 'image/png', size: 1, buffer: Buffer.from('u') },
            ],
          },
        },
        res,
      );

      expect(ImgurPost.findOne).toHaveBeenCalledWith({
        _id: new mongoose.Types.ObjectId(TEST_POST_ID),
        userId: new mongoose.Types.ObjectId(TEST_USER_ID),
        status: 'pending',
      });
      expect(callOrder).toEqual(['save', 'scheduleJob']);
      expect(oldJob.cancel).toHaveBeenCalledTimes(1);
      expect(mockPost.title).toBe('Updated Title');
      expect(mockPost.description).toBe('Updated Description');
      expect(mockPost.images).toHaveLength(1);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    test('does NOT register a new scheduled job if post.save() fails', async () => {
      const controller = imgurPostController();
      const mockPost = {
        _id: TEST_POST_ID,
        title: 'Original Title',
        images: [],
        status: 'pending',
        save: jest.fn().mockRejectedValue(new Error('Disk write failed')),
      };
      ImgurPost.findOne.mockResolvedValue(mockPost);

      const res = makeRes();
      await controller.updateScheduledPost(
        {
          user: makeAuthUser(),
          params: { postId: TEST_POST_ID },
          body: {
            title: 'Unsaved Change',
            scheduleTime: new Date(Date.now() + 7200000).toISOString(),
          },
          files: [],
        },
        res,
      );

      expect(schedule.scheduleJob).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        message: 'Failed to update scheduled post',
      });
    });

    test('rejects updates whose total image payload exceeds 15MB with 400 before post.save()', async () => {
      const controller = imgurPostController();
      const saveSpy = jest.fn();
      ImgurPost.findOne.mockResolvedValue({
        _id: TEST_POST_ID,
        title: 'Pending',
        images: [],
        status: 'pending',
        save: saveSpy,
      });

      const fourLargeFiles = Array.from({ length: 4 }, (_, idx) => ({
        originalname: `large-${idx}.png`,
        mimetype: 'image/png',
        size: FOUR_POINT_FIVE_MB,
        buffer: Buffer.alloc(FOUR_POINT_FIVE_MB),
      }));

      const res = makeRes();
      await controller.updateScheduledPost(
        {
          user: makeAuthUser(),
          params: { postId: TEST_POST_ID },
          body: { title: 'Too Big Update' },
          files: { images: fourLargeFiles },
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        message: 'Total scheduled post size must not exceed 15MB',
      });
      expect(saveSpy).not.toHaveBeenCalled();
    });

    test('returns 404 when post is not found or owned by another user, and 400 on invalid scheduleTime', async () => {
      const controller = imgurPostController();

      ImgurPost.findOne.mockResolvedValueOnce(null);
      const resNotFound = makeRes();
      await controller.updateScheduledPost(
        {
          user: makeAuthUser(),
          params: { postId: TEST_POST_ID },
          body: { title: 'Updated' },
          files: [],
        },
        resNotFound,
      );
      expect(resNotFound.status).toHaveBeenCalledWith(404);

      ImgurPost.findOne.mockResolvedValueOnce({ _id: TEST_POST_ID, images: [], status: 'pending' });
      const resBadTime = makeRes();
      await controller.updateScheduledPost(
        {
          user: makeAuthUser(),
          params: { postId: TEST_POST_ID },
          body: { scheduleTime: 'not-a-date' },
          files: [],
        },
        resBadTime,
      );
      expect(resBadTime.status).toHaveBeenCalledWith(400);
    });
  });
});
