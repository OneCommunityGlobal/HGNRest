jest.mock('../../utilities/permissions', () => ({
  hasPermission: jest.fn(),
  canRequestorUpdateUser: jest.fn(),
}));

jest.mock('../../utilities/nodeCache', () =>
  jest.fn(() => ({
    hasCache: jest.fn(() => false),
    getCache: jest.fn(),
    removeCache: jest.fn(),
    setCache: jest.fn(),
    clearByPrefix: jest.fn(),
  })),
);

jest.mock('../../helpers/userHelper', () => () => ({ notifyInfringements: jest.fn() }));
jest.mock('../../models/team', () => ({ updateMany: jest.fn() }));
jest.mock('../../utilities/emailSender', () => jest.fn());

const _ = require('lodash');
const moment = require('moment-timezone');
const { hasPermission, canRequestorUpdateUser } = require('../../utilities/permissions');
const Team = require('../../models/team');
const UserProfile = require('../../models/userProfile');
const userService = require('../../services/userService');
const logger = require('../../startup/logger');
const { PROTECTED_EMAIL_ACCOUNT } = require('../../utilities/constants');
const userProfileController = require('../userProfileController');

const LA = 'America/Los_Angeles';
const NOW = moment.tz('2026-12-16 12:00', LA);

const memberId = '64a0000000000000000000ab';
const callerId = '64a0000000000000000000cd';
const oldTeam = '64b000000000000000000001';
const newTeam = '64b000000000000000000002';
const oldProject = '64c000000000000000000001';
const newProject = '64c000000000000000000002';

// Default permissions that matter for this route
const ADMINISTRATOR = [
  'putUserProfile',
  'putUserProfileImportantInfo',
  'manageAdminLinks',
  'editTeamCode',
  'updateSummaryRequirements',
  'totalValidWeeklySummaries',
];
const OWNER = [...ADMINISTRATOR, 'addDeleteEditOwners'];

// One summary per week, this week first
const weeks = (texts, now = NOW) =>
  texts.map((summary, weeksAgo) => ({
    summary,
    dueDate: moment.tz(now, LA).endOf('week').subtract(weeksAgo, 'weeks').toISOString(),
  }));

const makeProfile = (fields = {}) => {
  const profile = UserProfile.hydrate({
    _id: memberId,
    role: 'Volunteer',
    firstName: 'Stored',
    lastName: 'Member',
    email: 'member@example.org',
    jobTitle: ['Engineer'],
    phoneNumber: ['5550100'],
    privacySettings: { blueSquares: true, email: true, phoneNumber: true },
    location: { userProvided: 'Oakland', coords: { lat: 37, lng: -122 }, country: 'US', city: '' },
    timeZone: LA,
    profilePic: 'data:stored',
    personalLinks: [{ Name: 'Portfolio', Link: 'https://portfolio.example.org' }],
    adminLinks: [{ Name: 'Media Folder', Link: 'https://media.example.org' }],
    mediaUrl: 'https://media.example.org',
    weeklySummaries: weeks(['', 'Last week', 'Two weeks ago', 'Three weeks ago']),
    weeklySummariesCount: 10,
    hoursByCategory: { food: 40 },
    totalTangibleHrs: 40,
    totalIntangibleHrs: 2,
    isFirstTimelog: false,
    isVisible: false,
    bioPosted: 'default',
    bio: 'Stored bio',
    isStartDateManuallyModified: false,
    infringementCount: 2,
    infringements: [],
    permissions: { isAcknowledged: false, frontPermissions: [] },
    filterColor: [],
    teamCode: 'ABCDE',
    weeklySummaryNotReq: false,
    weeklySummaryOption: 'Required',
    startDate: '2026-01-05T08:00:00.000Z',
    weeklycommittedHours: 10,
    weeklycommittedHoursHistory: [{ hours: 10, dateChanged: '2026-01-05T08:00:00.000Z' }],
    missedHours: 0,
    isRehireable: true,
    categoryTangibleHrs: [{ category: 'Food', hrs: 40 }],
    isActive: true,
    teams: [oldTeam],
    projects: [oldProject],
    projectHistory: [oldProject],
    collaborationPreference: 'Zoom',
    timeEntryEditHistory: [
      { date: '2026-12-01T20:00:00.000Z', initialSeconds: 60, newSeconds: 120 },
      { date: '2026-12-02T20:00:00.000Z', initialSeconds: 60, newSeconds: 180 },
    ],
    ...fields,
  });
  profile.save = jest.fn().mockResolvedValue(profile);
  return profile;
};

