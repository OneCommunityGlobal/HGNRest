const mongoose = require('mongoose');
// eslint-disable-next-line import/no-extraneous-dependencies
const { MongoMemoryServer } = require('mongodb-memory-server');
const UserProfile = require('../models/userProfile');
const Task = require('../models/task');
const TimeEntries = require('../models/timeentry');

// getHoursStats / getTotalHoursWorked look up who logged time in the period
beforeEach(() => {
  jest.spyOn(TimeEntries, 'distinct').mockResolvedValue([]);
});
const overviewReportHelper = require('./overviewReportHelper');

// const makeSut = () => {
//   const { getVolunteerNumberStats } = overviewReportHelper();

//   return { getVolunteerNumberStats };
// };

describe('overviewReportHelper tests', () => {
  describe('getRoleDistributionStats', () => {
    afterEach(() => jest.restoreAllMocks());

    test('returns the active-volunteer role distribution', async () => {
      const roles = [{ _id: 'Volunteer', count: 2 }];
      const aggregateSpy = jest.spyOn(UserProfile, 'aggregate').mockResolvedValue(roles);

      const result = await overviewReportHelper().getRoleDistributionStats();

      expect(aggregateSpy).toHaveBeenCalledWith([
        { $match: { isActive: true } },
        { $group: { _id: '$role', count: { $sum: 1 } } },
      ]);
      expect(result).toBe(roles);
    });
  });

  describe('getTasksStats date boundaries', () => {
    afterEach(() => jest.restoreAllMocks());

    test('filters the non-comparison totals by the selected date range', async () => {
      const startDate = new Date('2026-07-19T00:00:00-07:00');
      const endDate = new Date('2026-07-25T23:59:00-07:00');
      const aggregateSpy = jest.spyOn(Task, 'aggregate').mockResolvedValue([]);

      const { getTasksStats } = overviewReportHelper();
      await getTasksStats(startDate, endDate);

      expect(aggregateSpy).toHaveBeenCalledWith([
        { $match: { modifiedDatetime: { $gte: startDate, $lte: endDate } } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]);
    });
  });

  describe('getTasksStats status counts', () => {
    const startDate = new Date('2026-07-19T00:00:00-07:00');
    const endDate = new Date('2026-07-25T23:59:00-07:00');
    const comparisonStartDate = new Date('2026-07-12T00:00:00-07:00');
    const comparisonEndDate = new Date('2026-07-18T23:59:00-07:00');

    afterEach(() => jest.restoreAllMocks());

    test('counts Active and Started tasks as assigned when comparison is off', async () => {
      const stats = [
        { _id: 'Active', count: 3 },
        { _id: 'Started', count: 2 },
        { _id: 'Complete', count: 4 },
        { _id: 'Not Started', count: 7 },
      ];
      jest.spyOn(Task, 'aggregate').mockResolvedValue(stats);

      const { getTasksStats } = overviewReportHelper();
      const result = await getTasksStats(startDate, endDate);

      expect(result).toEqual({
        active: { current: 5 },
        complete: { current: 4 },
        raw: { current: stats },
      });
    });

    test('counts Active and Started tasks as assigned in both comparison ranges', async () => {
      const current = [
        { _id: 'Active', count: 3 },
        { _id: 'Started', count: 2 },
        { _id: 'Complete', count: 4 },
        { _id: 'Not Started', count: 7 },
      ];
      const comparison = [
        { _id: 'Started', count: 4 },
        { _id: 'Complete', count: 2 },
      ];
      const aggregateSpy = jest
        .spyOn(Task, 'aggregate')
        .mockResolvedValue([{ current, comparison }]);

      const { getTasksStats } = overviewReportHelper();
      const result = await getTasksStats(
        startDate,
        endDate,
        comparisonStartDate,
        comparisonEndDate,
      );

      expect(result).toEqual({
        active: { current: 5, percentage: 0.25 },
        complete: { current: 4, percentage: 1 },
        raw: { current, comparison },
      });
      const { $facet } = aggregateSpy.mock.calls[0][0][0];
      expect($facet.current[0]).toEqual({
        $match: { modifiedDatetime: { $gte: startDate, $lte: endDate } },
      });
      expect($facet.comparison[0]).toEqual({
        $match: { modifiedDatetime: { $gte: comparisonStartDate, $lte: comparisonEndDate } },
      });
    });

    test('returns zero counts when the comparison aggregation is empty', async () => {
      jest.spyOn(Task, 'aggregate').mockResolvedValue([]);

      const { getTasksStats } = overviewReportHelper();
      const result = await getTasksStats(
        startDate,
        endDate,
        comparisonStartDate,
        comparisonEndDate,
      );

      expect(result).toEqual({
        active: { current: 0, percentage: 0 },
        complete: { current: 0, percentage: 0 },
        raw: { current: [], comparison: [] },
      });
    });

    test('treats a missing comparison range as zero counts', async () => {
      const current = [
        { _id: 'Active', count: 1 },
        { _id: 'Complete', count: 2 },
      ];
      jest.spyOn(Task, 'aggregate').mockResolvedValue([{ current }]);

      const { getTasksStats } = overviewReportHelper();
      const result = await getTasksStats(
        startDate,
        endDate,
        comparisonStartDate,
        comparisonEndDate,
      );

      expect(result).toEqual({
        active: { current: 1, percentage: 'No Comparison Data' },
        complete: { current: 2, percentage: 'No Comparison Data' },
        raw: { current, comparison: [] },
      });
    });
  });

  describe('getVolunteerNumberStats deactivated volunteers date filter', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    test('filters deactivated volunteers by endDate within the selected reporting period', async () => {
      const startDate = new Date('2026-04-26T07:00:00.000Z');
      const endDate = new Date('2026-05-03T06:59:00.000Z');

      let aggregationPipeline;

      jest.spyOn(UserProfile, 'aggregate').mockImplementation(async (pipeline) => {
        aggregationPipeline = pipeline;

        return [
          {
            activeVolunteers: [],
            mentors: [],
            newVolunteers: [],
            deactivatedVolunteers: [],
          },
        ];
      });

      const { getVolunteerNumberStats } = overviewReportHelper();

      await getVolunteerNumberStats(startDate, endDate);

      const deactivatedMatch = aggregationPipeline[0].$facet.deactivatedVolunteers[0].$match;

      expect(deactivatedMatch).toEqual({
        isActive: false,
        endDate: {
          $gte: startDate,
          $lte: endDate,
        },
      });
    });
  });

  describe('getHoursStats date boundaries', () => {
    const originalTimezone = process.env.TZ;

    afterEach(() => {
      process.env.TZ = originalTimezone;
      jest.restoreAllMocks();
    });

    test.each(['UTC', 'America/New_York', 'Asia/Tokyo'])(
      'uses the same current, previous, and custom date boundaries in %s',
      async (timezone) => {
        process.env.TZ = timezone;

        const entries = [
          { dateOfWork: '2026-07-04', totalSeconds: 50 * 3600 },
          { dateOfWork: '2026-07-05', totalSeconds: 5 * 3600 },
          { dateOfWork: '2026-07-11', totalSeconds: 6 * 3600 },
          { dateOfWork: '2026-07-12', totalSeconds: 50 * 3600 },
          { dateOfWork: '2026-07-18', totalSeconds: 50 * 3600 },
          { dateOfWork: '2026-07-19', totalSeconds: 5 * 3600 },
          { dateOfWork: '2026-07-25', totalSeconds: 6 * 3600 },
          { dateOfWork: '2026-07-26', totalSeconds: 5 * 3600 },
          { dateOfWork: '2026-07-31', totalSeconds: 6 * 3600 },
          { dateOfWork: '2026-08-01', totalSeconds: 50 * 3600 },
        ];

        jest.spyOn(UserProfile, 'aggregate').mockImplementation(async (pipeline) => {
          const conditions = pipeline[3].$project.timeEntries.$filter.cond.$and;
          const startDate = conditions[0].$gte[1];
          const endDate = conditions[1].$lte[1];
          return [
            {
              _id: 'volunteer-id',
              timeEntries: entries.filter(
                (entry) => entry.dateOfWork >= startDate && entry.dateOfWork <= endDate,
              ),
            },
          ];
        });

        const { getHoursStats } = overviewReportHelper();
        const ranges = [
          ['2026-07-26', '2026-07-31'], // Current week
          ['2026-07-19', '2026-07-25'], // Previous week
          ['2026-07-05', '2026-07-11'], // Custom range
        ];

        const results = await Promise.all(
          ranges.map(([startDate, endDate]) => getHoursStats(startDate, endDate)),
        );

        results.forEach((result) => {
          expect(result).toEqual([
            { _id: '10', count: 0 },
            { _id: '20', count: 1 },
            { _id: '30', count: 0 },
            { _id: '30+', count: 0 },
          ]);
        });
      },
    );
  });

  describe('getHoursStats brackets', () => {
    afterEach(() => jest.restoreAllMocks());

    // One past week (Sun Jul 19 - Sat Jul 25, 2026); each user logs `hours` on one day.
    const runWithUsers = async (hoursPerUser) => {
      const aggregateSpy = jest.spyOn(UserProfile, 'aggregate').mockResolvedValue(
        hoursPerUser.map((hours, i) => ({
          _id: `user-${i}`,
          timeEntries: [{ dateOfWork: '2026-07-21', totalSeconds: Math.round(hours * 3600) }],
        })),
      );
      const result = await overviewReportHelper().getHoursStats('2026-07-19', '2026-07-25');
      return { result, pipeline: aggregateSpy.mock.calls[0][0] };
    };

    test('uses non-overlapping 2-decimal brackets: 0.01-10, 10.01-20, 20.01-30, over 30', async () => {
      const { result } = await runWithUsers([
        0.01, // 0.01-10
        10, // 0.01-10 (upper edge)
        10.004, // shows as 10.00 on the Leaderboard -> 0.01-10
        10.01, // 10.01-20
        20, // 10.01-20
        20.01, // 20.01-30
        30, // 20.01-30
        30.01, // over 30
        45, // over 30
        60, // over 30
      ]);

      expect(result).toEqual([
        { _id: '10', count: 3 },
        { _id: '20', count: 2 },
        { _id: '30', count: 2 },
        { _id: '30+', count: 3 },
      ]);
    });

    test('does not count volunteers who logged 0.00 hours', async () => {
      const { result } = await runWithUsers([0, 0.001, 5]);

      expect(result).toEqual([
        { _id: '10', count: 1 },
        { _id: '20', count: 0 },
        { _id: '30', count: 0 },
        { _id: '30+', count: 0 },
      ]);
    });

    test('excludes deleted (inactive) time entries, like Total Hours Worked and the Leaderboard', async () => {
      const { pipeline } = await runWithUsers([5]);
      const conditions = pipeline[3].$project.timeEntries.$filter.cond.$and;

      expect(conditions).toContainEqual({ $ne: ['$$entry.isActive', false] });
    });
  });

  describe('getTotalHoursWorked date boundaries', () => {
    const originalTimezone = process.env.TZ;

    afterEach(() => {
      process.env.TZ = originalTimezone;
      jest.restoreAllMocks();
    });

    test.each(['UTC', 'America/New_York', 'America/Los_Angeles', 'Asia/Tokyo'])(
      'uses the exact inclusive date strings in %s',
      async (timezone) => {
        process.env.TZ = timezone;
        let appliedStartDate;
        let appliedEndDate;
        const entries = [
          { dateOfWork: '2026-07-18', totalSeconds: 50 * 3600 },
          { dateOfWork: '2026-07-19', totalSeconds: 5 * 3600 },
          { dateOfWork: '2026-07-25', totalSeconds: 6 * 3600 },
          { dateOfWork: '2026-07-26', totalSeconds: 50 * 3600 },
        ];

        jest.spyOn(UserProfile, 'aggregate').mockImplementation(async (pipeline) => {
          const conditions = pipeline[2].$project.timeEntryData.$filter.cond.$and;
          const [startCondition, endCondition] = conditions;
          [, appliedStartDate] = startCondition.$gte;
          [, appliedEndDate] = endCondition.$lte;
          const totalSeconds = entries
            .filter(
              (entry) => entry.dateOfWork >= appliedStartDate && entry.dateOfWork <= appliedEndDate,
            )
            .reduce((total, entry) => total + entry.totalSeconds, 0);
          return [{ totaltime_hrs: totalSeconds / 3600 }];
        });

        const { getTotalHoursWorked } = overviewReportHelper();
        const result = await getTotalHoursWorked('2026-07-19', '2026-07-25');

        expect(appliedStartDate).toBe('2026-07-19');
        expect(appliedEndDate).toBe('2026-07-25');
        expect(result).toEqual({ current: 11 });
      },
    );

    it("never excludes 'person' entryType time entries from worked hours (regression: previously excluded via $not/$nin, undercounting Total Hours Worked)", async () => {
      let conditions;
      jest.spyOn(UserProfile, 'aggregate').mockImplementation(async (pipeline) => {
        const stage = pipeline.find((s) => s.$project?.timeEntryData?.$filter);
        if (stage) conditions = stage.$project.timeEntryData.$filter.cond.$and;
        return [{ totaltime_hrs: 0 }];
      });

      const { getTotalHoursWorked } = overviewReportHelper();
      await getTotalHoursWorked('2026-07-19', '2026-07-25');

      expect(conditions).toBeDefined();
      const entryTypeConditions = conditions.filter((cond) =>
        JSON.stringify(cond).includes('$$timeentry.entryType'),
      );
      entryTypeConditions.forEach((cond) => {
        // No exclusion ($not / $nin) on entryType...
        expect(JSON.stringify(cond)).not.toMatch(/"\$not"|"\$nin"/);
        // ...and any inclusion list must contain 'person'.
        if (cond.$in) expect(cond.$in[1]).toEqual(expect.arrayContaining(['person']));
      });
      // Inactive (deleted) time entries are still skipped.
      expect(conditions).toContainEqual({ $ne: ['$$timeentry.isActive', false] });
    });
  });

  // Runs the real aggregation against seeded data, so the inclusion/exclusion rules are
  // exercised by MongoDB rather than asserted on the pipeline shape. Hours are distinct
  // powers of two so a wrong total points straight at the rule that broke.
  describe('getTotalHoursWorked inclusion rules against real data', () => {
    let mongoServer;

    beforeAll(async () => {
      // The library's default MongoDB 4.0 has no build for current Ubuntu CI runners, and
      // MongoDB 7+ dropped the library's default ephemeralForTest engine, so pin both.
      mongoServer = await MongoMemoryServer.create({
        binary: { version: '8.0.4' },
        instance: { storageEngine: 'wiredTiger' },
      });
      await mongoose.connect(mongoServer.getUri(), {
        useNewUrlParser: true,
        useUnifiedTopology: true,
      });
    });

    // The file-level stub makes TimeEntries.distinct return [], which would hide the
    // "deactivated later but logged time in the period" rule. Query the seeded data instead.
    beforeEach(() => TimeEntries.distinct.mockRestore());

    afterAll(async () => {
      await mongoose.disconnect();
      await mongoServer?.stop();
    });

    it('matches the leaderboard rules and keeps hours of users deactivated later', async () => {
      const volunteerId = new mongoose.Types.ObjectId();
      const zeroCommitmentMentorId = new mongoose.Types.ObjectId();
      const deactivatedLaterId = new mongoose.Types.ObjectId();
      const deactivatedOnlyDeletedEntryId = new mongoose.Types.ObjectId();
      const deactivatedOutsideRangeId = new mongoose.Types.ObjectId();

      const inactiveVolunteer = (_id) => ({
        _id,
        isActive: false,
        role: 'Volunteer',
        weeklycommittedHours: 10,
      });
      await mongoose.connection
        .collection('userProfiles')
        .insertMany([
          { _id: volunteerId, isActive: true, role: 'Volunteer', weeklycommittedHours: 10 },
          { _id: zeroCommitmentMentorId, isActive: true, role: 'Mentor', weeklycommittedHours: 0 },
          inactiveVolunteer(deactivatedLaterId),
          inactiveVolunteer(deactivatedOnlyDeletedEntryId),
          inactiveVolunteer(deactivatedOutsideRangeId),
        ]);

      const entry = (personId, hours, overrides = {}) => ({
        personId,
        dateOfWork: '2026-09-01',
        totalSeconds: hours * 3600,
        entryType: 'default',
        isActive: true,
        ...overrides,
      });
      const legacyEntryWithoutIsActive = entry(volunteerId, 32);
      delete legacyEntryWithoutIsActive.isActive;

      await mongoose.connection.collection('timeEntries').insertMany([
        entry(volunteerId, 1), // included: default entry
        entry(volunteerId, 2, { entryType: 'person' }), // included
        entry(volunteerId, 4, { entryType: 'team' }), // included
        entry(volunteerId, 8, { entryType: 'project' }), // included
        entry(volunteerId, 16, { isActive: false }), // excluded: inactive entry
        legacyEntryWithoutIsActive, // included: missing isActive is not "false"
        entry(volunteerId, 64, { dateOfWork: '2026-08-29' }), // excluded: before range
        entry(volunteerId, 128, { dateOfWork: '2026-09-06' }), // excluded: after range
        entry(zeroCommitmentMentorId, 256), // included: 0-hr mentors count like the leaderboard
        entry(deactivatedLaterId, 512), // included: deactivated later, logged time in range
        entry(deactivatedOnlyDeletedEntryId, 1024, { isActive: false }), // excluded: deleted entry
        entry(deactivatedOutsideRangeId, 2048, { dateOfWork: '2026-08-29' }), // excluded: out of range
      ]);

      const result = await overviewReportHelper().getTotalHoursWorked('2026-08-30', '2026-09-05');

      expect(result).toEqual({ current: 1 + 2 + 4 + 8 + 32 + 256 + 512 });
    });
  });
});

