const { CronJob } = require('cron');
const pinterestSchedule = require('../models/pinterestSchedule');
const { postPinImmediately } = require('../controllers/socialMediaControllers');
const notifyFailure = require('../utilities/pinterestFailure');

const MAX_ATTEMPTS = 3;
const PROCESSING_TIMEOUT_MS = 15 * 60 * 1000;
const RECOVERY_BATCH_SIZE = 50;

// A stopped worker may have published before losing its database connection.
// Only the worker that transitions the original claim may notify Owners.
async function recoverInterruptedPins(now) {
  const cutoff = new Date(now.getTime() - PROCESSING_TIMEOUT_MS);
  const stale = await pinterestSchedule.find(
    { status: 'processing', processingStartedAt: { $lte: cutoff } },
    '_id processingStartedAt',
    { limit: RECOVERY_BATCH_SIZE, sort: { processingStartedAt: 1 } },
  );
  for (const pin of stale) {
    // eslint-disable-next-line no-await-in-loop
    const result = await pinterestSchedule.updateOne(
      { _id: pin._id, status: 'processing', processingStartedAt: pin.processingStartedAt },
      {
        $set: {
          status: 'failed',
          lastError: 'Publication interrupted. Check Pinterest before retrying.',
        },
        $unset: { retryAt: 1 },
      },
    );
    // eslint-disable-next-line no-await-in-loop
    if (result.modifiedCount) await notifyFailure('Scheduled pin ' + pin._id, true);
  }
}

async function processDuePins() {
  const now = new Date();
  /* eslint-disable no-await-in-loop -- pins are claimed and posted sequentially on purpose */
  while (true) {
    // Atomically claim one due pin so no other run/instance can grab it
    const scheduledPin = await pinterestSchedule.findOneAndUpdate(
      {
        scheduledTime: { $lte: now },
        $or: [{ retryAt: null }, { retryAt: { $lte: now } }],
        status: { $in: [null, 'pending'] },
      },
      { $set: { status: 'processing', processingStartedAt: new Date() } },
      { sort: { scheduledTime: 1 }, new: true },
    );

    if (!scheduledPin) break; // nothing left to do

    const claim = {
      _id: scheduledPin._id,
      status: 'processing',
      processingStartedAt: scheduledPin.processingStartedAt,
    };
    let postData;
    try {
      postData = JSON.parse(scheduledPin.postData);
      await postPinImmediately(postData);
    } catch (err) {
      console.error(`Failed to post scheduled pin ${scheduledPin._id}`);

      // A lost response may mean Pinterest created the pin. Require manual verification.
      const uncertain = Boolean(err?.request && !err.response) || err?.response?.status >= 500;
      const attempts = (scheduledPin.attempts || 0) + 1;
      const terminal = uncertain || attempts >= MAX_ATTEMPTS;
      const result = await pinterestSchedule.updateOne(claim, {
        $set: {
          status: terminal ? 'failed' : 'pending',
          attempts,
          lastError: uncertain ? 'Check Pinterest before retrying' : 'Pinterest publishing failed',
          retryAt: new Date(Date.now() + 60000),
        },
      });
      if (terminal && result.modifiedCount) await notifyFailure(postData?.title, uncertain);
      continue;
    }
    // Never retry a successful post if database cleanup fails.
    await pinterestSchedule.deleteOne(claim);
  }
}

function pinterestScheduleJob() {
  let running = false; // guards against overlap within this process

  const job = new CronJob('* * * * *', async () => {
    if (running) return;
    running = true;
    try {
      await recoverInterruptedPins(new Date());
      await processDuePins();
    } catch (err) {
      console.error('Pinterest schedule job error:', err);
    } finally {
      running = false;
    }
  });

  job.start();
  return job;
}

module.exports = pinterestScheduleJob;
