const crypto = require('node:crypto');
const os = require('node:os');
const axios = require('axios');
const mongoose = require('mongoose');
const schedule = require('node-schedule');
const ImgurPost = require('../models/imgurPosts');
const logger = require('../startup/logger');

const IMGUR_API_ENDPOINT = 'https://api.imgur.com/3';
const IMGUR_TOKEN_ENDPOINT = 'https://api.imgur.com/oauth2/token';
const ALPHANUMERIC_ALBUM_ID_REGEX = /^[a-zA-Z0-9]+$/;

const CLAIM_LEASE_MINUTES = 10;
const SECONDS_PER_MINUTE = 60;
const MS_PER_SECOND = 1000;
const CLAIM_LEASE_MS = CLAIM_LEASE_MINUTES * SECONDS_PER_MINUTE * MS_PER_SECOND;
const WORKER_ID = `${os.hostname()}:${process.pid}:${crypto.randomUUID()}`;

// Module-scoped map so boot-reloaded jobs and HTTP-created jobs share one registry
const scheduledJobs = new Map();

/**
 * Sanitize log input to prevent Log Injection (S5145) by removing control characters.
 */
const sanitizeLog = (data) => {
  if (!data) return '';
  const str = typeof data === 'object' ? JSON.stringify(data) : String(data);
  return str.replace(/[\r\n]/g, '_');
};

const normalizeMediaFiles = (mediaFiles = []) =>
  mediaFiles.map((file) => ({
    filename: file.originalname,
    mimetype: file.mimetype,
    size: file.size,
    buffer: file.buffer,
  }));

const validateScheduleTime = (scheduleTime) => {
  if (!scheduleTime) {
    return { scheduledDateTime: null };
  }

  const scheduledDateTime = new Date(scheduleTime);
  if (Number.isNaN(scheduledDateTime.getTime())) {
    return { error: 'Schedule time is invalid' };
  }

  if (scheduledDateTime <= new Date()) {
    return { error: 'Schedule time must be in the future' };
  }

  return { scheduledDateTime };
};

const parseVerifiedUserId = (req) => {
  const rawUserId = req.user?.requestorId || req.body?.requestor?.requestorId;
  if (!rawUserId) {
    return { errorStatus: 401, errorMessage: 'Authentication required' };
  }

  const userIdStr = typeof rawUserId === 'string' ? rawUserId : String(rawUserId);
  if (!mongoose.isValidObjectId(userIdStr)) {
    return { errorStatus: 400, errorMessage: 'Invalid user ID format' };
  }

  return { userId: new mongoose.Types.ObjectId(userIdStr) };
};

const parseValidPostId = (postId) => {
  if (!postId || typeof postId !== 'string' || !mongoose.isValidObjectId(postId)) {
    return null;
  }
  return new mongoose.Types.ObjectId(postId);
};

const getAuthHeaders = (accessToken = process.env.IMGUR_ACCESS_TOKEN) => {
  const clientId = process.env.IMGUR_CLIENT_ID;
  if (!accessToken && !clientId) {
    throw new Error('Imgur authorization credentials not configured');
  }

  const headers = {
    'Content-Type': 'application/json',
  };

  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  } else {
    headers.Authorization = `Client-ID ${clientId}`;
  }

  return headers;
};

const uploadImageToImgur = async (imageBuffer, title = '') => {
  try {
    const response = await axios.post(
      `${IMGUR_API_ENDPOINT}/upload`,
      {
        image: imageBuffer.toString('base64'),
        type: 'base64',
        title,
      },
      { headers: getAuthHeaders() },
    );

    if (!response.data?.success) {
      throw new Error(`Imgur upload failed: ${sanitizeLog(response.data?.data?.error)}`);
    }

    return response.data.data.id;
  } catch (err) {
    const sanitizedMsg = sanitizeLog(err.message);
    logger.logException(err, `Image upload to Imgur failed: ${sanitizedMsg}`);
    throw new Error(`Failed to upload image to Imgur: ${sanitizedMsg}`);
  }
};

const createImgurAlbum = async (title, description = '') => {
  try {
    if (!title || typeof title !== 'string' || title.trim() === '') {
      throw new Error('A valid title is required to create an Imgur album.');
    }

    const response = await axios.post(
      `${IMGUR_API_ENDPOINT}/album`,
      {
        title: title.trim(),
        description,
      },
      { headers: getAuthHeaders() },
    );

    if (!response.data?.success) {
      const apiErr = sanitizeLog(response.data?.data?.error || 'Unknown API error');
      throw new Error(`Album creation failed: ${apiErr}`);
    }

    return response.data.data.id;
  } catch (err) {
    const sanitizedMsg = sanitizeLog(err.message);
    logger.logException(err, `Album creation on Imgur failed: ${sanitizedMsg}`);
    throw new Error(`Failed to create Imgur album: ${sanitizedMsg}`);
  }
};