// describe('overviewReportHelper method tests', () => {
//   const startDate = '2024-05-26T00:00:00Z';
//   const endDate = '2024-06-02T00:00:00Z';
//
//   describe('getVolunteerNumberStats method', () => {
//     test('it should call the aggregation method on UserProfile', async () => {
//       const { getVolunteerNumberStats } = makeSut();
//       const aggregateSpy = jest.spyOn(UserProfile, 'aggregate').mockImplementationOnce(() => null);
//
//       await getVolunteerNumberStats(startDate, endDate);
//
//       expect(aggregateSpy).toHaveBeenCalled();
//     });
//
//     test('it should call the aggregation query with the correct parameters', async () => {
//       const { getVolunteerNumberStats } = makeSut();
//       const aggregateSpy = jest.spyOn(UserProfile, 'aggregate').mockImplementationOnce(() => null);
//
//       await getVolunteerNumberStats(startDate, endDate);
//
//       expect(aggregateSpy).toHaveBeenCalled();
//       expect(aggregateSpy).toHaveBeenCalledWith([
//         {
//           $facet: {
//             activeVolunteers: [{ $match: { isActive: true } }, { $count: 'activeVolunteersCount' }],
//
//             newVolunteers: [
//               {
//                 $match: {
//                   createdDate: {
//                     $gte: startDate,
//                     $lte: endDate,
//                   },
//                 },
//               },
//               { $count: 'newVolunteersCount' },
//             ],
//
//             deactivatedVolunteers: [
//               {
//                 $match: {
//                   $and: [
//                     { lastModifiedDate: { $gte: startDate } },
//                     { lastModifiedDate: { $lte: endDate } },
//                     { isActive: false },
//                   ],
//                 },
//               },
//             ],
//           },
//         },
//       ]);
//     });
//   });
// });

