const mongoose = require('mongoose');
// eslint-disable-next-line import/no-extraneous-dependencies
const { MongoMemoryServer } = require('mongodb-memory-server');
const overviewReportHelper = require('./overviewReportHelper');

const { ObjectId } = mongoose.Types;

const HOUR = 3600;

describe('getVolunteersCompletedAssignedHours matches the Leaderboard definition', () => {
  let mongoServer;
  const { getVolunteersCompletedAssignedHours } = overviewReportHelper();

  const user = {
    metTangible: new ObjectId(),
    intangibleOnly: new ObjectId(),
    deactivatedButWorked: new ObjectId(),
    coreTeamShortOfMissed: new ObjectId(),
    coreTeamMetWithMissed: new ObjectId(),
    zeroCommitment: new ObjectId(),
    inactiveEntryOnly: new ObjectId(),
    comparisonPeriodMet: new ObjectId(),
  };

  beforeAll(async () => {
    // Same pinned binary/engine as toolAvailabilityController.test.js: the library's default
    // MongoDB 4.0 has no build for current Ubuntu CI runners, and MongoDB 7+ dropped the
    // library's default ephemeralForTest engine.
    mongoServer = await MongoMemoryServer.create({
      binary: { version: '8.0.4' },
      instance: { storageEngine: 'wiredTiger' },
    });
    await mongoose.connect(mongoServer.getUri(), {
      useNewUrlParser: true,
      useUnifiedTopology: true,
    });

    const { db } = mongoose.connection;
    await db.collection('userProfiles').insertMany([
      { _id: user.metTangible, isActive: true, weeklycommittedHours: 10 },
      { _id: user.intangibleOnly, isActive: true, weeklycommittedHours: 10 },
      { _id: user.deactivatedButWorked, isActive: false, weeklycommittedHours: 10 },
      {
        _id: user.coreTeamShortOfMissed,
        isActive: true,
        weeklycommittedHours: 10,
        missedHours: 5,
      },
      { _id: user.coreTeamMetWithMissed, isActive: true, weeklycommittedHours: 10, missedHours: 5 },
      { _id: user.zeroCommitment, isActive: true, weeklycommittedHours: 0 },
      { _id: user.inactiveEntryOnly, isActive: true, weeklycommittedHours: 5 },
      { _id: user.comparisonPeriodMet, isActive: true, weeklycommittedHours: 5 },
    ]);

    await db.collection('timeEntries').insertMany([
      // Meets commitment exactly on tangible time alone
      {
        personId: user.metTangible,
        dateOfWork: '2026-09-22',
        totalSeconds: 10 * HOUR,
        isTangible: true,
        isActive: true,
      },
      // Logs enough hours, but all intangible — must not count toward tangible commitment
      {
        personId: user.intangibleOnly,
        dateOfWork: '2026-09-22',
        totalSeconds: 10 * HOUR,
        isTangible: false,
        isActive: true,
      },
      // Deactivated user who still logged tangible hours in the period — excluded by
      // population (the Leaderboard never shows deactivated users at all)
      {
        personId: user.deactivatedButWorked,
        dateOfWork: '2026-09-22',
        totalSeconds: 10 * HOUR,
        isTangible: true,
        isActive: true,
      },
      // Core Team member with a 5-hour missedHours carryover: needs 15, only logs 12
      {
        personId: user.coreTeamShortOfMissed,
        dateOfWork: '2026-09-22',
        totalSeconds: 12 * HOUR,
        isTangible: true,
        isActive: true,
      },
      // Same situation, but logs exactly the raised 15-hour requirement
      {
        personId: user.coreTeamMetWithMissed,
        dateOfWork: '2026-09-22',
        totalSeconds: 15 * HOUR,
        isTangible: true,
        isActive: true,
      },
      // weeklycommittedHours: 0 user still logs hours — must never count (excluded entirely)
      {
        personId: user.zeroCommitment,
        dateOfWork: '2026-09-22',
        totalSeconds: 10 * HOUR,
        isTangible: true,
        isActive: true,
      },
      // Enough tangible hours to meet the 5-hour commitment, but the entry itself is
      // soft-deleted (isActive: false) — must be excluded from the sum
      {
        personId: user.inactiveEntryOnly,
        dateOfWork: '2026-09-22',
        totalSeconds: 5 * HOUR,
        isTangible: true,
        isActive: false,
      },
      // Meets commitment, but in the comparison week rather than the selected week
      {
        personId: user.comparisonPeriodMet,
        dateOfWork: '2026-09-13',
        totalSeconds: 5 * HOUR,
        isTangible: true,
        isActive: true,
      },
    ]);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  test('counts only active users who met tangible hours against commitment plus missedHours', async () => {
    const result = await getVolunteersCompletedAssignedHours(
      '2026-09-20',
      '2026-09-26',
      undefined,
      undefined,
    );

    // Only metTangible and coreTeamMetWithMissed qualify this week:
    // - intangibleOnly: tangible time is 0, never meets commitment
    // - deactivatedButWorked: excluded by population (isActive: true only)
    // - coreTeamShortOfMissed: 12 < 10 + 5 missedHours
    // - zeroCommitment: excluded entirely (weeklycommittedHours < 1)
    // - inactiveEntryOnly: its only entry is isActive: false, so 0 tangible seconds
    // - comparisonPeriodMet: its entry falls outside this week's range
    expect(result.count).toBe(2);
  });

  test('uses the same rule for the comparison period and computes growth', async () => {
    const result = await getVolunteersCompletedAssignedHours(
      '2026-09-20',
      '2026-09-26',
      '2026-09-13',
      '2026-09-19',
    );

    // Current week: metTangible + coreTeamMetWithMissed = 2
    // Comparison week: comparisonPeriodMet = 1
    expect(result.count).toBe(2);
    expect(result.comparisonPercentage).toBe(1); // (2 - 1) / 1 = +100%
  });
});