const addImagesToAlbum = async (albumId, imageIds) => {
  try {
    if (!imageIds || imageIds.length === 0) {
      return albumId;
    }

    if (!albumId || typeof albumId !== 'string' || !ALPHANUMERIC_ALBUM_ID_REGEX.test(albumId)) {
      throw new Error('Invalid or unsafe album ID format.');
    }

    const response = await axios.post(
      `${IMGUR_API_ENDPOINT}/album/${albumId}/add`,
      { ids: imageIds },
      { headers: getAuthHeaders() },
    );

    if (!response.data?.success) {
      throw new Error(`Failed to add images to album: ${sanitizeLog(response.data?.data?.error)}`);
    }

    return albumId;
  } catch (err) {
    const sanitizedMsg = sanitizeLog(err.message);
    logger.logException(err, `Failed to add images to Imgur album: ${sanitizedMsg}`);
    throw new Error(`Failed to add images to Imgur album: ${sanitizedMsg}`);
  }
};

const publishToImgur = async (title, description, mediaFiles) => {
  try {
    if (!process.env.IMGUR_CLIENT_ID && !process.env.IMGUR_ACCESS_TOKEN) {
      logger.logInfo(
        '[Mock Fallback] No Imgur credentials configured; returning mock publish result',
      );
      const nowTs = Date.now();
      const mockAlbumId = `mock_album_${nowTs}`;
      const mockImageIds = (mediaFiles || []).map((_, index) => `mock_img_${index}_${nowTs}`);

      return {
        success: true,
        albumId: mockAlbumId,
        imgurUrl: `https://imgur.com/a/${mockAlbumId}`,
        imageIds: mockImageIds,
      };
    }

    const albumId = await createImgurAlbum(title, description);
    const uploadedImageIds = [];

    if (mediaFiles && mediaFiles.length > 0) {
      const imageIds = await Promise.all(
        mediaFiles.map((file) => uploadImageToImgur(file.buffer, title)),
      );
      uploadedImageIds.push(...imageIds);
      await addImagesToAlbum(albumId, uploadedImageIds);
    }

    return {
      success: true,
      albumId,
      imgurUrl: `https://imgur.com/a/${albumId}`,
      imageIds: uploadedImageIds,
    };
  } catch (err) {
    logger.logException(err, `Imgur publication failed: ${sanitizeLog(err.message)}`);
    throw err;
  }
};

const cancelScheduledJob = (postId) => {
  const postKey = String(postId);
  const existing = scheduledJobs.get(postKey);
  if (existing?.job) {
    existing.job.cancel();
  }
  scheduledJobs.delete(postKey);
};

/**
 * Atomically claims and publishes a pending scheduled Imgur post.
 */
const executeScheduledPost = async (postId) => {
  const postKey = String(postId);
  let postRecord = null;
  try {
    const now = new Date();
    postRecord = await ImgurPost.findOneAndUpdate(
      { _id: postId, status: 'pending' },
      {
        $set: {
          status: 'publishing',
          lockOwner: WORKER_ID,
          lockedUntil: new Date(now.getTime() + CLAIM_LEASE_MS),
        },
        $inc: { attempts: 1 },
      },
      { new: true },
    );

    if (!postRecord) {
      logger.logInfo(`Scheduled Imgur post ${sanitizeLog(postKey)} not pending or already handled`);
      return;
    }

    const result = await publishToImgur(
      postRecord.title,
      postRecord.description,
      postRecord.images,
    );

    postRecord.status = 'posted';
    postRecord.remotePostId = result.albumId;
    postRecord.albumId = result.albumId;
    postRecord.imgurUrl = result.imgurUrl;
    postRecord.postedAt = new Date();
    postRecord.lockOwner = null;
    postRecord.lockedUntil = null;
    await postRecord.save();

    logger.logInfo(`Successfully posted scheduled Imgur post ${sanitizeLog(postKey)}`);
  } catch (err) {
    const sanitizedMsg = sanitizeLog(err.message);
    logger.logException(err, `Failed to execute scheduled Imgur post: ${sanitizedMsg}`);

    if (postRecord) {
      postRecord.status = 'failed';
      postRecord.lastError = sanitizedMsg;
      postRecord.lockOwner = null;
      postRecord.lockedUntil = null;
      await postRecord.save();
    }
  } finally {
    scheduledJobs.delete(postKey);
  }
};

