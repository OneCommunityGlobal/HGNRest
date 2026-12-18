const crypto = require('node:crypto');
const os = require('node:os');
const axios = require('axios');
const mongoose = require('mongoose');
const schedule = require('node-schedule');
const ImgurPost = require('../models/imgurPosts');
const logger = require('../startup/logger');

const IMGUR_API_ENDPOINT = 'https://api.imgur.com/3';
const ALPHANUMERIC_ALBUM_ID_REGEX = /^[a-zA-Z0-9]+$/;
const HAS_TIMEZONE_OFFSET_REGEX = /(?:Z|[+-]\d{2}:?\d{2})$/i;
const ISO_DATE_PREFIX_LENGTH = 10;

const BYTES_PER_KIBIBYTE = 1024;
const BYTES_PER_MEBIBYTE = BYTES_PER_KIBIBYTE * BYTES_PER_KIBIBYTE;
// Keep scheduled document payload safely below MongoDB's 16 MiB BSON document limit
const MAX_SCHEDULED_TOTAL_MB = 15;
const MAX_SCHEDULED_TOTAL_BYTES = MAX_SCHEDULED_TOTAL_MB * BYTES_PER_MEBIBYTE;

const CLAIM_LEASE_MINUTES = 10;
const SECONDS_PER_MINUTE = 60;
const MS_PER_SECOND = 1000;
const CLAIM_LEASE_MS = CLAIM_LEASE_MINUTES * SECONDS_PER_MINUTE * MS_PER_SECOND;
const WORKER_ID = `${os.hostname()}:${process.pid}:${crypto.randomUUID()}`;

// Module-scoped map so boot-reloaded jobs and HTTP-created jobs share one registry
const scheduledJobs = new Map();
let staleLeaseTimer = null;

/**
 * Sanitize log input to prevent Log Injection (S5145) by removing control characters.
 */
const sanitizeLog = (data) => {
  if (!data) return '';
  const str = typeof data === 'object' ? JSON.stringify(data) : String(data);
  return str.replace(/[\r\n]/g, '_');
};

/**
 * Extracts uploaded files from multer whether populated by upload.fields ({ images, image }),
 * upload.array ([...]), or upload.single (req.file).
 */
const extractUploadedFiles = (req) => {
  if (Array.isArray(req.files)) {
    return req.files;
  }
  if (req.files && typeof req.files === 'object') {
    return [...(req.files.images || []), ...(req.files.image || [])];
  }
  if (req.file) {
    return [req.file];
  }
  return [];
};

const getFileByteLength = (file) =>
  Buffer.isBuffer(file?.buffer) ? file.buffer.length : Number(file?.size) || 0;

/**
 * Full media representation (including buffer) used only while a post is pending delivery.
 */
const normalizeScheduledMediaFiles = (mediaFiles = []) =>
  mediaFiles.map((file) => ({
    filename: file.originalname || file.filename,
    mimetype: file.mimetype,
    size: getFileByteLength(file),
    buffer: file.buffer,
  }));

/**
 * Metadata-only media summary (omitting raw buffers) stored once an album is published to Imgur.
 */
const summarizeMediaMetadata = (mediaFiles = []) =>
  mediaFiles.map((file) => ({
    filename: file.originalname || file.filename,
    mimetype: file.mimetype,
    size: getFileByteLength(file),
  }));

const exceedsScheduledPayloadLimit = (mediaFiles = [], description = '') => {
  const totalMediaBytes = mediaFiles.reduce((sum, file) => sum + getFileByteLength(file), 0);
  const descriptionBytes =
    typeof description === 'string' ? Buffer.byteLength(description, 'utf8') : 0;
  return totalMediaBytes + descriptionBytes > MAX_SCHEDULED_TOTAL_BYTES;
};

const validateScheduleTime = (scheduleTime) => {
  if (!scheduleTime) {
    return { scheduledDateTime: null };
  }

  if (typeof scheduleTime !== 'string') {
    return { error: 'Schedule time is invalid' };
  }

  const trimmed = scheduleTime.trim();
  const scheduledDateTime = new Date(trimmed);
  if (Number.isNaN(scheduledDateTime.getTime())) {
    return { error: 'Schedule time is invalid' };
  }

  if (!HAS_TIMEZONE_OFFSET_REGEX.test(trimmed)) {
    return {
      error: 'Schedule time must include a timezone offset (e.g. ISO 8601 with Z or +/-HH:MM)',
    };
  }

  if (scheduledDateTime <= new Date()) {
    return { error: 'Schedule time must be in the future' };
  }

  return { scheduledDateTime };
};

/**
 * Accepts either a single ISO `scheduleTime` field or split `scheduledDate` + `scheduledTime`
 * fields (as sent by paired frontend PR #5664).
 */