// The stored profile as a page sends it back, without the generated row ids
const pageCopy = (profile) =>
  JSON.parse(JSON.stringify(profile), (key, value) => (key === '_id' ? undefined : value));

const BASICS = [
  'firstName',
  'lastName',
  'email',
  'jobTitle',
  'phoneNumber',
  'privacySettings',
  'location',
  'timeZone',
  'profilePic',
];
const LINKS_AND_SUMMARIES = [
  'personalLinks',
  'weeklySummaries',
  'mediaUrl',
  'weeklySummariesCount',
];
const SERVER_KEPT = [
  'hoursByCategory',
  'totalTangibleHrs',
  'totalIntangibleHrs',
  'isFirstTimelog',
  'isVisible',
  'bioPosted',
  'bio',
  'isStartDateManuallyModified',
];
const SUMMARY_OPTIONS = ['weeklySummaryNotReq', 'weeklySummaryOption'];
const ROLE_AND_HOURS = [
  'role',
  'startDate',
  'weeklycommittedHours',
  'weeklycommittedHoursHistory',
  'missedHours',
  'isRehireable',
  'categoryTangibleHrs',
];
const STATUS_AND_TEAMS = [
  'isActive',
  'endDate',
  'teams',
  'projects',
  'projectHistory',
  'collaborationPreference',
  'timeEntryEditHistory',
];
const ACKNOWLEDGMENT = 'permissions';
const EVERY_FIELD = [
  ...BASICS,
  ...LINKS_AND_SUMMARIES,
  ...SERVER_KEPT,
  'infringementCount',
  ACKNOWLEDGMENT,
  'adminLinks',
  ...SUMMARY_OPTIONS,
  ...ROLE_AND_HOURS,
  ...STATUS_AND_TEAMS,
];

// A new value for every field the route can save, except the team code
const newValues = () => ({
  firstName: 'New',
  lastName: 'Name',
  email: 'New.Name@example.org',
  jobTitle: ['Lead'],
  phoneNumber: ['5550199'],
  privacySettings: { blueSquares: false, email: false, phoneNumber: false },
  location: { userProvided: 'Austin', coords: { lat: 30, lng: -97 }, country: 'US', city: '' },
  timeZone: 'America/Chicago',
  profilePic: 'data:new',
  personalLinks: [{ Name: 'Blog', Link: 'https://blog.example.org' }],
  adminLinks: [{ Name: 'Media Folder', Link: 'https://new-media.example.org' }],
  mediaUrl: 'https://new-media.example.org',
  weeklySummaries: weeks(['This week', 'Last week', 'Two weeks ago', 'Three weeks ago']),
  weeklySummariesCount: 99,
  hoursByCategory: { food: 999 },
  totalTangibleHrs: 999,
  totalIntangibleHrs: 999,
  isFirstTimelog: true,
  isVisible: true,
  bioPosted: 'posted',
  bio: 'New bio',
  isStartDateManuallyModified: true,
  infringementCount: 7,
  isAcknowledged: true,
  filterColor: ['purple'],
  weeklySummaryNotReq: true,
  weeklySummaryOption: 'Team',
  role: 'Core Team',
  startDate: '2026-02-02',
  weeklycommittedHours: 40,
  missedHours: 5,
  isRehireable: false,
  categoryTangibleHrs: [{ category: 'Food', hrs: 999 }],
  isActive: false,
  endDate: '2026-12-31',
  teams: [newTeam],
  projects: [newProject],
  collaborationPreference: 'Phone',
  timeEntryEditHistory: [],
});

const Project = { updateMany: jest.fn() };

const makeResponse = () => {
  const response = { status: jest.fn(), send: jest.fn(), json: jest.fn() };
  response.status.mockReturnValue(response);
  return response;
};