const registerScheduledJob = (postId, scheduledDateTime, title = '') => {
  const postKey = String(postId);
  cancelScheduledJob(postKey);

  const job = schedule.scheduleJob(scheduledDateTime, async () => {
    await executeScheduledPost(postId);
  });

  if (job) {
    scheduledJobs.set(postKey, {
      job,
      postId,
      title,
      scheduledTime: scheduledDateTime,
    });
  }

  return job;
};

/**
 * Reloads pending scheduled Imgur posts from MongoDB on server startup:
 * - Marks expired 'publishing' locks as failed so interrupted deliveries do not hang.
 * - Immediately executes pending posts whose scheduledTime elapsed while offline.
 * - Re-registers future pending posts in node-schedule so they survive restarts/deploys.
 */
const reloadPendingImgurPosts = async () => {
  const now = new Date();

  await ImgurPost.updateMany(
    { status: 'publishing', lockedUntil: { $lt: now } },
    {
      $set: {
        status: 'failed',
        lastError: 'Delivery was interrupted by server restart before confirmation',
        lockOwner: null,
        lockedUntil: null,
      },
    },
  );

  const pendingPosts = await ImgurPost.find({ status: 'pending' })
    .select('_id title scheduledTime')
    .sort({ scheduledTime: 1 })
    .lean();

  const overduePromises = [];
  let rescheduledCount = 0;

  pendingPosts.forEach((post) => {
    const scheduledDate = new Date(post.scheduledTime);
    if (scheduledDate <= now) {
      overduePromises.push(executeScheduledPost(post._id));
    } else {
      registerScheduledJob(post._id, scheduledDate, post.title);
      rescheduledCount += 1;
    }
  });

  if (overduePromises.length > 0) {
    await Promise.all(overduePromises);
  }

  return {
    rescheduledCount,
    executedOverdueCount: overduePromises.length,
  };
};

const clearScheduledJobs = () => {
  scheduledJobs.forEach((entry) => {
    if (entry?.job) {
      entry.job.cancel();
    }
  });
  scheduledJobs.clear();
};

const postToImgur = async (req, res) => {
  try {
    const { title, description, scheduleTime } = req.body || {};
    const { userId, errorStatus, errorMessage } = parseVerifiedUserId(req);

    if (errorStatus) {
      return res.status(errorStatus).json({
        success: false,
        message: errorMessage,
      });
    }

    if (!title || typeof title !== 'string' || title.trim() === '') {
      return res.status(400).json({
        success: false,
        message: 'Title is required',
      });
    }

    const mediaFiles = normalizeMediaFiles(req.files || []);
    const { scheduledDateTime, error: timeError } = validateScheduleTime(scheduleTime);
    if (timeError) {
      return res.status(400).json({
        success: false,
        message: timeError,
      });
    }

    if (scheduledDateTime) {
      const postRecord = await ImgurPost.create({
        userId,
        title,
        description,
        images: mediaFiles,
        scheduledTime: scheduledDateTime,
        status: 'pending',
      });

      registerScheduledJob(postRecord._id, scheduledDateTime, title);

      return res.status(200).json({
        success: true,
        message: 'Post scheduled successfully',
        postId: postRecord._id,
        scheduledTime: scheduledDateTime,
      });
    }

    const result = await publishToImgur(title, description, mediaFiles);

    const postRecord = await ImgurPost.create({
      userId,
      title,
      description,
      images: mediaFiles,
      scheduledTime: new Date(),
      status: 'posted',
      remotePostId: result.albumId,
      albumId: result.albumId,
      imgurUrl: result.imgurUrl,
      postedAt: new Date(),
    });

    return res.status(200).json({
      success: true,
      message: 'Posted successfully to Imgur',
      postId: postRecord._id,
      albumId: result.albumId,
      imgurUrl: result.imgurUrl,
    });
  } catch (err) {
    logger.logException(err, `Imgur post error: ${sanitizeLog(err.message)}`);
    return res.status(500).json({
      success: false,
      message: err.message || 'Failed to post to Imgur',
    });
  }
};