describe('getTotalActiveTeamCount', () => {
  // eslint-disable-next-line global-require
  const Team = require('../models/team');

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('uses the Team Stats definition: active teams with 2+ active members', async () => {
    const aggregateSpy = jest.spyOn(Team, 'aggregate').mockResolvedValue([{ totalTeams: 211 }]);
    const { getTotalActiveTeamCount } = overviewReportHelper();

    const result = await getTotalActiveTeamCount('2026-10-04', '2026-10-10');

    expect(result).toEqual({ current: 211 });
    expect(aggregateSpy.mock.calls[0][0]).toEqual(
      expect.arrayContaining([{ $match: { activeMembersCount: { $gte: 2 } } }]),
    );
  });

  it('returns current and comparison counts when comparison dates are given', async () => {
    jest
      .spyOn(Team, 'aggregate')
      .mockResolvedValueOnce([{ totalTeams: 10 }])
      .mockResolvedValueOnce([{ totalTeams: 8 }]);
    const { getTotalActiveTeamCount } = overviewReportHelper();

    const result = await getTotalActiveTeamCount(
      '2026-10-04',
      '2026-10-10',
      '2026-09-27',
      '2026-10-03',
    );

    expect(result.current).toBe(10);
    expect(result.comparison).toBe(8);
    expect(result).toHaveProperty('percentage');
  });

  it('returns 0 when no team qualifies', async () => {
    jest.spyOn(Team, 'aggregate').mockResolvedValue([]);
    const { getTotalActiveTeamCount } = overviewReportHelper();

    const result = await getTotalActiveTeamCount('2026-10-04', '2026-10-10');

    expect(result).toEqual({ current: 0 });
  });
});

