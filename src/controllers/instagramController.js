const mongoose = require('mongoose');
const InstagramScheduledPost = require('../models/instagramScheduledPost');
const InstagramPostHistory = require('../models/instagramPostHistory');
const getInstagramCredentials = require('../services/instagramCredentials');
const { publishInstagramPost } = require('../services/instagramServices');

const OBJECT_ID_PATTERN = /^[a-fA-F0-9]{24}$/;

function toValidObjectId(value) {
  if (typeof value !== 'string' || !OBJECT_ID_PATTERN.test(value)) {
    return null;
  }
  return new mongoose.Types.ObjectId(value);
}

const { saveBase64Media } = require('../services/saveMediaCloudinary');

function validateCaption(caption) {
  if (typeof caption !== 'string' || !caption.trim()) return 'Caption is required.';
  return caption.trim().length > 2200 ? 'Caption exceeds 2200 characters.' : null;
}

const createPost = async (req, res) => {
  try {
    const userId = toValidObjectId(req.body?.requestor?.requestorId);
    if (!userId) {
      return res.status(401).json({ detail: 'Not authenticated' });
    }

    const { caption, media } = req.body;

    const captionError = validateCaption(caption);
    if (captionError) return res.status(400).json({ error: captionError });

    if (!media || !media.base64) {
      return res.status(400).json({
        error: 'Media is required.',
      });
    }
    const { instagramAccountId, accessToken } = await getInstagramCredentials();
    const uploadedMedia = await saveBase64Media(media);

    const result = await publishInstagramPost({
      instagramAccountId,
      accessToken,
      caption: caption.trim(),
      mediaUrl: uploadedMedia.mediaUrl,
      mediaType: uploadedMedia.mediaType,
    });

    try {
      await InstagramPostHistory.create({
        userId,
        caption: caption.trim(),
        mediaUrl: uploadedMedia.mediaUrl,
        mediaType: uploadedMedia.mediaType,
        instagramMediaId: result.instagramMediaId,
        permalink: result.permalink,
        postedAt: new Date(),
        status: 'published',
      });
    } catch {
      console.error('[Instagram] Missing history for published media', result.instagramMediaId);
    }

    return res.status(200).json({
      success: true,
      creationId: result.creationId,
      instagramMediaId: result.instagramMediaId,
      permalink: result.permalink,
    });
  } catch (err) {
    if (err.uncertainCreationId) {
      return res
        .status(502)
        .json({ error: 'Publication could not be confirmed. Check Instagram before reposting.' });
    }
    const graphError = err?.response?.data?.error?.message;

    let errorMessage = 'Unknown error';

    if (typeof graphError === 'string') {
      errorMessage = graphError;
    } else if (typeof err?.message === 'string') {
      errorMessage = err.message;
    }

    const safeErrorMessage = errorMessage.replace(/[\r\n\t]/g, ' ');

    console.error('[Instagram] Create post error:', safeErrorMessage);

    return res.status(500).json({
      error: errorMessage,
    });
  }
};