// Saves the body and reports which stored fields changed, with their new values
const save = async (
  body,
  { profile = makeProfile(), permissions = [], self = false, role = 'Volunteer', url } = {},
) => {
  hasPermission.mockImplementation(async (_requestor, key) => permissions.includes(key));
  const model = { findById: jest.fn().mockResolvedValue(profile) };
  const requestor = {
    requestorId: self ? memberId : callerId,
    role,
    permissions: { frontPermissions: permissions },
  };
  const res = makeResponse();
  const before = profile && pageCopy(profile);

  await userProfileController(model, Project).putUserProfile(
    { params: { userId: url || memberId }, body: { ...body, requestor } },
    res,
  );

  // A removed field counts as changed to null
  const after = profile && { ..._.mapValues(before, () => null), ...pageCopy(profile) };
  const changes = _.omitBy(after, (value, key) => _.isEqual(value, before[key]));
  return { res, model, profile, changes: _.omit(changes, 'lastModifiedDate') };
};

const sorted = (keys) => [...keys].sort();

describe('putUserProfile', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(NOW.toDate());
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    canRequestorUpdateUser.mockResolvedValue(true);
    Team.updateMany.mockResolvedValue({});
    Project.updateMany.mockReturnValue({ exec: () => Promise.resolve({}) });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('saves only the fields each person may change', () => {
    it.each([
      [
        'a Volunteer on their own profile',
        'Volunteer',
        { self: true },
        [...BASICS, ...LINKS_AND_SUMMARIES, ACKNOWLEDGMENT],
      ],
      [
        'an Important Info holder on their own profile',
        'Volunteer',
        { self: true, permissions: ['putUserProfileImportantInfo'] },
        [...BASICS, ...LINKS_AND_SUMMARIES, ACKNOWLEDGMENT, ...STATUS_AND_TEAMS],
      ],
      [
        'an Edit Team Code holder on a Volunteer',
        'Volunteer',
        { permissions: ['editTeamCode'] },
        [],
      ],
      [
        'an Edit Team Code and Important Info holder on a Volunteer',
        'Volunteer',
        { permissions: ['editTeamCode', 'putUserProfileImportantInfo'] },
        STATUS_AND_TEAMS,
      ],
      [
        'a Manage Admin Links holder on a Volunteer',
        'Volunteer',
        { permissions: ['manageAdminLinks'] },
        ['adminLinks', 'personalLinks', 'mediaUrl'],
      ],
      [
        'an Administrator on a Volunteer',
        'Volunteer',
        { role: 'Administrator', permissions: ADMINISTRATOR },
        EVERY_FIELD,
      ],
      [
        'an Administrator on their own profile',
        'Administrator',
        { self: true, role: 'Administrator', permissions: ADMINISTRATOR },
        [
          ...BASICS,
          ...LINKS_AND_SUMMARIES,
          ACKNOWLEDGMENT,
          'adminLinks',
          ...SUMMARY_OPTIONS,
          ...STATUS_AND_TEAMS,
        ],
      ],
      [
        'an Administrator on another Administrator',
        'Administrator',
        { role: 'Administrator', permissions: ADMINISTRATOR },
        [...LINKS_AND_SUMMARIES, 'adminLinks', ...SUMMARY_OPTIONS, ...STATUS_AND_TEAMS],
      ],
      [
        'an Administrator on an Owner',
        'Owner',
        { role: 'Administrator', permissions: ADMINISTRATOR },
        ['adminLinks', ...SUMMARY_OPTIONS],
      ],
      [
        'an Owner on an Administrator',
        'Administrator',
        { role: 'Owner', permissions: OWNER },
        EVERY_FIELD,
      ],
      ['an Owner on an Owner', 'Owner', { role: 'Owner', permissions: OWNER }, EVERY_FIELD],
    ])('%s', async (_name, targetRole, caller, savedFields) => {
      const profile = makeProfile({ role: targetRole });

      const { res, changes } = await save(newValues(), { profile, ...caller });

      expect(res.status).toHaveBeenCalledWith(200);
      expect(profile.save).toHaveBeenCalled();
      expect(sorted(Object.keys(changes))).toEqual(sorted(['filterColor', ...savedFields]));
    });

    it('leaves teams and projects alone when it skips them', async () => {
      const profile = makeProfile({ role: 'Owner' });

      await save(newValues(), { profile, role: 'Administrator', permissions: ADMINISTRATOR });

      expect(Team.updateMany).not.toHaveBeenCalled();
      expect(Project.updateMany).not.toHaveBeenCalled();
    });

    it('moves team and project members when it saves them', async () => {
      await save(newValues(), { role: 'Administrator', permissions: ADMINISTRATOR });

      expect(Team.updateMany).toHaveBeenCalledTimes(2);
      expect(Project.updateMany).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['personalLinks', 'manageAdminLinks'],
      ['mediaUrl', 'manageAdminLinks'],
      ['mediaUrl', 'putUserProfile'],
      ['weeklySummaries', 'putUserProfile'],
    ])('saves %s on an Administrator with %s, but not on an Owner', async (field, permission) => {
      const body = _.pick(newValues(), field);

      const onAdministrator = await save(body, {
        profile: makeProfile({ role: 'Administrator' }),
        permissions: [permission],
      });
      const onOwner = await save(body, {
        profile: makeProfile({ role: 'Owner' }),
        permissions: [permission],
      });

      expect(onAdministrator.changes).toHaveProperty(field);
      expect(onOwner.changes).toEqual({});
    });

    it('lowercases the email an Administrator saves on their own profile', async () => {
      const { changes } = await save(_.pick(newValues(), 'email'), {
        profile: makeProfile({ role: 'Administrator' }),
        self: true,
        role: 'Administrator',
        permissions: ADMINISTRATOR,
      });

      expect(changes).toEqual({ email: 'new.name@example.org' });
    });

    it.each([[{ _id: 'Owner' }], [null], [['Owner']]])(
      'skips a role that is not text (%j)',
      async (role) => {
        const body = { role, lastName: 'Changed' };

        const { res, changes } = await save(body, {
          role: 'Administrator',
          permissions: ADMINISTRATOR,
        });

        expect(res.status).toHaveBeenCalledWith(200);
        expect(changes).toEqual({ lastName: 'Changed' });
      },
    );

    it('keeps a hidden profile hidden without full edit, with or without a role', async () => {
      const permissions = ['editTeamCode', 'putUserProfileImportantInfo'];

      const skipped = await save({ role: 'Core Team' }, { permissions });
      const missing = await save({ isActive: false }, { permissions });

      expect(skipped.changes).toEqual({});
      expect(missing.changes).toEqual({ isActive: false });
    });
  });

  describe('whole page copies', () => {
    it('keeps the values the server updates when a Volunteer saves an older copy', async () => {
      const profile = makeProfile();
      const body = {
        ...pageCopy(profile),
        lastName: 'Changed',
        jobTitle: 'Engineer',
        phoneNumber: '5550100',
        startDate: '2026-01-05',
        hoursByCategory: { food: 12 },
        totalTangibleHrs: 12,
        totalIntangibleHrs: 1.5,
        infringementCount: 1,
        isVisible: true,
        bioPosted: 'requested',
        weeklycommittedHours: 20,
      };

      const { res, changes } = await save(body, { profile, self: true });

      expect(res.status).toHaveBeenCalledWith(200);
      expect(changes).toEqual({ lastName: 'Changed' });
    });

    it('removes only the edit history row on another Administrator', async () => {
      const profile = makeProfile({ role: 'Administrator' });
      const copy = pageCopy(profile);
      const [firstRow] = copy.timeEntryEditHistory;

      const { changes } = await save(
        { ...copy, timeEntryEditHistory: [firstRow] },
        { profile, role: 'Administrator', permissions: ADMINISTRATOR },
      );

      expect(changes).toEqual({ timeEntryEditHistory: [firstRow] });
    });

    it('saves only the color when a bulk color reaches an Owner', async () => {
      const profile = makeProfile({ role: 'Owner' });
      const body = {
        filterColor: ['purple'],
        personalLinks: [],
        firstName: 'Older',
        lastName: 'Copy',
      };

      const { changes } = await save(body, {
        profile,
        role: 'Administrator',
        permissions: ADMINISTRATOR,
      });

      expect(changes).toEqual({ filterColor: ['purple'] });
    });

    it('never saves fields that have their own routes', async () => {
      const body = {
        password: 'x',
        permissions: { frontPermissions: ['addDeleteEditOwners'] },
        identityLocked: true,
        linkedProdEmail: 'other@example.org',
        infringements: [{ date: '2026-12-01', description: 'New' }],
        createdDate: '2020-01-01',
        weeklycommittedHoursHistory: [],
        summarySubmissionDates: ['2026-12-01'],
      };

      // A full edit without a role makes the profile visible
      const { changes } = await save(
        { ...body, role: 'Volunteer' },
        { role: 'Owner', permissions: OWNER },
      );

      expect(changes).toEqual({});
    });
  });

  describe('blue square counter', () => {
    it.each([
      ['on their own profile', { self: true }, 'Owner'],
      [
        'with Important Info on an Administrator',
        { permissions: ['editTeamCode', 'putUserProfileImportantInfo'] },
        'Administrator',
      ],
    ])('saves 0 and skips other values %s', async (_name, caller, targetRole) => {
      const profile = () => makeProfile({ role: targetRole });

      const cleared = await save({ infringementCount: 0 }, { profile: profile(), ...caller });

      expect(cleared.changes).toEqual({ infringementCount: 0 });
      await Promise.all(
        [3, '', null].map(async (infringementCount) => {
          const { changes } = await save({ infringementCount }, { profile: profile(), ...caller });
          expect(changes).toEqual({});
        }),
      );
    });

    it('skips 0 on an Owner without Add/Delete/Edit Owners', async () => {
      const { changes } = await save(
        { infringementCount: 0 },
        {
          profile: makeProfile({ role: 'Owner' }),
          role: 'Administrator',
          permissions: ADMINISTRATOR,
        },
      );

      expect(changes).toEqual({});
    });
  });

  describe('summary count', () => {
    const saveSummaries = async (stored, sent, options = {}) => {
      const profile = makeProfile({ weeklySummaries: stored, ...options.fields });
      const body = { weeklySummaries: sent, weeklySummariesCount: 99 };
      await save(body, { profile, self: true, ...options });
      return profile.weeklySummariesCount;
    };

    it.each([
      ['fills this week', ['', 'B', 'C', 'D'], ['A', 'B', 'C', 'D'], 11],
      ['fills an older week', ['A', '', 'C', 'D'], ['A', 'B', 'C', 'D'], 11],
      ['fills two weeks', ['', '', 'C', 'D'], ['A', 'B', 'C', 'D'], 12],
      ['edits a filled week', ['A', 'B', 'C', 'D'], ['A2', 'B', 'C', 'D'], 10],
      ['clears a week', ['A', 'B', 'C', 'D'], ['', 'B', 'C', 'D'], 9],
      ['moves a summary to an empty week', ['A', '', 'C', 'D'], ['', 'A', 'C', 'D'], 10],
      ['moves a summary onto a filled week', ['A', 'B', 'C', 'D'], ['', 'A', 'C', 'D'], 9],
      ['changes nothing', ['A', 'B', 'C', 'D'], ['A', 'B', 'C', 'D'], 10],
    ])('follows the weeks when a save %s', async (_name, stored, sent, count) => {
      expect(await saveSummaries(weeks(stored), weeks(sent))).toBe(count);
    });

    it('adds one after a week is filled, cleared and filled again', async () => {
      const profile = makeProfile();
      const send = (texts) => save({ weeklySummaries: weeks(texts) }, { profile, self: true });

      await send(['A', 'Last week', 'Two weeks ago', 'Three weeks ago']);
      await send(['', 'Last week', 'Two weeks ago', 'Three weeks ago']);
      await send(['A', 'Last week', 'Two weeks ago', 'Three weeks ago']);

      expect(profile.weeklySummariesCount).toBe(11);
    });

    it.each([
      ['null', null, 1],
      ['missing', undefined, 1],
      ['negative', -3, 0],
    ])('starts from 0 or stops at 0 when the stored count is %s', async (_name, stored, count) => {
      const fields = { weeklySummariesCount: stored };

      expect(
        await saveSummaries(weeks(['', 'B', 'C', 'D']), weeks(['A', 'B', 'C', 'D']), { fields }),
      ).toBe(count);
    });

    it('never goes below 0', async () => {
      const profile = makeProfile({ weeklySummariesCount: 1 });

      await save({ weeklySummaries: weeks(['', '', '', '']) }, { profile, self: true });
      expect(profile.weeklySummariesCount).toBe(0);

      await save({ weeklySummaries: weeks(['', 'B', 'C', 'D']) }, { profile, self: true });
      expect(profile.weeklySummariesCount).toBe(3);
    });

    it('drops with the weeks a report row leaves out', async () => {
      const stored = weeks(['A', 'B', 'C', 'D']);

      expect(await saveSummaries(stored, [stored[0]])).toBe(7);
      expect(await saveSummaries(stored, [null, stored[1]])).toBe(7);
      expect(await saveSummaries(stored, [])).toBe(6);
      expect(await saveSummaries(stored, null)).toBe(6);
    });

    it('counts each week once', async () => {
      const [thisWeek, lastWeek, twoWeeksAgo] = weeks(['A', 'B', 'C']);
      const blank = { ...thisWeek, summary: '' };
      const stored = [blank, lastWeek, twoWeeksAgo];

      const twoForOneWeek = [thisWeek, { ...thisWeek, summary: 'A2' }, lastWeek, twoWeeksAgo];
      expect(await saveSummaries(stored, twoForOneWeek)).toBe(11);

      const storedTwice = [blank, thisWeek, lastWeek, twoWeeksAgo];
      expect(await saveSummaries(storedTwice, storedTwice)).toBe(10);
    });

    it('does not count a future week', async () => {
      const nextWeek = {
        summary: 'Early',
        dueDate: moment.tz(NOW, LA).endOf('week').add(1, 'week').toISOString(),
      };
      const three = weeks(['', 'B', 'C']);
      const four = weeks(['A', 'B', 'C', 'D']);

      expect(await saveSummaries(three, [nextWeek, ...three])).toBe(10);
      // The list keeps 4 entries, so the future one pushes a filled week out
      expect(await saveSummaries(four, [nextWeek, ...four])).toBe(9);
    });

    it.each([undefined, null, 'not a date'])(
      'counts an entry with the due date %s as this week',
      async (dueDate) => {
        const stored = weeks(['', 'B', 'C']);
        const sent = [{ summary: 'A', dueDate }, ...stored.slice(1)];

        expect(await saveSummaries(stored, sent)).toBe(11);
      },
    );

    describe('with 99 sent for one week of summaries', () => {
      const oneWeek = weeks(['A']);

      // 99 = as sent, 10 = as stored, 8 = 3 filled weeks became 1
      it.each([
        ['an Administrator on a Volunteer', 99, 'Volunteer', { permissions: ADMINISTRATOR }],
        [
          'an Administrator on another Administrator',
          99,
          'Administrator',
          { permissions: ADMINISTRATOR },
        ],
        [
          'an Administrator on their own profile',
          99,
          'Administrator',
          { self: true, permissions: ADMINISTRATOR },
        ],
        ['an Administrator on an Owner', 10, 'Owner', { permissions: ADMINISTRATOR }],
        ['an Owner on an Owner', 99, 'Owner', { permissions: OWNER }],
        ['an Edit User Profile holder', 8, 'Volunteer', { permissions: ['putUserProfile'] }],
        ['an Edit Team Code holder', 10, 'Volunteer', { permissions: ['editTeamCode'] }],
      ])('%s saves %i', async (_name, count, targetRole, caller) => {
        const profile = makeProfile({ role: targetRole });

        await save({ weeklySummaries: oneWeek, weeklySummariesCount: 99 }, { profile, ...caller });

        expect(profile.weeklySummariesCount).toBe(count);
      });

      it('keeps the stored count when only the count is sent without the permission', async () => {
        const { changes } = await save({ weeklySummariesCount: 99 }, { self: true });

        expect(changes).toEqual({});
      });

      it('keeps the stored count when a person who may set it sends none', async () => {
        const profile = makeProfile();

        await save({ weeklySummaries: oneWeek }, { profile, permissions: ADMINISTRATOR });

        expect(profile.weeklySummariesCount).toBe(10);
      });

      it('looks up the permission only when summaries or a count are sent', async () => {
        const lookups = () =>
          hasPermission.mock.calls.filter(([, key]) => key === 'totalValidWeeklySummaries').length;

        await save({ firstName: 'New' }, { self: true });
        expect(lookups()).toBe(0);

        await save({ weeklySummaries: oneWeek }, { self: true });
        expect(lookups()).toBe(1);
      });
    });

    // Due dates get old when the weekly job has not run
    describe('when the weekly job missed some weeks', () => {
      const weeksAgo = (count) => moment.tz(NOW, LA).subtract(count, 'weeks');
      const [thisWeek] = weeks(['']);

      it.each([1, 2, 3, 4, 20])(
        'stays the same when nothing is changed (%i weeks)',
        async (count) => {
          const stored = weeks(['A', 'B', 'C', 'D'], weeksAgo(count));

          expect(await saveSummaries(stored, weeks(['A', 'B', 'C', 'D']))).toBe(10);
        },
      );

      it.each([4, 20])('adds one for the first new summary (%i weeks)', async (count) => {
        const stored = weeks(['A', 'B', 'C', 'D'], weeksAgo(count));

        expect(await saveSummaries(stored, weeks(['New', 'B', 'C', 'D']))).toBe(11);
      });

      it.each([2, 3, 4, 20])(
        'adds one for the first new summary after the weekly job ran again (%i weeks)',
        async (count) => {
          const stored = [thisWeek, ...weeks(['A', 'B', 'C'], weeksAgo(count))];

          expect(await saveSummaries(stored, weeks(['New', 'A', 'B', 'C']))).toBe(11);
        },
      );
    });

    describe('around Saturday midnight in Los Angeles', () => {
      const saturday = moment.tz('2026-12-19 23:50', LA);
      const sunday = moment.tz('2026-12-20 00:10', LA);

      const openedOnSaturday = [
        ['changes nothing', ['A', 'B', 'C', 'D'], ['A', 'B', 'C', 'D'], 10],
        ['fills the week that just ended', ['', 'B', 'C', 'D'], ['A', 'B', 'C', 'D'], 11],
        ['fills the week before', ['A', '', 'C', 'D'], ['A', 'B', 'C', 'D'], 11],
        ['clears the oldest week', ['A', 'B', 'C', 'D'], ['A', 'B', 'C', ''], 10],
        ['fills the oldest week', ['A', 'B', 'C', ''], ['A', 'B', 'C', 'D'], 10],
      ];

      beforeEach(() => jest.setSystemTime(sunday.toDate()));

      it.each(openedOnSaturday)(
        'a form opened on Saturday %s, before the weekly job runs',
        async (_name, stored, sent, count) => {
          expect(await saveSummaries(weeks(stored, saturday), weeks(sent, saturday))).toBe(count);
        },
      );

      it.each(openedOnSaturday)(
        'a form opened on Saturday %s, after the weekly job ran',
        async (_name, stored, sent, count) => {
          const shifted = weeks(['', ...stored.slice(0, 3)], sunday);

          expect(await saveSummaries(shifted, weeks(sent, saturday))).toBe(count);
        },
      );

      it('drops when an older form removes the summary of the new week', async () => {
        const stored = weeks(['New', 'A', 'B', 'C'], sunday);

        expect(await saveSummaries(stored, weeks(['A', 'B', 'C', 'D'], saturday))).toBe(9);
      });

      // The form reads the texts by position, so each one moves to the next week
      it.each([
        ['nothing is changed', ['A', 'B', 'C', 'D'], ['A', 'B', 'C', 'D'], 10],
        ['this week is written over', ['A', 'B', 'C', 'D'], ['New', 'B', 'C', 'D'], 10],
        ['an empty week is filled', ['', 'B', 'C', 'D'], ['New', 'B', 'C', 'D'], 11],
      ])(
        'counts only new summaries when a form opens before the weekly job and %s',
        async (_name, stored, sent, count) => {
          expect(await saveSummaries(weeks(stored, saturday), weeks(sent, sunday))).toBe(count);
        },
      );

      it('does not count this week when the device clock is already on Sunday', async () => {
        jest.setSystemTime(moment.tz('2026-12-19 23:58', LA).toDate());

        expect(
          await saveSummaries(
            weeks(['', 'B', 'C', 'D'], saturday),
            weeks(['A', 'B', 'C', 'D'], sunday),
          ),
        ).toBe(10);
      });

      it('uses one time for the whole save', async () => {
        const clock = jest.spyOn(moment, 'now');
        clock.mockReturnValueOnce(saturday.valueOf()).mockReturnValue(sunday.valueOf());
        const list = weeks(['A', 'B', 'C', 'D'], saturday);

        expect(await saveSummaries(list, list)).toBe(10);
      });
    });

    // The form counts older weeks back in the browser's own time zone
    it.each([
      ['2027-11-10 12:00', 'Asia/Kolkata'],
      ['2027-11-10 12:00', 'America/New_York'],
      ['2027-11-17 12:00', 'Asia/Kolkata'],
      ['2027-03-17 12:00', 'Asia/Kolkata'],
      ['2027-03-17 12:00', 'America/New_York'],
    ])('adds one around a clock change (%s, %s)', async (time, zone) => {
      const now = moment.tz(time, LA);
      jest.setSystemTime(now.toDate());
      const formWeeks = (texts) =>
        texts.map((summary, weeksAgo) => ({
          summary,
          dueDate: now.clone().endOf('week').tz(zone).subtract(weeksAgo, 'weeks').toISOString(),
        }));

      expect(
        await saveSummaries(weeks(['', 'B', 'C', 'D'], now), formWeeks(['A', 'B', 'C', 'D'])),
      ).toBe(11);
    });

    it('is part of the notice for a protected account', async () => {
      const notice = new Promise((resolve) => {
        jest.spyOn(logger, 'logInfo').mockImplementation((_message, data) => resolve(data));
      });
      jest.spyOn(userService, 'getUserFullNameAndEmailById').mockResolvedValue({
        firstName: 'Stored',
        lastName: 'Member',
        email: 'member@example.org',
      });
      const fields = { email: PROTECTED_EMAIL_ACCOUNT[0] };

      await saveSummaries(weeks(['', 'B', 'C', 'D']), weeks(['A', 'B', 'C', 'D']), { fields });

      expect(JSON.parse((await notice).updatedObjectString)).toHaveProperty(
        'weeklySummariesCount',
        11,
      );
    });
  });

  describe('access checks', () => {
    it('refuses a person with no reason to save before it loads the profile', async () => {
      const { res, model } = await save(newValues());

      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.send).toHaveBeenCalledWith('You are not authorized to update this user');
      expect(model.findById).not.toHaveBeenCalled();
    });

    it('checks protected accounts on the stored id', async () => {
      canRequestorUpdateUser.mockImplementation(async (_requestorId, id) => id !== memberId);

      const { res, profile, changes } = await save(newValues(), {
        url: memberId.toUpperCase(),
        role: 'Administrator',
        permissions: ADMINISTRATOR,
      });

      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.send).toHaveBeenCalledWith('You are not authorized to update this user');
      expect(profile.save).not.toHaveBeenCalled();
      expect(changes).toEqual({});
    });

    it('returns 404 for an unknown user', async () => {
      const { res } = await save(newValues(), { profile: null, permissions: ADMINISTRATOR });

      expect(res.status).toHaveBeenCalledWith(404);
    });

    it.each(['Owner', 'owner', ' OWNER '])(
      'refuses to give someone the role "%s" without Add/Delete/Edit Owners',
      async (role) => {
        const { res, model } = await save({ role }, { permissions: ADMINISTRATOR });

        expect(res.status).toHaveBeenCalledWith(403);
        expect(model.findById).not.toHaveBeenCalled();
      },
    );

    it('makes someone an Owner with Add/Delete/Edit Owners', async () => {
      const { res, changes } = await save({ role: 'Owner' }, { role: 'Owner', permissions: OWNER });

      expect(res.status).toHaveBeenCalledWith(200);
      expect(changes).toMatchObject({ role: 'Owner' });
    });

    it('saves a new team code only with Edit Team Code', async () => {
      const allowed = await save({ teamCode: 'NEWCODE' }, { permissions: ['editTeamCode'] });
      const refused = await save({ teamCode: 'NEWCODE' }, { permissions: ['manageAdminLinks'] });

      expect(allowed.changes).toEqual({ teamCode: 'NEWCODE' });
      expect(refused.res.status).toHaveBeenCalledWith(403);
      expect(refused.changes).toEqual({});
    });

    it('knows the person on their own profile when the address has capital letters', async () => {
      const { changes } = await save(_.pick(newValues(), 'firstName'), {
        url: memberId.toUpperCase(),
        self: true,
        permissions: ['editTeamCode'],
      });

      expect(changes).toEqual({ firstName: 'New' });
    });

    it('answers with the same body when it skips fields', async () => {
      const { res } = await save(newValues(), { permissions: ['editTeamCode'] });

      expect(Object.keys(res.json.mock.calls[0][0])).toEqual([
        '_id',
        'filterColor',
        'projects',
        'teams',
      ]);
    });
  });
});
