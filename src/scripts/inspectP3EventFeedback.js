/* eslint-disable no-console */
const mongoose = require('mongoose');
require('dotenv').config();

const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i;
const ISOLATED_DB_SUFFIX = '_p3_fb_01_manual';
const MAX_EVENTS_TO_PRINT = 20;
const DEFAULT_MONGO_PORT = 27017;
const LOCAL_MONGO_PORT = 27018;

const getLocalFixtureUri = () => {
  const uri = process.env.P3_FB_FIXTURE_MONGO_URI;
  if (!uri) throw new Error('P3_FB_FIXTURE_MONGO_URI is required for the local inspector.');

  const parsed = new URL(uri);
  const databaseName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
  const isLocalHost = ['127.0.0.1', 'localhost'].includes(parsed.hostname);
  if (!isLocalHost || Number(parsed.port || DEFAULT_MONGO_PORT) !== LOCAL_MONGO_PORT) {
    throw new Error('Refusing to inspect: the inspector only accepts MongoDB on 127.0.0.1:27018.');
  }
  if (!databaseName.endsWith(ISOLATED_DB_SUFFIX)) {
    throw new Error(`Refusing to inspect: database must end with ${ISOLATED_DB_SUFFIX}.`);
  }
  return uri;
};

const connectTo = (uri) =>
  new Promise((resolve, reject) => {
    const connection = mongoose.createConnection(uri, {
      useNewUrlParser: true,
      useUnifiedTopology: true,
    });
    // Sonar requires explicit handling of the returned thenable-like value.
    // eslint-disable-next-line no-void
    void connection.once('open', () => resolve(connection));
    // eslint-disable-next-line no-void
    void connection.once('error', reject);
  });

const asObjectId = (value) => {
  if (!value || !OBJECT_ID_PATTERN.test(value)) return null;
  return new mongoose.Types.ObjectId(value);
};

const main = async () => {
  const eventId = asObjectId(process.env.P3_FB_EVENT_ID);
  const requestorId = process.env.P3_FB_REQUESTOR_ID;
  const connection = await connectTo(getLocalFixtureUri());

  try {
    const eventQuery = eventId ? { _id: eventId } : { isActive: true };
    const events = await connection
      .collection('events')
      .find(eventQuery, {
        projection: { _id: 1, title: 1, date: 1, isActive: 1, 'resources.userID': 1 },
      })
      .limit(MAX_EVENTS_TO_PRINT)
      .toArray();

    const feedbackQuery = eventId
      ? { eventId, ...(requestorId ? { createdBy: requestorId } : {}) }
      : null;
    const feedback = feedbackQuery
      ? await connection
          .collection('eventfeedbacks')
          .find(feedbackQuery, {
            projection: {
              _id: 1,
              eventId: 1,
              createdBy: 1,
              rating: 1,
              comments: 1,
              createdAt: 1,
              updatedAt: 1,
            },
          })
          .sort({ createdAt: -1 })
          .toArray()
      : [];

    console.log(
      JSON.stringify(
        {
          events: events.map((event) => ({
            id: String(event._id),
            title: event.title,
            date: event.date,
            isActive: event.isActive,
            participantIds: (event.resources || []).map((resource) => String(resource.userID)),
          })),
          feedback: feedback.map((item) => ({
            id: String(item._id),
            eventId: String(item.eventId),
            createdBy: String(item.createdBy),
            rating: item.rating,
            comments: item.comments,
            createdAt: item.createdAt,
            updatedAt: item.updatedAt,
          })),
        },
        null,
        2,
      ),
    );
  } finally {
    await connection.close();
  }
};

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