const schedulePost = async (req, res) => {
  try {
    const userId = toValidObjectId(req.body?.requestor?.requestorId);
    if (!userId) {
      return res.status(401).json({ detail: 'Not authenticated' });
    }

    const { caption, media, scheduledTime } = req.body;

    const captionError = validateCaption(caption);
    if (captionError) return res.status(400).json({ error: captionError });

    const hasNewMedia = Boolean(media && media.base64);
    const hasExistingMedia = Boolean(req.params?.id);

    if (!hasNewMedia && !hasExistingMedia) {
      return res.status(400).json({
        error: 'Media is required.',
      });
    }

    if (!scheduledTime) {
      return res.status(400).json({
        error: 'Scheduled time is required.',
      });
    }

    const scheduledDate = new Date(scheduledTime);

    if (Number.isNaN(scheduledDate.getTime()) || scheduledDate <= new Date()) {
      return res.status(400).json({
        error: 'Scheduled time must be in the future.',
      });
    }

    // Keep stored URL and type on edits unless a replacement is uploaded.
    if (req.params?.id && !toValidObjectId(req.params.id)) {
      return res.status(400).json({ error: 'Invalid post ID.' });
    }
    const uploadedMedia = hasNewMedia ? await saveBase64Media(media) : {};

    const fields = {
      userId,
      caption: caption.trim(),
      ...uploadedMedia,
      scheduledTime: scheduledDate,
      status: 'scheduled',
    };
    if (req.params?.id) {
      const updated = await InstagramScheduledPost.findOneAndUpdate(
        { _id: req.params.id, userId, status: { $in: ['scheduled', 'failed'] } },
        { $set: { ...fields, attempts: 0, lastError: null } },
        { new: true, runValidators: true },
      );
      if (!updated) return res.status(404).json({ error: 'Post no longer editable.' });
      return res.status(200).json({ post: updated });
    }
    const post = await InstagramScheduledPost.create(fields);
    return res.status(201).json({
      message: 'Post scheduled.',
      post,
    });
  } catch (err) {
    console.error('[Instagram] Schedule error:', err.message);

    return res.status(500).json({
      error: err.message,
    });
  }
};

const getScheduledPosts = async (req, res) => {
  try {
    const userId = toValidObjectId(req.body?.requestor?.requestorId);
    if (!userId) {
      return res.status(401).json({ detail: 'Not authenticated' });
    }
    const posts = await InstagramScheduledPost.find({
      userId,
      status: {
        $in: ['scheduled', 'publishing', 'failed', 'review'],
      },
    })
      .sort({ scheduledTime: 1 })
      .lean();

    return res.status(200).json(posts);
  } catch (err) {
    return res.status(500).json({
      error: err.message,
    });
  }
};

const deleteScheduledPost = async (req, res) => {
  try {
    const userId = toValidObjectId(req.body?.requestor?.requestorId);
    if (!userId) {
      return res.status(401).json({ detail: 'Not authenticated' });
    }

    if (!toValidObjectId(req.params.id)) return res.status(400).json({ error: 'Invalid post ID.' });
    const post = await InstagramScheduledPost.findOneAndDelete({
      status: { $in: ['scheduled', 'failed'] },
      _id: req.params.id,
      userId,
    });

    if (!post) {
      return res.status(404).json({
        error: 'Scheduled post not found.',
      });
    }

    return res.status(200).json({
      message: 'Deleted.',
    });
  } catch (err) {
    return res.status(500).json({
      error: err.message,
    });
  }
};

const getHistory = async (req, res) => {
  try {
    const userId = toValidObjectId(req.body?.requestor?.requestorId);
    if (!userId) {
      return res.status(401).json({ detail: 'Not authenticated' });
    }
    const limit = Math.max(1, Math.min(Math.trunc(Number(req.query.limit)) || 20, 100));

    const history = await InstagramPostHistory.find({
      userId,
    })
      .sort({ postedAt: -1 })
      .limit(limit)
      .lean();

    return res.status(200).json(history);
  } catch (err) {
    return res.status(500).json({
      error: err.message,
    });
  }
};

const retryScheduledPost = async (req, res) => {
  try {
    const userId = toValidObjectId(req.body?.requestor?.requestorId);
    if (!userId) {
      return res.status(401).json({ detail: 'Not authenticated' });
    }

    if (!toValidObjectId(req.params.id)) return res.status(400).json({ error: 'Invalid post ID.' });
    const post = await InstagramScheduledPost.findOneAndUpdate(
      { _id: req.params.id, userId, status: 'failed', attempts: { $lt: 3 } },
      { $set: { status: 'scheduled', lastError: null } },
      { new: true },
    );

    if (!post) {
      return res.status(404).json({
        error: 'Scheduled post not found.',
      });
    }

    return res.status(200).json({
      message: 'Post re-queued.',
      post,
    });
  } catch (err) {
    return res.status(500).json({
      error: err.message,
    });
  }
};

module.exports = {
  createPost,
  schedulePost,
  getScheduledPosts,
  deleteScheduledPost,
  getHistory,
  retryScheduledPost,
};