describe('getCommittedHoursStats', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const mockUsers = (users) =>
    jest.spyOn(UserProfile, 'find').mockReturnValue({ lean: jest.fn().mockResolvedValue(users) });

  it('groups active volunteers into upper-limit committed-hours buckets', async () => {
    const findSpy = mockUsers(
      [1, 5, 10, 11, 20, 21, 30, 31, 35, 40, 41, 60].map((h) => ({ weeklycommittedHours: h })),
    );
    const { getCommittedHoursStats } = overviewReportHelper();

    const result = await getCommittedHoursStats();

    expect(result).toEqual([
      { _id: '10', count: 3 },
      { _id: '20', count: 2 },
      { _id: '30', count: 2 },
      { _id: '40', count: 3 },
      { _id: '40+', count: 2 },
    ]);
    expect(findSpy).toHaveBeenCalledWith(
      { isActive: true, weeklycommittedHours: { $gte: 1 }, role: { $ne: 'Mentor' } },
      'weeklycommittedHours',
    );
  });

  it('returns every bucket with a zero count when there are no volunteers', async () => {
    mockUsers([]);
    const { getCommittedHoursStats } = overviewReportHelper();

    const result = await getCommittedHoursStats();

    expect(result).toEqual([
      { _id: '10', count: 0 },
      { _id: '20', count: 0 },
      { _id: '30', count: 0 },
      { _id: '40', count: 0 },
      { _id: '40+', count: 0 },
    ]);
  });
});

