jest.mock('../../models/liveJournalPost', () => {
  const Model = jest.fn();
  Model.find = jest.fn();
  Model.findOne = jest.fn();
  Model.deleteOne = jest.fn();
  return Model;
});

jest.mock('xmlrpc', () => ({
  createSecureClient: jest.fn(),
}));

jest.mock('cloudinary', () => ({
  v2: {
    config: jest.fn(),
    uploader: {
      upload_stream: jest.fn(),
    },
  },
}));

jest.mock('streamifier', () => ({
  createReadStream: jest.fn(),
}));

const crypto = require('crypto');
const mongoose = require('mongoose');
const xmlrpc = require('xmlrpc');
const cloudinary = require('cloudinary').v2;
const streamifier = require('streamifier');
const LiveJournalPost = require('../../models/liveJournalPost');
const controller = require('../liveJournalPostController');

const USER_ID = new mongoose.Types.ObjectId('507f1f77bcf86cd799439011');
const POST_ID = new mongoose.Types.ObjectId('507f1f77bcf86cd799439012');

const NOW = new Date('2026-12-18T15:30:00.000Z');
const SCHEDULED_DATE = '2026-12-25T18:00:00.000Z';

const CHALLENGE = 'test-challenge';
const IMAGE_URL = 'https://example.com/livejournal-image.png';

const LJ_RESULT = {
  itemid: 12345,
  url: 'https://example.com/livejournal/12345.html',
};

const DEFAULT_BODY = {
  username: 'test-user',
  password: 'test-password',
  subject: 'Test subject',
  content: 'Test post content',
  security: 'public',
  tags: 'community, sustainability',
};

const makeRes = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
});

const makeReq = (body = {}) => ({
  user: { _id: USER_ID },
  params: { id: POST_ID },
  body: {
    ...DEFAULT_BODY,
    ...body,
  },
});

const makePost = (overrides = {}) => ({
  _id: POST_ID,
  userId: USER_ID,
  ...DEFAULT_BODY,
  status: 'scheduled',
  scheduledFor: new Date(SCHEDULED_DATE),
  save: jest.fn().mockResolvedValue(true),
  ...overrides,
});

const expectedAuthResponse = (password) => {
  const passwordHash = crypto.createHash('md5').update(password).digest('hex');

  return crypto.createHash('md5').update(`${CHALLENGE}${passwordHash}`).digest('hex');
};