const resolveScheduleInput = (body = {}) => {
  const directSchedule =
    typeof body.scheduleTime === 'string' ? body.scheduleTime.trim() : body.scheduleTime;
  if (directSchedule) {
    return validateScheduleTime(directSchedule);
  }

  const rawDate = typeof body.scheduledDate === 'string' ? body.scheduledDate.trim() : '';
  const rawTime = typeof body.scheduledTime === 'string' ? body.scheduledTime.trim() : '';

  if (!rawDate && !rawTime) {
    return { scheduledDateTime: null };
  }

  if (!rawDate || !rawTime) {
    return { error: 'Both scheduledDate and scheduledTime are required when scheduling' };
  }

  let candidate = rawDate.includes('T') ? rawDate : `${rawDate}T${rawTime}`;
  if (Number.isNaN(new Date(candidate).getTime())) {
    candidate = `${rawDate} ${rawTime}`;
  }

  return validateScheduleTime(candidate);
};

const parseVerifiedUserId = (req) => {
  const rawUserId = req.user?.requestorId || req.body?.requestor?.requestorId;
  if (!rawUserId || typeof rawUserId !== 'string') {
    return { errorStatus: 401, errorMessage: 'Authentication required' };
  }

  if (!mongoose.isValidObjectId(rawUserId)) {
    return { errorStatus: 400, errorMessage: 'Invalid user ID format' };
  }

  return { userId: new mongoose.Types.ObjectId(rawUserId) };
};

const parseValidPostId = (postId) => {
  if (!postId || typeof postId !== 'string' || !mongoose.isValidObjectId(postId)) {
    return null;
  }
  return new mongoose.Types.ObjectId(postId);
};

const HTTP_SERVICE_UNAVAILABLE = 503;

const hasImgurCredentials = () =>
  Boolean(process.env.IMGUR_ACCESS_TOKEN || process.env.IMGUR_CLIENT_ID);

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
    postRecord.images = summarizeMediaMetadata(postRecord.images);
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

const expireStalePublishingClaims = async (referenceDate = new Date()) => {
  await ImgurPost.updateMany(
    { status: 'publishing', lockedUntil: { $lt: referenceDate } },
    {
      $set: {
        status: 'failed',
        lastError: 'Delivery was interrupted by server restart before confirmation',
        lockOwner: null,
        lockedUntil: null,
      },
    },
  );
};

/**
 * Reloads pending scheduled Imgur posts from MongoDB on server startup:
 * - Marks expired 'publishing' locks as failed (plus schedules a follow-up sweep after one lease
 *   interval to catch claims acquired right before a fast restart).
 * - Immediately executes pending posts whose scheduledTime elapsed while offline.
 * - Re-registers future pending posts in node-schedule so they survive restarts/deploys.
 */
const reloadPendingImgurPosts = async () => {
  if (!hasImgurCredentials()) {
    logger.logInfo(
      'Imgur credentials (IMGUR_CLIENT_ID / IMGUR_ACCESS_TOKEN) are not configured; Imgur publishing will fail until configured',
    );
  }

  const now = new Date();
  await expireStalePublishingClaims(now);

  if (staleLeaseTimer) {
    clearTimeout(staleLeaseTimer);
  }
  staleLeaseTimer = setTimeout(() => {
    expireStalePublishingClaims(new Date()).catch((err) => {
      logger.logException(err, 'Deferred Imgur stale-claim sweep failed');
    });
  }, CLAIM_LEASE_MS + MS_PER_SECOND);
  if (typeof staleLeaseTimer.unref === 'function') {
    staleLeaseTimer.unref();
  }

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
  if (staleLeaseTimer) {
    clearTimeout(staleLeaseTimer);
    staleLeaseTimer = null;
  }
  scheduledJobs.forEach((entry) => {
    if (entry?.job) {
      entry.job.cancel();
    }
  });
  scheduledJobs.clear();
};