describe('getTotalSummariesSubmitted', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns the current count with no comparison percentage when comparison dates are omitted', async () => {
    jest.spyOn(UserProfile, 'aggregate').mockResolvedValue([{ totalSummaries: 12 }]);

    const { getTotalSummariesSubmitted } = overviewReportHelper();
    const result = await getTotalSummariesSubmitted('2026-01-01', '2026-01-31');

    expect(result).toEqual({ count: 12 });
  });

  it('returns 0 when the aggregation returns no matching documents', async () => {
    jest.spyOn(UserProfile, 'aggregate').mockResolvedValue([]);

    const { getTotalSummariesSubmitted } = overviewReportHelper();
    const result = await getTotalSummariesSubmitted('2026-01-01', '2026-01-31');

    expect(result).toEqual({ count: 0 });
  });

  it('returns a comparisonPercentage when comparison dates are provided', async () => {
    const aggregateSpy = jest
      .spyOn(UserProfile, 'aggregate')
      .mockResolvedValueOnce([{ totalSummaries: 20 }])
      .mockResolvedValueOnce([{ totalSummaries: 10 }]);

    const { getTotalSummariesSubmitted } = overviewReportHelper();
    const result = await getTotalSummariesSubmitted(
      '2026-02-01',
      '2026-02-28',
      '2026-01-01',
      '2026-01-31',
    );

    expect(aggregateSpy).toHaveBeenCalledTimes(2);
    expect(result.count).toBe(20);
    expect(result.comparisonPercentage).toBeDefined();
  });
});