describe('liveJournalPostController', () => {
  let req;
  let res;
  let save;
  let methodCall;
  let uploadStream;
  let pipe;
  let sort;
  let limit;
  let select;

  const getPublishedParams = () => {
    const call = methodCall.mock.calls.find(([method]) => method === 'LJ.XMLRPC.postevent');

    expect(call).toBeDefined();

    return call[1][0];
  };

  const expectError = (status, message) => {
    expect(res.status).toHaveBeenCalledWith(status);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message,
    });
  };

  const addImage = () => {
    req.file = {
      buffer: Buffer.from('test-image-buffer'),
      originalname: 'test-image.png',
      mimetype: 'image/png',
    };
  };

  const mockChallengeFailure = (error) => {
    methodCall.mockImplementationOnce((method, params, callback) => {
      callback(error);
    });
  };

  const mockPublishingFailure = (error) => {
    methodCall
      .mockImplementationOnce((method, params, callback) => {
        callback(null, { challenge: CHALLENGE });
      })
      .mockImplementationOnce((method, params, callback) => {
        callback(error);
      });
  };

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers();
    jest.setSystemTime(NOW);

    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});

    req = makeReq();
    res = makeRes();

    save = jest.fn().mockResolvedValue(true);

    LiveJournalPost.mockImplementation(function MockPost(data) {
      Object.assign(this, data);
      this._id = POST_ID;
      this.save = save;
    });

    methodCall = jest.fn((method, params, callback) => {
      if (method === 'LJ.XMLRPC.getchallenge') {
        callback(null, { challenge: CHALLENGE });
      } else if (method === 'LJ.XMLRPC.postevent') {
        callback(null, LJ_RESULT);
      } else {
        callback(new Error(`Unexpected XML-RPC method: ${method}`));
      }
    });

    xmlrpc.createSecureClient.mockReturnValue({
      methodCall,
    });

    uploadStream = {};
    pipe = jest.fn().mockReturnValue(uploadStream);

    streamifier.createReadStream.mockReturnValue({
      pipe,
    });

    cloudinary.uploader.upload_stream.mockImplementation((options, callback) => {
      callback(null, { secure_url: IMAGE_URL });
      return uploadStream;
    });

    sort = jest.fn().mockResolvedValue([]);
    limit = jest.fn().mockResolvedValue([]);
    select = jest.fn().mockResolvedValue(null);

    LiveJournalPost.find.mockReturnValue({ sort });
    LiveJournalPost.findOne.mockResolvedValue(null);
    LiveJournalPost.deleteOne.mockResolvedValue({
      deletedCount: 1,
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  describe('createPost', () => {
    it('publishes a post and saves the correct database record', async () => {
      await controller.createPost(req, res);

      expect(methodCall).toHaveBeenCalledTimes(2);

      expect(methodCall).toHaveBeenNthCalledWith(
        1,
        'LJ.XMLRPC.getchallenge',
        [],
        expect.any(Function),
      );

      expect(methodCall).toHaveBeenNthCalledWith(
        2,
        'LJ.XMLRPC.postevent',
        [expect.any(Object)],
        expect.any(Function),
      );

      expect(xmlrpc.createSecureClient).toHaveBeenCalledTimes(2);

      expect(xmlrpc.createSecureClient).toHaveBeenCalledWith({
        host: 'www.livejournal.com',
        port: 443,
        path: '/interface/xmlrpc',
        headers: {
          'User-Agent': expect.any(String),
          Accept: 'text/xml',
          'Content-Type': 'text/xml',
          Connection: 'keep-alive',
        },
      });

      expect(getPublishedParams()).toEqual({
        username: DEFAULT_BODY.username,
        auth_method: 'challenge',
        auth_challenge: CHALLENGE,
        auth_response: expectedAuthResponse(DEFAULT_BODY.password),
        ver: 1,
        event: DEFAULT_BODY.content,
        subject: DEFAULT_BODY.subject,
        lineendings: 'unix',
        year: NOW.getFullYear(),
        mon: NOW.getMonth() + 1,
        day: NOW.getDate(),
        hour: NOW.getHours(),
        min: NOW.getMinutes(),
        security: 'public',
        props: {
          taglist: DEFAULT_BODY.tags,
        },
      });

      expect(LiveJournalPost).toHaveBeenCalledWith({
        userId: USER_ID,
        username: DEFAULT_BODY.username,
        subject: DEFAULT_BODY.subject,
        content: DEFAULT_BODY.content,
        security: 'public',
        tags: DEFAULT_BODY.tags,
        status: 'posted',
        ljItemId: LJ_RESULT.itemid,
        ljUrl: LJ_RESULT.url,
        postedAt: NOW,
      });

      expect(LiveJournalPost.mock.calls[0][0]).not.toHaveProperty('password');

      expect(save).toHaveBeenCalledTimes(1);

      expect(res.json).toHaveBeenCalledWith({
        success: true,
        message: 'Posted successfully',
        post: {
          id: POST_ID,
          itemId: LJ_RESULT.itemid,
          url: LJ_RESULT.url,
        },
      });

      expect(res.status).not.toHaveBeenCalled();
      expect(cloudinary.uploader.upload_stream).not.toHaveBeenCalled();
    });

    it.each(['username', 'password'])('returns 400 when %s is missing', async (field) => {
      delete req.body[field];

      await controller.createPost(req, res);

      expectError(400, 'Username and password are required');

      expect(xmlrpc.createSecureClient).not.toHaveBeenCalled();
      expect(LiveJournalPost).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
    });

    it('returns 400 when both credentials are empty', async () => {
      req.body.username = '';
      req.body.password = '';

      await controller.createPost(req, res);

      expectError(400, 'Username and password are required');
      expect(methodCall).not.toHaveBeenCalled();
    });

    it('uses default subject and security when omitted', async () => {
      delete req.body.subject;
      delete req.body.security;
      delete req.body.tags;

      await controller.createPost(req, res);

      const params = getPublishedParams();

      expect(params.subject).toBe('');
      expect(params.security).toBe('public');
      expect(params).not.toHaveProperty('props');
      expect(params).not.toHaveProperty('allowmask');

      expect(LiveJournalPost).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: 'Untitled',
          security: 'public',
        }),
      );
    });

    it('generates a valid ObjectId when the request has no user', async () => {
      delete req.user;

      await controller.createPost(req, res);

      const record = LiveJournalPost.mock.calls[0][0];

      expect(record.userId).toBeInstanceOf(mongoose.Types.ObjectId);
      expect(mongoose.Types.ObjectId.isValid(record.userId)).toBe(true);

      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    });

    it.each([
      ['public', 'public', undefined],
      ['private', 'private', undefined],
      ['friends', 'usemask', 1],
    ])(
      'maps %s visibility to the correct LiveJournal security parameters',
      async (security, expectedSecurity, expectedMask) => {
        req.body.security = security;

        await controller.createPost(req, res);

        const params = getPublishedParams();

        expect(params.security).toBe(expectedSecurity);

        if (expectedMask === undefined) {
          expect(params).not.toHaveProperty('allowmask');
        } else {
          expect(params.allowmask).toBe(expectedMask);
        }

        expect(LiveJournalPost).toHaveBeenCalledWith(expect.objectContaining({ security }));
      },
    );

    it('trims surrounding whitespace from tags before publishing', async () => {
      req.body.tags = '  community, sustainability  ';

      await controller.createPost(req, res);

      expect(getPublishedParams().props).toEqual({
        taglist: 'community, sustainability',
      });
    });

    it.each([undefined, '', '   '])(
      'omits tag properties when tags are empty or missing (%p)',
      async (tags) => {
        req.body.tags = tags;

        await controller.createPost(req, res);

        expect(getPublishedParams()).not.toHaveProperty('props');
      },
    );

    it('uploads an image and escapes quotation marks in alt text', async () => {
      addImage();
      req.body.altText = 'A "community" image';

      await controller.createPost(req, res);

      expect(cloudinary.uploader.upload_stream).toHaveBeenCalledWith(
        { folder: 'livejournal_posts' },
        expect.any(Function),
      );

      expect(streamifier.createReadStream).toHaveBeenCalledWith(req.file.buffer);

      expect(pipe).toHaveBeenCalledWith(uploadStream);

      const params = getPublishedParams();

      expect(params.event).toBe(
        `<img src="${IMAGE_URL}" alt="A &quot;community&quot; image" style="max-width:100%;" /><br/><br/>${DEFAULT_BODY.content}`,
      );

      expect(params.event).not.toContain('title=');

      expect(LiveJournalPost).toHaveBeenCalledWith(
        expect.objectContaining({
          content: DEFAULT_BODY.content,
        }),
      );

      expect(save).toHaveBeenCalledTimes(1);
    });

    it('uses empty alt text when an uploaded image has no alt text', async () => {
      addImage();
      delete req.body.altText;

      await controller.createPost(req, res);

      expect(getPublishedParams().event).toBe(
        `<img src="${IMAGE_URL}" alt="" style="max-width:100%;" /><br/><br/>${DEFAULT_BODY.content}`,
      );
    });

    it('returns 500 when Cloudinary image upload fails', async () => {
      addImage();

      cloudinary.uploader.upload_stream.mockImplementationOnce((options, callback) => {
        callback(new Error('Image upload failed'));
        return uploadStream;
      });

      await controller.createPost(req, res);

      expectError(500, 'Image upload failed');
      expect(methodCall).not.toHaveBeenCalled();
      expect(LiveJournalPost).not.toHaveBeenCalled();
    });

    it('returns 500 when the authentication challenge fails', async () => {
      mockChallengeFailure(new Error('Challenge failed'));

      await controller.createPost(req, res);

      expectError(500, 'Challenge failed');
      expect(methodCall).toHaveBeenCalledTimes(1);
      expect(LiveJournalPost).not.toHaveBeenCalled();
    });

    it('logs the raw response body when the challenge error contains one', async () => {
      const error = new Error('Challenge response error');
      error.body = '<error>Invalid challenge</error>';

      mockChallengeFailure(error);

      await controller.createPost(req, res);

      expect(console.error).toHaveBeenCalledWith('LJ Raw Error Body:', error.body);

      expectError(500, 'Challenge response error');
      expect(methodCall).toHaveBeenCalledTimes(1);
    });

    it('returns 500 when the LiveJournal publishing request fails', async () => {
      const error = new Error('LiveJournal publishing failed');

      mockPublishingFailure(error);

      await controller.createPost(req, res);

      expectError(500, 'LiveJournal publishing failed');

      expect(console.error).toHaveBeenCalledWith('LiveJournal API Error:', error);

      expect(LiveJournalPost).not.toHaveBeenCalled();
    });

    it('uses the fallback error message when an error has no message', async () => {
      mockPublishingFailure({ code: 'API_FAILURE' });

      await controller.createPost(req, res);

      expectError(500, 'Failed to post');
      expect(LiveJournalPost).not.toHaveBeenCalled();
    });

    it('returns 500 when saving the published post fails', async () => {
      save.mockRejectedValueOnce(new Error('Database save failed'));

      await controller.createPost(req, res);

      expectError(500, 'Database save failed');
      expect(methodCall).toHaveBeenCalledTimes(2);
      expect(save).toHaveBeenCalledTimes(1);
    });
  });

  describe('schedulePost', () => {
    beforeEach(() => {
      req.body.scheduledDateTime = SCHEDULED_DATE;
    });

    it('saves a scheduled post without immediately publishing it', async () => {
      await controller.schedulePost(req, res);

      expect(LiveJournalPost).toHaveBeenCalledWith({
        userId: USER_ID,
        username: DEFAULT_BODY.username,
        password: DEFAULT_BODY.password,
        subject: DEFAULT_BODY.subject,
        content: DEFAULT_BODY.content,
        security: DEFAULT_BODY.security,
        tags: DEFAULT_BODY.tags,
        status: 'scheduled',
        scheduledFor: new Date(SCHEDULED_DATE),
      });

      expect(save).toHaveBeenCalledTimes(1);

      expect(res.json).toHaveBeenCalledWith({
        success: true,
        message: 'Post scheduled successfully',
        post: {
          id: POST_ID,
          scheduledFor: new Date(SCHEDULED_DATE),
        },
      });

      expect(xmlrpc.createSecureClient).not.toHaveBeenCalled();
      expect(cloudinary.uploader.upload_stream).not.toHaveBeenCalled();
    });

    it('uses default subject and security when omitted', async () => {
      delete req.body.subject;
      delete req.body.security;

      await controller.schedulePost(req, res);

      expect(LiveJournalPost).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: 'Untitled',
          security: 'public',
        }),
      );

      expect(save).toHaveBeenCalledTimes(1);
    });

    it('generates a valid ObjectId when the request has no user', async () => {
      delete req.user;

      await controller.schedulePost(req, res);

      const record = LiveJournalPost.mock.calls[0][0];

      expect(record.userId).toBeInstanceOf(mongoose.Types.ObjectId);
      expect(mongoose.Types.ObjectId.isValid(record.userId)).toBe(true);

      expect(save).toHaveBeenCalledTimes(1);
    });

    it('converts a scheduled date with a timezone offset correctly', async () => {
      req.body.scheduledDateTime = '2026-12-25T13:00:00-05:00';

      await controller.schedulePost(req, res);

      expect(LiveJournalPost).toHaveBeenCalledWith(
        expect.objectContaining({
          scheduledFor: new Date(SCHEDULED_DATE),
        }),
      );

      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          post: {
            id: POST_ID,
            scheduledFor: new Date(SCHEDULED_DATE),
          },
        }),
      );
    });

    it('uploads an image and saves content with escaped alt text', async () => {
      addImage();
      req.body.altText = 'A "scheduled" image';

      await controller.schedulePost(req, res);

      const record = LiveJournalPost.mock.calls[0][0];

      expect(record.content).toBe(
        `<img src="${IMAGE_URL}" alt="A &quot;scheduled&quot; image" style="max-width:100%;" /><br/><br/>${DEFAULT_BODY.content}`,
      );

      expect(record.content).not.toContain('title=');

      expect(streamifier.createReadStream).toHaveBeenCalledWith(req.file.buffer);

      expect(pipe).toHaveBeenCalledWith(uploadStream);
      expect(xmlrpc.createSecureClient).not.toHaveBeenCalled();
    });

    it('uses empty alt text when scheduling an image without alt text', async () => {
      addImage();
      delete req.body.altText;

      await controller.schedulePost(req, res);

      expect(LiveJournalPost).toHaveBeenCalledWith(
        expect.objectContaining({
          content: `<img src="${IMAGE_URL}" alt="" style="max-width:100%;" /><br/><br/>${DEFAULT_BODY.content}`,
        }),
      );
    });

    it('returns 500 when uploading a scheduled image fails', async () => {
      addImage();

      cloudinary.uploader.upload_stream.mockImplementationOnce((options, callback) => {
        callback(new Error('Scheduled image upload failed'));
        return uploadStream;
      });

      await controller.schedulePost(req, res);

      expectError(500, 'Scheduled image upload failed');

      expect(LiveJournalPost).not.toHaveBeenCalled();
      expect(xmlrpc.createSecureClient).not.toHaveBeenCalled();
    });

    it('returns 500 when saving a scheduled post fails', async () => {
      save.mockRejectedValueOnce(new Error('Scheduling save failed'));

      await controller.schedulePost(req, res);

      expectError(500, 'Scheduling save failed');
      expect(save).toHaveBeenCalledTimes(1);
      expect(xmlrpc.createSecureClient).not.toHaveBeenCalled();
    });
  });

  describe('getScheduledPosts', () => {
    it('retrieves upcoming scheduled posts for the requesting user', async () => {
      const posts = [makePost()];

      sort.mockResolvedValue(posts);

      await controller.getScheduledPosts(req, res);

      expect(LiveJournalPost.find).toHaveBeenCalledWith({
        userId: USER_ID,
        status: 'scheduled',
        scheduledFor: {
          $gte: NOW,
        },
      });

      expect(sort).toHaveBeenCalledWith({
        scheduledFor: 1,
      });

      expect(res.json).toHaveBeenCalledWith({
        success: true,
        posts,
      });
    });

    it('uses the existing fallback query when no user is provided', async () => {
      delete req.user;

      await controller.getScheduledPosts(req, res);

      expect(LiveJournalPost.find).toHaveBeenCalledWith({
        userId: { $exists: true },
        status: 'scheduled',
        scheduledFor: {
          $gte: NOW,
        },
      });

      expect(res.json).toHaveBeenCalledWith({
        success: true,
        posts: [],
      });
    });

    it('returns an empty array when there are no upcoming posts', async () => {
      sort.mockResolvedValue([]);

      await controller.getScheduledPosts(req, res);

      expect(res.json).toHaveBeenCalledWith({
        success: true,
        posts: [],
      });
    });

    it('returns 500 when the scheduled posts query fails', async () => {
      sort.mockRejectedValueOnce(new Error('Database query failed'));

      await controller.getScheduledPosts(req, res);

      expectError(500, 'Failed to fetch scheduled posts');
    });
  });

  describe('deleteScheduledPost', () => {
    it('deletes the requested post and returns a success response', async () => {
      await controller.deleteScheduledPost(req, res);

      expect(LiveJournalPost.deleteOne).toHaveBeenCalledTimes(1);

      expect(LiveJournalPost.deleteOne).toHaveBeenCalledWith({
        _id: POST_ID,
      });

      expect(res.json).toHaveBeenCalledWith({
        success: true,
        message: 'Scheduled post deleted successfully',
      });
    });

    it('returns 500 when deleting the post fails', async () => {
      LiveJournalPost.deleteOne.mockRejectedValueOnce(new Error('Delete failed'));

      await controller.deleteScheduledPost(req, res);

      expectError(500, 'Failed to delete scheduled post');
    });
  });

  describe('updateScheduledPost', () => {
    it('updates all supported fields and saves the updated post', async () => {
      const post = makePost();

      LiveJournalPost.findOne.mockResolvedValue(post);

      req.body = {
        subject: 'Updated subject',
        content: 'Updated content',
        security: 'friends',
        tags: 'updated, tags',
        scheduledDateTime: '2026-12-28T10:00:00.000Z',
      };

      await controller.updateScheduledPost(req, res);

      expect(LiveJournalPost.findOne).toHaveBeenCalledWith({
        _id: POST_ID,
      });

      expect(post).toEqual(
        expect.objectContaining({
          subject: 'Updated subject',
          content: 'Updated content',
          security: 'friends',
          tags: 'updated, tags',
          scheduledFor: new Date('2026-12-28T10:00:00.000Z'),
          username: DEFAULT_BODY.username,
          status: 'scheduled',
        }),
      );

      expect(post.save).toHaveBeenCalledTimes(1);

      expect(res.json).toHaveBeenCalledWith({
        success: true,
        message: 'Scheduled post updated successfully',
        post,
      });
    });

    it('updates only the provided fields and preserves omitted fields', async () => {
      const post = makePost();

      LiveJournalPost.findOne.mockResolvedValue(post);

      req.body = {
        subject: 'Updated subject only',
      };

      await controller.updateScheduledPost(req, res);

      expect(post.subject).toBe('Updated subject only');
      expect(post.content).toBe(DEFAULT_BODY.content);
      expect(post.security).toBe(DEFAULT_BODY.security);
      expect(post.tags).toBe(DEFAULT_BODY.tags);
      expect(post.scheduledFor).toEqual(new Date(SCHEDULED_DATE));

      expect(post.save).toHaveBeenCalledTimes(1);
    });

    it('preserves all existing fields when the update body is empty', async () => {
      const post = makePost();
      const original = { ...post };

      LiveJournalPost.findOne.mockResolvedValue(post);

      req.body = {};

      await controller.updateScheduledPost(req, res);

      expect(post).toEqual(original);
      expect(post.save).toHaveBeenCalledTimes(1);
    });

    it('applies explicitly provided empty subject and tag values', async () => {
      const post = makePost();

      LiveJournalPost.findOne.mockResolvedValue(post);

      req.body = {
        subject: '',
        tags: '',
      };

      await controller.updateScheduledPost(req, res);

      expect(post.subject).toBe('');
      expect(post.tags).toBe('');
      expect(post.content).toBe(DEFAULT_BODY.content);

      expect(post.save).toHaveBeenCalledTimes(1);
    });

    it('returns 404 when the scheduled post does not exist', async () => {
      LiveJournalPost.findOne.mockResolvedValue(null);

      await controller.updateScheduledPost(req, res);

      expectError(404, 'Post not found');
    });

    it('returns 500 when retrieving the post fails', async () => {
      LiveJournalPost.findOne.mockRejectedValueOnce(new Error('Lookup failed'));

      await controller.updateScheduledPost(req, res);

      expectError(500, 'Failed to update');
    });

    it('returns 500 when saving the updated post fails', async () => {
      const post = makePost();

      post.save.mockRejectedValueOnce(new Error('Update save failed'));

      LiveJournalPost.findOne.mockResolvedValue(post);

      await controller.updateScheduledPost(req, res);

      expectError(500, 'Failed to update');
      expect(post.save).toHaveBeenCalledTimes(1);
    });
  });

  describe('postScheduledNow', () => {
    beforeEach(() => {
      LiveJournalPost.findOne.mockReturnValue({
        select,
      });
    });

    it('publishes a scheduled post and updates its posting metadata', async () => {
      const post = makePost({
        security: 'friends',
      });

      select.mockResolvedValue(post);

      await controller.postScheduledNow(req, res);

      expect(LiveJournalPost.findOne).toHaveBeenCalledWith({
        _id: POST_ID,
      });

      expect(select).toHaveBeenCalledWith('+password');

      expect(getPublishedParams()).toEqual(
        expect.objectContaining({
          username: post.username,
          auth_response: expectedAuthResponse(post.password),
          subject: post.subject,
          event: post.content,
          security: 'usemask',
          allowmask: 1,
          props: {
            taglist: post.tags,
          },
        }),
      );

      expect(post.status).toBe('posted');
      expect(post.ljItemId).toBe(LJ_RESULT.itemid);
      expect(post.ljUrl).toBe(LJ_RESULT.url);
      expect(post.postedAt).toEqual(NOW);
      expect(post.scheduledFor).toBeUndefined();

      expect(post.save).toHaveBeenCalledTimes(1);

      expect(res.json).toHaveBeenCalledWith({
        success: true,
        message: 'Posted successfully',
        post: {
          id: POST_ID,
          itemId: LJ_RESULT.itemid,
          url: LJ_RESULT.url,
        },
      });

      expect(LiveJournalPost).not.toHaveBeenCalled();
    });

    it('publishes previously stored image content without uploading it again', async () => {
      const content = `<img src="${IMAGE_URL}" alt="" /><br/>Scheduled content`;
      const post = makePost({ content });

      select.mockResolvedValue(post);

      await controller.postScheduledNow(req, res);

      expect(getPublishedParams().event).toBe(content);
      expect(cloudinary.uploader.upload_stream).not.toHaveBeenCalled();

      expect(post.save).toHaveBeenCalledTimes(1);
    });

    it('returns 404 when the scheduled post cannot be found', async () => {
      select.mockResolvedValue(null);

      await controller.postScheduledNow(req, res);

      expectError(404, 'Post not found');
      expect(methodCall).not.toHaveBeenCalled();
    });

    it('returns 500 when retrieving the scheduled post fails', async () => {
      select.mockRejectedValueOnce(new Error('Post lookup failed'));

      await controller.postScheduledNow(req, res);

      expectError(500, 'Post lookup failed');
      expect(methodCall).not.toHaveBeenCalled();
    });

    it('preserves the scheduled status when the challenge request fails', async () => {
      const post = makePost();

      select.mockResolvedValue(post);
      mockChallengeFailure(new Error('Authentication failed'));

      await controller.postScheduledNow(req, res);

      expectError(500, 'Authentication failed');
      expect(post.status).toBe('scheduled');
      expect(post.scheduledFor).toEqual(new Date(SCHEDULED_DATE));
      expect(post.save).not.toHaveBeenCalled();
    });

    it('does not update the post when LiveJournal publishing fails', async () => {
      const post = makePost();

      select.mockResolvedValue(post);
      mockPublishingFailure(new Error('Publishing failed'));

      await controller.postScheduledNow(req, res);

      expectError(500, 'Publishing failed');
      expect(post.status).toBe('scheduled');
      expect(post.ljItemId).toBeUndefined();
      expect(post.ljUrl).toBeUndefined();
      expect(post.postedAt).toBeUndefined();
      expect(post.save).not.toHaveBeenCalled();
    });

    it('uses the fallback error message when publishing errors have no message', async () => {
      const post = makePost();

      select.mockResolvedValue(post);
      mockPublishingFailure({ code: 'PUBLISH_FAILED' });

      await controller.postScheduledNow(req, res);

      expectError(500, 'Failed to post');
      expect(post.save).not.toHaveBeenCalled();
    });

    it('returns 500 when saving the published scheduled post fails', async () => {
      const post = makePost();

      post.save.mockRejectedValueOnce(new Error('Published post save failed'));

      select.mockResolvedValue(post);

      await controller.postScheduledNow(req, res);

      expectError(500, 'Published post save failed');
      expect(methodCall).toHaveBeenCalledTimes(2);
      expect(post.save).toHaveBeenCalledTimes(1);
    });
  });

  describe('getPostHistory', () => {
    beforeEach(() => {
      sort.mockReturnValue({ limit });
    });

    it('retrieves posted and failed history for the requesting user', async () => {
      const posts = [
        makePost({
          status: 'posted',
          postedAt: NOW,
        }),
        makePost({
          status: 'failed',
          errorMessage: 'Publishing failed',
        }),
      ];

      limit.mockResolvedValue(posts);

      await controller.getPostHistory(req, res);

      expect(LiveJournalPost.find).toHaveBeenCalledWith({
        userId: USER_ID,
        status: {
          $in: ['posted', 'failed'],
        },
      });

      expect(sort).toHaveBeenCalledWith({
        createdAt: -1,
      });

      expect(limit).toHaveBeenCalledWith(50);

      expect(res.json).toHaveBeenCalledWith({
        success: true,
        posts,
      });
    });

    it('uses the existing fallback history query when no user is provided', async () => {
      delete req.user;

      await controller.getPostHistory(req, res);

      expect(LiveJournalPost.find).toHaveBeenCalledWith({
        userId: { $exists: true },
        status: {
          $in: ['posted', 'failed'],
        },
      });

      expect(sort).toHaveBeenCalledWith({
        createdAt: -1,
      });

      expect(limit).toHaveBeenCalledWith(50);

      expect(res.json).toHaveBeenCalledWith({
        success: true,
        posts: [],
      });
    });

    it('returns an empty array when no post history exists', async () => {
      limit.mockResolvedValue([]);

      await controller.getPostHistory(req, res);

      expect(res.json).toHaveBeenCalledWith({
        success: true,
        posts: [],
      });
    });

    it('returns 500 when retrieving post history fails', async () => {
      limit.mockRejectedValueOnce(new Error('History query failed'));

      await controller.getPostHistory(req, res);

      expectError(500, 'Failed to fetch history');
    });
  });
});
