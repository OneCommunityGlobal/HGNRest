/* eslint-disable no-console */
const mongoose = require('mongoose');
require('dotenv').config();

const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i;
const MAX_EVENTS_TO_PRINT = 20;

const buildUri = (dbName) => {
  const cluster = process.env.cluster ? process.env.cluster.split(':')[0] : '';
  return `mongodb+srv://${encodeURIComponent(process.env.user)}:${encodeURIComponent(
    process.env.password,
  )}@${cluster}/${dbName}?retryWrites=true&w=majority&appName=P3FBReadOnlyInspector`;
};

const connectTo = (uri) =>
  new Promise((resolve, reject) => {
    const connection = mongoose.createConnection(uri, {
      useNewUrlParser: true,
      useUnifiedTopology: true,
    });
    connection.once('open', () => resolve(connection));
    connection.once('error', reject);
  });

const asObjectId = (value) => {
  if (!value || !OBJECT_ID_PATTERN.test(value)) return null;
  return new mongoose.Types.ObjectId(value);
};

const main = async () => {
  const eventId = asObjectId(process.env.P3_FB_EVENT_ID);
  const requestorId = process.env.P3_FB_REQUESTOR_ID;
  const connection = await connectTo(buildUri(process.env.dbName));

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