describe('getTotalSummariesSubmitted matches the Weekly Summaries Report', () => {
  // eslint-disable-next-line global-require
  const { getReportUserMatch } = require('../utilities/weeklySummaryReportScope');

  afterEach(() => jest.restoreAllMocks());

  const getPipeline = async (...dates) => {
    const aggregateSpy = jest.spyOn(UserProfile, 'aggregate').mockResolvedValue([]);
    await overviewReportHelper().getTotalSummariesSubmitted(...dates);
    return aggregateSpy.mock.calls[0][0];
  };

  it('uses full Pacific-time days in winter (PST, UTC-8)', async () => {
    const pipeline = await getPipeline('2026-12-06', '2026-12-12');
    const cond = pipeline[1].$project.summaryCount.$size.$filter.cond.$and;

    expect(cond[0].$gte[1]).toEqual(new Date('2026-12-06T08:00:00.000Z'));
    expect(cond[1].$lte[1]).toEqual(new Date('2026-12-13T07:59:59.999Z'));
  });

  it('uses full Pacific-time days in summer (PDT, UTC-7)', async () => {
    const pipeline = await getPipeline('2026-07-05', '2026-07-11');
    const cond = pipeline[1].$project.summaryCount.$size.$filter.cond.$and;

    expect(cond[0].$gte[1]).toEqual(new Date('2026-07-05T07:00:00.000Z'));
    expect(cond[1].$lte[1]).toEqual(new Date('2026-07-12T06:59:59.999Z'));
  });

  it('counts the same users the Weekly Summaries Report lists', async () => {
    const pipeline = await getPipeline('2026-12-06', '2026-12-12');

    expect(pipeline[0].$match).toEqual(
      getReportUserMatch(
        new Date('2026-12-06T08:00:00.000Z'),
        new Date('2026-12-13T07:59:59.999Z'),
      ),
    );
  });

  it('groups summaries by the week they were written for (dueDate), not uploadDate', async () => {
    const pipeline = await getPipeline('2026-12-06', '2026-12-12');
    const conditionText = JSON.stringify(pipeline[1].$project.summaryCount.$size.$filter.cond);

    expect(conditionText).toContain('$$summary.dueDate');
    expect(conditionText).not.toContain('uploadDate');
  });

  describe('against a real MongoDB', () => {
    // eslint-disable-next-line global-require
    const { MongoClient } = require('mongodb');

    let mongoServer;
    let client;
    let collection;

    // Week of Sun Dec 6 - Sat Dec 12, 2026 (Pacific). Due dates are the end of each week.
    const DUE_THIS_WEEK = new Date('2026-12-13T07:59:59.999Z');
    const DUE_LAST_WEEK = new Date('2026-12-06T07:59:59.999Z');
    const DUE_NEXT_WEEK = new Date('2026-12-20T07:59:59.999Z');

    beforeAll(async () => {
      // Always an isolated test server, never the application database.
      mongoServer = await MongoMemoryServer.create();
      client = await MongoClient.connect(mongoServer.getUri(), { useUnifiedTopology: true });
      collection = client.db('total_summaries_regression').collection('userProfiles');

      await collection.insertMany([
        {
          name: 'active, submitted on time',
          isActive: true,
          weeklySummaries: [
            { dueDate: DUE_NEXT_WEEK, summary: '' },
            {
              dueDate: DUE_THIS_WEEK,
              summary: '<p>Done</p>',
              uploadDate: new Date('2026-12-10T18:00:00Z'),
            },
            {
              dueDate: DUE_LAST_WEEK,
              summary: '<p>Earlier week, but uploaded late into this week</p>',
              uploadDate: new Date('2026-12-07T18:00:00Z'),
            },
          ],
        },
        {
          name: 'active, submitted late (uploaded the following Sunday)',
          isActive: true,
          weeklySummaries: [
            {
              dueDate: DUE_THIS_WEEK,
              summary: '<p>Late</p>',
              uploadDate: new Date('2026-12-13T18:00:00Z'),
            },
          ],
        },
        {
          name: 'active, legacy summary without uploadDate',
          isActive: true,
          weeklySummaries: [{ dueDate: DUE_THIS_WEEK, summary: '<p>Legacy</p>' }],
        },
        {
          name: 'active, did not submit',
          isActive: true,
          weeklySummaries: [{ dueDate: DUE_THIS_WEEK, summary: '   ' }],
        },
        {
          name: 'paused',
          isActive: false,
          inactiveReason: 'Paused',
          endDate: new Date('2026-12-09T18:00:00Z'),
          weeklySummaries: [{ dueDate: DUE_THIS_WEEK, summary: '<p>Paused</p>' }],
        },
        {
          name: 'left during the week',
          isActive: false,
          inactiveReason: 'SeparatedWithNotice',
          endDate: new Date('2026-12-09T18:00:00Z'),
          weeklySummaries: [{ dueDate: DUE_THIS_WEEK, summary: '<p>Final week</p>' }],
        },
        {
          name: 'left months ago',
          isActive: false,
          inactiveReason: 'SeparatedWithNotice',
          endDate: new Date('2026-08-01T18:00:00Z'),
          weeklySummaries: [{ dueDate: DUE_THIS_WEEK, summary: '<p>Stale</p>' }],
        },
        { name: 'active, no summaries array', isActive: true },
      ]);
    });

    afterAll(async () => {
      if (client) await client.close();
      if (mongoServer) await mongoServer.stop();
    });

    it('counts exactly the summaries the report shows for the week', async () => {
      const pipeline = await getPipeline('2026-12-06', '2026-12-12');
      const [result] = await collection.aggregate(pipeline).toArray();

      // On time + late + legacy + left during the week.
      expect(result.totalSummaries).toBe(4);
    });
  });
});

