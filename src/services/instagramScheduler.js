const InstagramScheduledPost = require('../models/instagramScheduledPost');
const InstagramPostHistory = require('../models/instagramPostHistory');
const getInstagramCredentials = require('./instagramCredentials');
const { publishInstagramPost } = require('./instagramServices');

const runInstagramScheduler = async () => {
  const now = new Date();

  // Allow more than the full video polling and request timeout window.
  await InstagramScheduledPost.updateMany(
    { status: 'publishing', updatedAt: { $lt: new Date(now.getTime() - 30 * 60 * 1000) } },
    {
      $set: {
        status: 'review',
        lastError: 'Publishing interrupted. Check Instagram before reposting.',
      },
    },
  );

  const posts = await InstagramScheduledPost.find({
    status: 'scheduled',
    scheduledTime: {
      $lte: now,
    },
  }).limit(20);

  for (const post of posts) {
    let locked;
    let publishedId;
    try {
      locked = await InstagramScheduledPost.findOneAndUpdate(
        {
          _id: post._id,
          status: 'scheduled',
          scheduledTime: { $lte: now },
        },
        {
          $set: {
            status: 'publishing',
          },
          $inc: {
            attempts: 1,
          },
        },
        {
          new: true,
        },
      );

      if (!locked) {
        continue;
      }

      const { instagramAccountId, accessToken } = await getInstagramCredentials();

      const result = await publishInstagramPost({
        instagramAccountId,
        accessToken,
        caption: locked.caption,
        mediaUrl: locked.mediaUrl,
        mediaType: locked.mediaType,
      });

      publishedId = result.instagramMediaId;
      await InstagramScheduledPost.findByIdAndUpdate(post._id, {
        status: 'published',
        creationId: result.creationId,
        instagramMediaId: result.instagramMediaId,
        permalink: result.permalink,
        lastError: null,
      });

      await InstagramPostHistory.create({
        userId: locked.userId,
        caption: locked.caption,
        mediaUrl: locked.mediaUrl,
        mediaType: locked.mediaType,
        instagramMediaId: result.instagramMediaId,
        permalink: result.permalink,
        postedAt: new Date(),
        status: 'published',
      });
    } catch (err) {
      if (!locked) {
        console.error('[Instagram Scheduler] Could not claim post', post._id);
        continue;
      }
      if (publishedId) {
        // A confirmed publication must never become retryable due to a local write failure.
        console.error('[Instagram] Reconcile published post', post._id, publishedId);
        continue;
      }
      if (err.uncertainCreationId) {
        await InstagramScheduledPost.findByIdAndUpdate(post._id, {
          status: 'review',
          creationId: err.uncertainCreationId,
          lastError: 'Publication could not be confirmed. Check Instagram before reposting.',
        });
        continue;
      }
      console.error(
        `[Instagram Scheduler] Failed ${post._id}:`,
        err.response?.data?.error?.message || err.message,
      );

      await InstagramScheduledPost.findByIdAndUpdate(post._id, {
        status: 'failed',
        lastError: err.response?.data?.error?.message || err.message,
      });

      await InstagramPostHistory.create({
        userId: locked.userId,
        caption: locked.caption,
        mediaUrl: locked.mediaUrl,
        mediaType: locked.mediaType,
        postedAt: new Date(),
        status: 'failed',
        error: err.response?.data?.error?.message || err.message,
      });
    }
  }
};

module.exports = {
  runInstagramScheduler,
};