const postToImgur = async (req, res) => {
  try {
    const body = req.body || {};
    const { title, description } = body;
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

    const uploadedFiles = extractUploadedFiles(req);
    const { scheduledDateTime, error: timeError } = resolveScheduleInput(body);
    if (timeError) {
      return res.status(400).json({
        success: false,
        message: timeError,
      });
    }

    if (scheduledDateTime) {
      if (exceedsScheduledPayloadLimit(uploadedFiles, description)) {
        return res.status(400).json({
          success: false,
          message: `Total scheduled post size must not exceed ${MAX_SCHEDULED_TOTAL_MB}MB`,
        });
      }

      const postRecord = await ImgurPost.create({
        userId,
        title,
        description,
        images: normalizeScheduledMediaFiles(uploadedFiles),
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

    // Credentials are only required to publish now; scheduled posts publish later and
    // will record a failure at run time if the server is still unconfigured.
    if (!hasImgurCredentials()) {
      return res.status(HTTP_SERVICE_UNAVAILABLE).json({
        success: false,
        message: 'Imgur is not configured on this server',
      });
    }

    const result = await publishToImgur(
      title,
      description,
      normalizeScheduledMediaFiles(uploadedFiles),
    );

    // Store metadata only (no image buffers) for immediate posts; do not fail the response
    // if the album is already live on Imgur and only the history record write hiccups.
    let postRecord = null;
    try {
      postRecord = await ImgurPost.create({
        userId,
        title,
        description,
        images: summarizeMediaMetadata(uploadedFiles),
        scheduledTime: new Date(),
        status: 'posted',
        remotePostId: result.albumId,
        albumId: result.albumId,
        imgurUrl: result.imgurUrl,
        postedAt: new Date(),
      });
    } catch (recordErr) {
      logger.logException(
        recordErr,
        `Published Imgur album ${sanitizeLog(result.albumId)} but failed to save history record`,
      );
    }

    return res.status(200).json({
      success: true,
      message: 'Posted successfully to Imgur',
      postId: postRecord?._id || null,
      albumId: result.albumId,
      imgurUrl: result.imgurUrl,
    });
  } catch (err) {
    logger.logException(err, `Imgur post error: ${sanitizeLog(err.message)}`);
    return res.status(500).json({
      success: false,
      message: 'Failed to post to Imgur',
    });
  }
};

const formatScheduledPostForResponse = (doc) => {
  const raw = typeof doc?.toObject === 'function' ? doc.toObject() : { ...doc };
  if (raw.scheduledTime) {
    const parsed = new Date(raw.scheduledTime);
    if (!Number.isNaN(parsed.getTime())) {
      const iso = parsed.toISOString();
      raw.scheduledDate = raw.scheduledDate || iso.slice(0, ISO_DATE_PREFIX_LENGTH);
      raw.scheduledTime = iso;
    }
  }
  return raw;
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
    const formattedPosts = posts.map(formatScheduledPostForResponse);

    return res.status(200).json({
      success: true,
      posts: formattedPosts,
      scheduledPosts: formattedPosts,
    });
  } catch (err) {
    logger.logException(err, `Error fetching scheduled Imgur posts: ${sanitizeLog(err.message)}`);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch scheduled posts',
    });
  }
};

const deleteScheduledPost = async (req, res) => {
  try {
    const { userId, errorStatus, errorMessage } = parseVerifiedUserId(req);
    if (errorStatus) {
      return res.status(errorStatus).json({
        success: false,
        message: errorMessage,
      });
    }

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
      userId,
      status: { $in: ['pending', 'failed'] },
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
    });
  }
};

const applyScheduledPostUpdates = (post, { title, description, uploadedFiles }) => {
  if (title) post.title = title;
  if (description !== undefined) post.description = description;
  if (uploadedFiles.length > 0) {
    post.images = normalizeScheduledMediaFiles(uploadedFiles);
  }
};

const updateScheduledPost = async (req, res) => {
  try {
    const { userId, errorStatus, errorMessage } = parseVerifiedUserId(req);
    if (errorStatus) {
      return res.status(errorStatus).json({
        success: false,
        message: errorMessage,
      });
    }

    const { postId } = req.params;
    const sanitizedPostId = parseValidPostId(postId);
    if (!sanitizedPostId) {
      return res.status(400).json({
        success: false,
        message: 'Invalid post ID format',
      });
    }

    const body = req.body || {};
    const { title, description } = body;
    const uploadedFiles = extractUploadedFiles(req);

    const post = await ImgurPost.findOne({
      _id: sanitizedPostId,
      userId,
      status: 'pending',
    });

    if (!post) {
      return res.status(404).json({
        success: false,
        message: 'Scheduled post not found or cannot be updated',
      });
    }

    const effectiveFiles = uploadedFiles.length > 0 ? uploadedFiles : post.images || [];
    const effectiveDescription = description !== undefined ? description : post.description;
    if (exceedsScheduledPayloadLimit(effectiveFiles, effectiveDescription)) {
      return res.status(400).json({
        success: false,
        message: `Total scheduled post size must not exceed ${MAX_SCHEDULED_TOTAL_MB}MB`,
      });
    }

    const { scheduledDateTime, error: timeError } = resolveScheduleInput(body);
    if (timeError) {
      return res.status(400).json({
        success: false,
        message: timeError,
      });
    }

    applyScheduledPostUpdates(post, { title, description, uploadedFiles });
    if (scheduledDateTime) {
      post.scheduledTime = scheduledDateTime;
    }

    // Persist changes to MongoDB BEFORE updating the in-memory scheduled job
    await post.save();

    if (scheduledDateTime) {
      registerScheduledJob(postId, scheduledDateTime, post.title);
    }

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
    });
  }
};

const imgurPostController = () => ({
  postToImgur,
  getScheduledPosts,
  deleteScheduledPost,
  updateScheduledPost,
});

imgurPostController.reloadPendingImgurPosts = reloadPendingImgurPosts;
imgurPostController.expireStalePublishingClaims = expireStalePublishingClaims;
imgurPostController.executeScheduledPost = executeScheduledPost;
imgurPostController.clearScheduledJobs = clearScheduledJobs;
imgurPostController.MAX_SCHEDULED_TOTAL_BYTES = MAX_SCHEDULED_TOTAL_BYTES;

module.exports = imgurPostController;