const getScheduledPosts = async (req, res) => {
  try {
    const { userId, errorStatus, errorMessage } = parseVerifiedUserId(req);
    if (errorStatus) {
      return res.status(errorStatus).json({
        success: false,
        message: errorMessage,
      });
    }

    const filter = {
      status: { $ne: 'posted' },
      userId,
    };

    const posts = await ImgurPost.find(filter).select('-images.buffer').sort({ scheduledTime: 1 });

    return res.status(200).json({
      success: true,
      posts,
    });
  } catch (err) {
    logger.logException(err, `Error fetching scheduled Imgur posts: ${sanitizeLog(err.message)}`);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch scheduled posts',
      error: err.message,
    });
  }
};

const deleteScheduledPost = async (req, res) => {
  try {
    const { postId } = req.params;
    const sanitizedPostId = parseValidPostId(postId);
    if (!sanitizedPostId) {
      return res.status(400).json({
        success: false,
        message: 'Invalid post ID format',
      });
    }

    const result = await ImgurPost.deleteOne({
      _id: sanitizedPostId,
      status: { $in: ['pending'] },
    });

    if (!result.deletedCount) {
      return res.status(404).json({
        success: false,
        message: 'Scheduled post not found or already being published',
      });
    }

    cancelScheduledJob(postId);

    return res.status(200).json({
      success: true,
      message: 'Scheduled post deleted successfully',
    });
  } catch (err) {
    logger.logException(err, `Error deleting scheduled Imgur post: ${sanitizeLog(err.message)}`);
    return res.status(500).json({
      success: false,
      message: 'Failed to delete scheduled post',
      error: err.message,
    });
  }
};

const updateScheduledPost = async (req, res) => {
  try {
    const { postId } = req.params;
    const sanitizedPostId = parseValidPostId(postId);
    if (!sanitizedPostId) {
      return res.status(400).json({
        success: false,
        message: 'Invalid post ID format',
      });
    }

    const { title, description, scheduleTime } = req.body || {};
    const mediaFiles = normalizeMediaFiles(req.files || []);

    const post = await ImgurPost.findOne({
      _id: sanitizedPostId,
      status: 'pending',
    });

    if (!post) {
      return res.status(404).json({
        success: false,
        message: 'Scheduled post not found or cannot be updated',
      });
    }

    if (title) post.title = title;
    if (description) post.description = description;
    if (mediaFiles.length > 0) post.images = mediaFiles;

    if (scheduleTime) {
      const { scheduledDateTime, error: timeError } = validateScheduleTime(scheduleTime);
      if (timeError) {
        return res.status(400).json({
          success: false,
          message: timeError,
        });
      }

      post.scheduledTime = scheduledDateTime;
      registerScheduledJob(postId, scheduledDateTime, post.title);
    }

    await post.save();

    return res.status(200).json({
      success: true,
      message: 'Post updated successfully',
      post,
    });
  } catch (err) {
    logger.logException(err, `Error updating scheduled Imgur post: ${sanitizeLog(err.message)}`);
    return res.status(500).json({
      success: false,
      message: 'Failed to update scheduled post',
      error: err.message,
    });
  }
};

const authorizeImgur = async (req, res) => {
  try {
    const { code } = req.body || {};

    if (!code) {
      return res.status(400).json({
        success: false,
        message: 'Authorization code is required',
      });
    }

    if (!process.env.IMGUR_CLIENT_ID || !process.env.IMGUR_CLIENT_SECRET) {
      return res.status(500).json({
        success: false,
        message: 'Imgur OAuth not configured on server',
      });
    }

    const response = await axios.post(IMGUR_TOKEN_ENDPOINT, {
      client_id: process.env.IMGUR_CLIENT_ID,
      client_secret: process.env.IMGUR_CLIENT_SECRET,
      grant_type: 'authorization_code',
      code,
    });

    if (!response.data?.access_token) {
      throw new Error('Failed to obtain access token from Imgur');
    }

    logger.logInfo('Imgur OAuth authorization successful');

    return res.status(200).json({
      success: true,
      message: 'Authorization successful',
      accessToken: response.data.access_token,
      refreshToken: response.data.refresh_token,
      expiresIn: response.data.expires_in,
    });
  } catch (err) {
    logger.logException(
      err,
      `Imgur authorization failed: ${sanitizeLog(err.response?.data || err.message)}`,
    );
    return res.status(500).json({
      success: false,
      message: 'Authorization failed',
      error: err.message,
    });
  }
};

const imgurPostController = () => ({
  postToImgur,
  getScheduledPosts,
  deleteScheduledPost,
  updateScheduledPost,
  authorizeImgur,
});

imgurPostController.reloadPendingImgurPosts = reloadPendingImgurPosts;
imgurPostController.executeScheduledPost = executeScheduledPost;
imgurPostController.clearScheduledJobs = clearScheduledJobs;

module.exports = imgurPostController;