describe('getTeamMembersCount', () => {
  afterEach(() => jest.restoreAllMocks());

  // Same filters as the Active Volunteers card (getVolunteerNumberStats).
  const ACTIVE_VOLUNTEER_FILTERS = {
    isActive: true,
    weeklycommittedHours: { $gte: 1 },
    role: { $ne: 'Mentor' },
  };
  const facetResult = (total, inTeam) => [
    { totalMembers: [{ count: total }], inTeam: [{ count: inTeam }] },
  ];
  const endDate = new Date('2026-11-21T23:59:59Z');
  const comparisonEndDate = new Date('2026-11-14T23:59:59Z');

  it('counts the current period with the Active Volunteers filters (no createdDate filter)', async () => {
    const aggregateSpy = jest
      .spyOn(UserProfile, 'aggregate')
      .mockResolvedValueOnce(facetResult(2596, 1000))
      .mockResolvedValueOnce(facetResult(2548, 961));

    const { getTeamMembersCount } = overviewReportHelper();
    const result = await getTeamMembersCount(endDate, comparisonEndDate);

    expect(aggregateSpy.mock.calls[0][0][0].$match).toEqual(ACTIVE_VOLUNTEER_FILTERS);
    expect(result.inTeam.count).toBe(1000);
    expect(result.notInTeam.count).toBe(1596);
    expect(result.inTeam.count + result.notInTeam.count).toBe(2596);
  });

  it('still limits the comparison period to members created by its end date', async () => {
    const aggregateSpy = jest
      .spyOn(UserProfile, 'aggregate')
      .mockResolvedValueOnce(facetResult(2596, 1000))
      .mockResolvedValueOnce(facetResult(2548, 961));

    const { getTeamMembersCount } = overviewReportHelper();
    await getTeamMembersCount(endDate, comparisonEndDate);

    expect(aggregateSpy.mock.calls[1][0][0].$match).toEqual({
      ...ACTIVE_VOLUNTEER_FILTERS,
      $or: [{ createdDate: { $exists: false } }, { createdDate: { $lte: comparisonEndDate } }],
    });
  });
});
