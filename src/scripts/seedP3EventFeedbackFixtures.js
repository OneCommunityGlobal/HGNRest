/*
 * P3-FB-01 manual fixtures.
 *
 * This script is intentionally dry-run by default. It only writes when:
 *   1. --apply is supplied, and
 *   2. P3_FB_FIXTURE_DB_NAME ends with _p3_fb_01_manual.
 *
 * Required environment variables for an apply:
 *   P3_FB_FIXTURE_MONGO_URI=mongodb://127.0.0.1:27018/hgnData_p3_fb_01_manual
 *   P3_FB_FIXTURE_DB_NAME
 *   P3_FB_ELIGIBLE_EMAIL
 *   P3_FB_INELIGIBLE_EMAIL
 *
 * Local-only mode also accepts:
 *   P3_FB_FIXTURE_MONGO_URI=mongodb://127.0.0.1:27018/hgnData_p3_fb_01_manual
 *   P3_FB_CREATE_LOCAL_USERS=true
 *   P3_FB_FIXTURE_PASSWORD=<new local-only password>
 *
 * Two local-only users are created in the isolated database. No feedback records
 * are created, and no shared database is contacted.
 */

/* eslint-disable no-console */
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
require('dotenv').config();

const APPLY_FLAG = '--apply';
const ISOLATED_DB_SUFFIX = '_p3_fb_01_manual';
const MINUTES_PER_HOUR = 60;
const SECONDS_PER_MINUTE = 60;
const MILLISECONDS_PER_SECOND = 1000;
const HOURS_PER_DAY = 24;
const HOUR_MS = MINUTES_PER_HOUR * SECONDS_PER_MINUTE * MILLISECONDS_PER_SECOND;
const DAY_MS = HOURS_PER_DAY * HOUR_MS;
const TWO_DAYS_MS = 2 * DAY_MS;
const BCRYPT_SALT_ROUNDS = 10;
const DEFAULT_MONGO_PORT = 27017;
const LOCAL_MONGO_PORT = 27018;
const EVENT_A_ID = new mongoose.Types.ObjectId('67a000000000000000000001');
const EVENT_B_ID = new mongoose.Types.ObjectId('67a000000000000000000002');
const ELIGIBLE_USER_ID = new mongoose.Types.ObjectId('67a000000000000000000101');
const INELIGIBLE_USER_ID = new mongoose.Types.ObjectId('67a000000000000000000102');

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

const getConfig = () => ({
  targetDbName: process.env.P3_FB_FIXTURE_DB_NAME,
  fixtureUri: process.env.P3_FB_FIXTURE_MONGO_URI,
  createLocalUsers: process.env.P3_FB_CREATE_LOCAL_USERS === 'true',
  fixturePassword: process.env.P3_FB_FIXTURE_PASSWORD,
  eligibleEmail: process.env.P3_FB_ELIGIBLE_EMAIL,
  ineligibleEmail: process.env.P3_FB_INELIGIBLE_EMAIL,
});

const validateApplyConfig = (config) => {
  const requiredKeys = [
    'fixtureUri',
    'targetDbName',
    'fixturePassword',
    'eligibleEmail',
    'ineligibleEmail',
  ];
  const missing = requiredKeys
    .map((key) => [key, config[key]])
    .filter(([, value]) => !value)
    .map(([key]) => key);

  if (missing.length) {
    throw new Error(`Missing fixture configuration: ${missing.join(', ')}`);
  }
  if (!config.targetDbName.endsWith(ISOLATED_DB_SUFFIX)) {
    throw new Error(`Refusing to write: target database must end with ${ISOLATED_DB_SUFFIX}`);
  }
  if (!config.createLocalUsers) {
    throw new Error('Refusing local apply: set P3_FB_CREATE_LOCAL_USERS=true.');
  }

  const parsed = new URL(config.fixtureUri);
  const databaseName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
  const isLocalHost = ['127.0.0.1', 'localhost'].includes(parsed.hostname);
  if (!isLocalHost || Number(parsed.port || DEFAULT_MONGO_PORT) !== LOCAL_MONGO_PORT) {
    throw new Error('Refusing to write: fixture URI must target 127.0.0.1:27018.');
  }
  if (!databaseName.endsWith(ISOLATED_DB_SUFFIX)) {
    throw new Error(`Refusing to write: database must end with ${ISOLATED_DB_SUFFIX}`);
  }
  if (databaseName !== config.targetDbName) {
    throw new Error('Refusing to write: URI database and target database name must match.');
  }
};

const makeLocalUser = ({ id, firstName, lastName, email, password }) => {
  const now = new Date();
  return {
    _id: id,
    firstName,
    lastName,
    email,
    password: bcrypt.hashSync(password, BCRYPT_SALT_ROUNDS),
    resetPwd: '',
    role: 'Participant',
    isActive: true,
    isSet: true,
    finalEmailThreeWeeksSent: false,
    permissions: {
      isAcknowledged: true,
      frontPermissions: [],
      backPermissions: [],
      removedDefaultPermissions: [],
    },
    emailSubscriptions: false,
    createdDate: now,
    startDate: now,
    lastModifiedDate: now,
    timeZone: 'America/Los_Angeles',
  };
};

const makeEvent = (id, title, participant, date) => ({
  _id: id,
  title,
  type: 'Workshop',
  location: 'Virtual',
  startTime: date.toISOString(),
  endTime: new Date(date.getTime() + HOUR_MS).toISOString(),
  date,
  status: 'Need attendees',
  description: `Isolated P3-FB-01 manual fixture: ${title}.`,
  organizer: 'P3-FB-01 Test Organizer',
  resources: [
    {
      _id: new mongoose.Types.ObjectId(),
      name: `${participant.firstName} ${participant.lastName}`,
      userID: participant._id,
      location: 'Virtual',
    },
  ],
  maxAttendees: 10,
  currentAttendees: 1,
  attendeesThreshold: 7,
  isActive: true,
  waitlist: [],
  createdAt: new Date(),
  updatedAt: new Date(),
});

const main = async () => {
  const config = getConfig();

  if (!process.argv.includes(APPLY_FLAG)) {
    console.log('Dry run only. No database was contacted or modified.');
    console.log('Target database name:', process.env.P3_FB_FIXTURE_DB_NAME || '<unset>');
    console.log(
      'Target connection:',
      process.env.P3_FB_FIXTURE_MONGO_URI ? 'runtime-supplied local URI' : 'not configured',
    );
    console.log(
      'Planned writes: 2 local users, 2 events, 2 confirmed registrations, 0 feedback records.',
    );
    console.log('To apply, configure the isolated database variables and pass --apply.');
    return;
  }

  validateApplyConfig(config);

  const target = await connectTo(config.fixtureUri);

  try {
    const targetUsers = target.collection('userProfiles');
    const eligible = makeLocalUser({
      id: ELIGIBLE_USER_ID,
      firstName: 'P3FB',
      lastName: 'Eligible',
      email: config.eligibleEmail,
      password: config.fixturePassword,
    });
    const ineligible = makeLocalUser({
      id: INELIGIBLE_USER_ID,
      firstName: 'P3FB',
      lastName: 'Ineligible',
      email: config.ineligibleEmail,
      password: config.fixturePassword,
    });

    if (!eligible || !ineligible) {
      throw new Error('Both local fixture users must be available.');
    }
    if (String(eligible._id) === String(ineligible._id)) {
      throw new Error('Eligible and ineligible users must be different accounts.');
    }

    await targetUsers.replaceOne({ _id: eligible._id }, eligible, { upsert: true });
    await targetUsers.replaceOne({ _id: ineligible._id }, ineligible, { upsert: true });

    const eventDateA = new Date(Date.now() - DAY_MS);
    const eventDateB = new Date(Date.now() - TWO_DAYS_MS);
    const events = [
      makeEvent(EVENT_A_ID, 'P3-FB-01 Manual Event A', eligible, eventDateA),
      makeEvent(EVENT_B_ID, 'P3-FB-01 Manual Event B', eligible, eventDateB),
    ];

    await target.collection('events').bulkWrite(
      events.map((event) => ({
        replaceOne: { filter: { _id: event._id }, replacement: event, upsert: true },
      })),
    );

    await target.collection('registrations').bulkWrite(
      events.map((event) => ({
        updateOne: {
          filter: { eventId: event._id, userId: eligible._id },
          update: {
            $set: { status: 'confirmed', updatedAt: new Date() },
            $setOnInsert: {
              _id: new mongoose.Types.ObjectId(),
              registrationDate: new Date(),
              createdAt: new Date(),
            },
          },
          upsert: true,
        },
      })),
    );

    console.log(
      JSON.stringify(
        {
          database: config.targetDbName,
          eligibleUserId: String(eligible._id),
          ineligibleUserId: String(ineligible._id),
          eventAId: EVENT_A_ID.toHexString(),
          eventBId: EVENT_B_ID.toHexString(),
        },
        null,
        2,
      ),
    );
  } finally {
    await target.close();
  }
};

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
