/**
 * Unit tests for taskHelper (dashboard task data).
 *
 * All models are mocked; ObjectIds are real so `.equals()` / `.toString()` behave as in production.
 * The clock is pinned to Wed 2026-12-09 12:00 PST, so the Pacific week is 2026-12-06 .. 2026-12-12.
 */

jest.mock('../../models/userProfile', () => ({
  findOne: jest.fn(),
  find: jest.fn(),
  findById: jest.fn(),
  aggregate: jest.fn(),
}));
jest.mock('../../models/timeentry', () => ({ find: jest.fn() }));
jest.mock('../../models/team', () => ({ find: jest.fn() }));
jest.mock('../../models/task', () => ({ find: jest.fn() }));
jest.mock('../../models/taskNotification', () => ({ find: jest.fn() }));
jest.mock('../../utilities/permissions', () => ({ hasPermission: jest.fn() }));

const mongoose = require('mongoose');
const userProfile = require('../../models/userProfile');
const timeentry = require('../../models/timeentry');
const team = require('../../models/team');
const Task = require('../../models/task');
const TaskNotification = require('../../models/taskNotification');
const { hasPermission } = require('../../utilities/permissions');
const taskHelperFactory = require('../taskHelper');

const { ObjectId } = mongoose.Types;

const WEEK_START = '2026-12-06';
const WEEK_END = '2026-12-12';

const USER_ID = new ObjectId();
const REQUESTOR_ID = new ObjectId();
const TEAMMATE_ID = new ObjectId();
const OTHER_ID = new ObjectId();

const requestor = (role = 'Volunteer') => ({ requestorId: REQUESTOR_ID.toString(), role });

const profile = (id, overrides = {}) => ({
  _id: id,
  role: 'Volunteer',
  firstName: `First${id.toString().slice(-4)}`,
  lastName: 'Last',
  weeklycommittedHours: 10,
  weeklySummariesCount: 2,
  ...overrides,
});

/** userProfile.find(...).populate(...) chain resolving to `members`. */
const mockTeamMembers = (members) => {
  const populate = jest.fn().mockResolvedValue(members);
  userProfile.find.mockReturnValue({ populate });
  return populate;
};

/** Task.find(...).populate(...) chain resolving to `tasks`. */
const mockTasks = (tasks) => {
  const populate = jest.fn().mockResolvedValue(tasks);
  Task.find.mockReturnValue({ populate });
  return populate;
};

/** A mongoose-like task document with `_doc`, assigned to `resourceIds`. */
const taskDoc = ({ id = new ObjectId(), resourceIds, projectId, taskName = 'Task' }) => {
  const doc = {
    _id: id,
    taskName,
    resources: resourceIds.map((userID) => ({ userID, name: 'resource' })),
  };
  return {
    ...doc,
    _doc: { ...doc },
    wbsId: projectId === undefined ? null : { projectId },
  };
};

/** Permission mock: `owners` is the set of requestorIds (strings) that are owner-like. */
const mockOwnerLike = (...owners) => {
  hasPermission.mockImplementation(async (who) => owners.includes(String(who.requestorId)));
};

let helper;

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.setSystemTime(new Date('2026-12-09T20:00:00Z'));
  jest.spyOn(console, 'log').mockImplementation(() => {});

  helper = taskHelperFactory();

  userProfile.findOne.mockResolvedValue(profile(USER_ID));
  team.find.mockResolvedValue([]);
  timeentry.find.mockResolvedValue([]);
  TaskNotification.find.mockResolvedValue([]);
  mockTasks([]);
  mockTeamMembers([profile(USER_ID)]);
  mockOwnerLike();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('taskHelper.getTasksForTeams', () => {
  describe('user lookup', () => {
    it('returns null when the user is not found or inactive', async () => {
      userProfile.findOne.mockResolvedValue(null);

      const result = await helper.getTasksForTeams(USER_ID.toString(), requestor());

      expect(result).toBeNull();
      expect(userProfile.findOne).toHaveBeenCalledWith(
        { _id: USER_ID, isActive: true },
        expect.any(Object),
      );
      expect(timeentry.find).not.toHaveBeenCalled();
    });

    it('checks dashboard permission for both the requestor and the user', async () => {
      userProfile.findOne.mockResolvedValue(profile(USER_ID, { role: 'Manager' }));

      await helper.getTasksForTeams(USER_ID.toString(), requestor('Administrator'));

      expect(hasPermission).toHaveBeenCalledWith(requestor('Administrator'), 'seeUsersInDashboard');
      expect(hasPermission).toHaveBeenCalledWith(
        { role: 'Manager', requestorId: USER_ID.toString() },
        'seeUsersInDashboard',
      );
    });
  });

  describe('Case 1: requestor and user are both owner-like', () => {
    it('loads every active user with their team names, without querying teams', async () => {
      mockOwnerLike(REQUESTOR_ID.toString(), USER_ID.toString());
      const populate = mockTeamMembers([profile(USER_ID), profile(OTHER_ID)]);

      const result = await helper.getTasksForTeams(USER_ID.toString(), requestor('Owner'));

      expect(userProfile.find).toHaveBeenCalledWith({ isActive: true }, expect.any(Object));
      expect(populate).toHaveBeenCalledWith([{ path: 'teams', select: 'teamName' }]);
      expect(team.find).not.toHaveBeenCalled();
      expect(result.map((r) => r.personId)).toEqual([USER_ID, OTHER_ID]);
    });
  });

  describe('Case 2: only the requestor is owner-like', () => {
    it("loads the user plus everyone on the user's teams", async () => {
      mockOwnerLike(REQUESTOR_ID.toString());
      team.find.mockResolvedValue([
        { members: [{ userId: USER_ID }, { userId: TEAMMATE_ID }] },
        { members: [{ userId: OTHER_ID }] },
      ]);
      mockTeamMembers([profile(USER_ID), profile(TEAMMATE_ID), profile(OTHER_ID)]);

      await helper.getTasksForTeams(USER_ID.toString(), requestor('Administrator'));

      expect(team.find).toHaveBeenCalledWith(
        { 'members.userId': { $in: [USER_ID] } },
        { members: 1 },
      );
      const [query] = userProfile.find.mock.calls[0];
      expect(query.isActive).toBe(true);
      // The user is included once, followed by teammates (not re-added from team lists)
      expect(query._id.$in).toEqual([USER_ID, TEAMMATE_ID, OTHER_ID]);
    });
  });

  describe('Case 3: requestor is not owner-like', () => {
    it('only searches teams shared by the user and the requestor', async () => {
      await helper.getTasksForTeams(USER_ID.toString(), requestor());

      expect(team.find).toHaveBeenCalledWith(
        { 'members.userId': { $all: [USER_ID, REQUESTOR_ID] } },
        { members: 1 },
      );
    });

    it('includes teammates when the user is visible on the shared team', async () => {
      team.find.mockResolvedValue([
        {
          members: [
            { userId: USER_ID, visible: true },
            { userId: REQUESTOR_ID, visible: true },
            { userId: TEAMMATE_ID, visible: false },
          ],
        },
      ]);

      await helper.getTasksForTeams(USER_ID.toString(), requestor());

      const [query] = userProfile.find.mock.calls[0];
      expect(query._id.$in).toEqual([USER_ID, REQUESTOR_ID, TEAMMATE_ID]);
    });

    it('returns only the user when they are hidden and the requestor has no elevated role', async () => {
      team.find.mockResolvedValue([
        {
          members: [
            { userId: USER_ID, visible: false },
            { userId: REQUESTOR_ID, visible: true },
            { userId: TEAMMATE_ID, visible: true },
          ],
        },
      ]);

      await helper.getTasksForTeams(USER_ID.toString(), requestor('Volunteer'));

      const [query] = userProfile.find.mock.calls[0];
      expect(query._id.$in).toEqual([USER_ID]);
    });

    const expectHiddenUserTeammates = async (role) => {
      team.find.mockResolvedValue([
        {
          members: [
            { userId: USER_ID, visible: false },
            { userId: TEAMMATE_ID, visible: true },
          ],
        },
      ]);

      await helper.getTasksForTeams(USER_ID.toString(), requestor(role));

      const [query] = userProfile.find.mock.calls[0];
      expect(query._id.$in).toEqual([USER_ID, TEAMMATE_ID]);
    };

    it('includes teammates of a hidden user for an Owner', async () => {
      await expectHiddenUserTeammates('Owner');
    });

    // Remove .failing when taskHelper uses the canonical elevated role names.
    test.failing.each(['Administrator', 'Core Team'])(
      'includes teammates of a hidden user for %s',
      expectHiddenUserTeammates,
    );

    it('applies visibility per team when there are several shared teams', async () => {
      team.find.mockResolvedValue([
        { members: [{ userId: USER_ID, visible: true }, { userId: TEAMMATE_ID }] },
        { members: [{ userId: USER_ID, visible: false }, { userId: OTHER_ID }] },
      ]);

      await helper.getTasksForTeams(USER_ID.toString(), requestor());

      const [query] = userProfile.find.mock.calls[0];
      expect(query._id.$in).toEqual([USER_ID, TEAMMATE_ID]);
    });
  });

  describe('time entries', () => {
    it("queries this Pacific week's active entries for the loaded members", async () => {
      mockTeamMembers([profile(USER_ID), profile(TEAMMATE_ID)]);

      await helper.getTasksForTeams(USER_ID.toString(), requestor());

      expect(timeentry.find).toHaveBeenCalledWith({
        dateOfWork: { $gte: WEEK_START, $lte: WEEK_END },
        personId: { $in: [USER_ID, TEAMMATE_ID] },
        isActive: { $ne: false },
      });
    });

    it('sums tangible and total seconds per person into hours', async () => {
      mockTeamMembers([profile(USER_ID), profile(TEAMMATE_ID)]);
      timeentry.find.mockResolvedValue([
        { personId: USER_ID, totalSeconds: 3600, isTangible: true },
        { personId: USER_ID, totalSeconds: 1800, isTangible: false },
        { personId: USER_ID, totalSeconds: 5400, isTangible: true },
        { personId: TEAMMATE_ID, totalSeconds: 900, isTangible: false },
      ]);

      const result = await helper.getTasksForTeams(USER_ID.toString(), requestor());
      const user = result.find((r) => r.personId === USER_ID);
      const teammate = result.find((r) => r.personId === TEAMMATE_ID);

      expect(user.totaltangibletime_hrs).toBe(2.5);
      expect(user.totaltime_hrs).toBe(3);
      expect(teammate.totaltangibletime_hrs).toBe(0);
      expect(teammate.totaltime_hrs).toBe(0.25);
    });

    it('reports zero hours for members without time entries', async () => {
      const [row] = await helper.getTasksForTeams(USER_ID.toString(), requestor());

      expect(row.totaltangibletime_hrs).toBe(0);
      expect(row.totaltime_hrs).toBe(0);
    });
  });

  describe('tasks and notifications', () => {
    it('loads tasks for the members without profile pictures and with the WBS project', async () => {
      const populate = mockTasks([]);

      await helper.getTasksForTeams(USER_ID.toString(), requestor());

      expect(Task.find).toHaveBeenCalledWith(
        { 'resources.userID': { $in: [USER_ID] } },
        { 'resources.profilePic': 0 },
      );
      expect(populate).toHaveBeenCalledWith({ path: 'wbsId', select: 'projectId' });
    });

    it("attaches each task to its resources with the WBS's projectId", async () => {
      const projectId = new ObjectId();
      const task = taskDoc({ resourceIds: [USER_ID], projectId, taskName: 'Write tests' });
      mockTasks([task]);

      const [row] = await helper.getTasksForTeams(USER_ID.toString(), requestor());

      expect(row.tasks).toHaveLength(1);
      expect(row.tasks[0]).toMatchObject({ _id: task._id, taskName: 'Write tests', projectId });
    });

    it('leaves projectId undefined when the task has no WBS', async () => {
      mockTasks([taskDoc({ resourceIds: [USER_ID] })]);

      const [row] = await helper.getTasksForTeams(USER_ID.toString(), requestor());

      expect(row.tasks[0].projectId).toBeUndefined();
    });

    it('gives a shared task to every assigned member', async () => {
      mockTeamMembers([profile(USER_ID), profile(TEAMMATE_ID)]);
      const shared = taskDoc({ resourceIds: [USER_ID, TEAMMATE_ID] });
      const own = taskDoc({ resourceIds: [USER_ID] });
      mockTasks([shared, own]);

      const result = await helper.getTasksForTeams(USER_ID.toString(), requestor());
      const user = result.find((r) => r.personId === USER_ID);
      const teammate = result.find((r) => r.personId === TEAMMATE_ID);

      expect(user.tasks.map((t) => t._id)).toEqual([shared._id, own._id]);
      expect(teammate.tasks.map((t) => t._id)).toEqual([shared._id]);
    });

    it('returns an empty task list for members with no tasks', async () => {
      const [row] = await helper.getTasksForTeams(USER_ID.toString(), requestor());

      expect(row.tasks).toEqual([]);
    });

    it("attaches notifications for the task's resources and skips other users'", async () => {
      const task = taskDoc({ resourceIds: [USER_ID] });
      mockTasks([task]);
      const forUser = { taskId: task._id, userId: USER_ID, message: 'changed' };
      const forUser2 = { taskId: task._id, userId: USER_ID, message: 'changed again' };
      const forStranger = { taskId: task._id, userId: OTHER_ID, message: 'not assigned' };
      TaskNotification.find.mockResolvedValue([forUser, forStranger, forUser2]);

      const [row] = await helper.getTasksForTeams(USER_ID.toString(), requestor());

      expect(TaskNotification.find).toHaveBeenCalledWith({ taskId: { $in: [task._id] } });
      expect(row.tasks[0].taskNotifications).toEqual([forUser, forUser2]);
    });

    // Remove .failing when #2310 isolates shared task notifications per assignee.
    test.failing('only shows each assignee their own shared task notifications', async () => {
      mockTeamMembers([profile(USER_ID), profile(TEAMMATE_ID)]);
      const shared = taskDoc({ resourceIds: [USER_ID, TEAMMATE_ID] });
      mockTasks([shared]);
      const forUser = { taskId: shared._id, userId: USER_ID, message: 'first' };
      const forTeammate = { taskId: shared._id, userId: TEAMMATE_ID, message: 'second' };
      TaskNotification.find.mockResolvedValue([forUser, forTeammate]);

      const rows = await helper.getTasksForTeams(USER_ID.toString(), requestor());

      expect(rows).toEqual(
        expect.arrayContaining(
          [forUser, forTeammate].map((notification) =>
            expect.objectContaining({
              personId: notification.userId,
              tasks: [expect.objectContaining({ taskNotifications: [notification] })],
            }),
          ),
        ),
      );
    });

    it('starts each task with an empty notification list', async () => {
      mockTasks([taskDoc({ resourceIds: [USER_ID] })]);

      const [row] = await helper.getTasksForTeams(USER_ID.toString(), requestor());

      expect(row.tasks[0].taskNotifications).toEqual([]);
    });
  });

  describe('result shape', () => {
    it('maps profile fields and fills missing optional fields with null', async () => {
      mockTeamMembers([
        profile(USER_ID, {
          role: 'Manager',
          firstName: 'Ada',
          lastName: 'Lovelace',
          weeklycommittedHours: 15,
          weeklySummariesCount: 4,
        }),
      ]);

      const [row] = await helper.getTasksForTeams(USER_ID.toString(), requestor());

      expect(row).toMatchObject({
        personId: USER_ID,
        role: 'Manager',
        name: 'Ada Lovelace',
        weeklycommittedHours: 15,
        weeklySummaryOption: null,
        weeklySummariesCount: 4,
        totaltangibletime_hrs: 0,
        totaltime_hrs: 0,
        tasks: [],
        timeOffFrom: null,
        timeOffTill: null,
        teamCode: null,
        teams: null,
        adminLinks: null,
      });
    });

    it('passes through optional fields that are set', async () => {
      const teams = [{ _id: new ObjectId(), teamName: 'Alpha' }];
      const adminLinks = [{ Name: 'Dropbox', Link: 'https://example.com' }];
      mockTeamMembers([
        profile(USER_ID, {
          weeklySummaryOption: 'Required',
          timeOffFrom: '2026-12-20',
          timeOffTill: '2026-12-27',
          teamCode: 'A-123',
          teams,
          adminLinks,
        }),
      ]);

      const [row] = await helper.getTasksForTeams(USER_ID.toString(), requestor());

      expect(row).toMatchObject({
        weeklySummaryOption: 'Required',
        timeOffFrom: '2026-12-20',
        timeOffTill: '2026-12-27',
        teamCode: 'A-123',
        teams,
        adminLinks,
      });
    });
  });

  describe('errors', () => {
    it('returns (does not throw) an Error when a query fails', async () => {
      timeentry.find.mockRejectedValue(new Error('db down'));

      const result = await helper.getTasksForTeams(USER_ID.toString(), requestor());

      expect(result).toBeInstanceOf(Error);
      expect(result.message).toContain('db down');
    });

    it('returns an Error when the permission check fails', async () => {
      hasPermission.mockRejectedValue(new Error('permission lookup failed'));

      const result = await helper.getTasksForTeams(USER_ID.toString(), requestor());

      expect(result).toBeInstanceOf(Error);
      expect(userProfile.find).not.toHaveBeenCalled();
    });
  });
});

describe('taskHelper.getTasksForSingleUser', () => {
  it('returns the aggregation result for the user', async () => {
    const rows = [{ personId: USER_ID, tasks: [] }];
    userProfile.aggregate.mockResolvedValue(rows);

    await expect(helper.getTasksForSingleUser(USER_ID)).resolves.toBe(rows);
    expect(userProfile.aggregate).toHaveBeenCalledTimes(1);
  });

  it('matches on the given user id first', () => {
    helper.getTasksForSingleUser(USER_ID);

    const [pipeline] = userProfile.aggregate.mock.calls[0];
    expect(pipeline[0]).toEqual({ $match: { _id: USER_ID } });
  });

  it('adds missed hours to committed hours', () => {
    helper.getTasksForSingleUser(USER_ID);

    const [pipeline] = userProfile.aggregate.mock.calls[0];
    expect(pipeline[1].$project.weeklycommittedHours).toEqual({
      $sum: ['$weeklycommittedHours', { $ifNull: ['$missedHours', 0] }],
    });
  });

  it("filters time entries to this Pacific week's active default entries", () => {
    helper.getTasksForSingleUser(USER_ID);

    const [pipeline] = userProfile.aggregate.mock.calls[0];
    const filterStage = pipeline.find((stage) => stage.$project?.timeEntryData?.$filter);
    expect(filterStage.$project.timeEntryData.$filter.cond.$and).toEqual([
      { $gte: ['$$timeentry.dateOfWork', WEEK_START] },
      { $lte: ['$$timeentry.dateOfWork', WEEK_END] },
      { $in: ['$$timeentry.entryType', ['default', null]] },
      { $ne: ['$$timeentry.isActive', false] },
    ]);
  });

  it('excludes inactive tasks and strips resource profile pictures', () => {
    helper.getTasksForSingleUser(USER_ID);

    const [pipeline] = userProfile.aggregate.mock.calls[0];
    const taskExpressions = pipeline.flatMap((stage) =>
      Object.values(stage).map((expression) => expression?.tasks),
    );
    const filter = taskExpressions
      .map((tasks) => tasks?.$filter ?? tasks?.$map?.input?.$filter)
      .find((candidate) => candidate?.input === '$tasks');
    const { cond, as } = filter;
    // Completed assignments may be retained for badges alongside active tasks.
    expect(cond.$or ?? [cond]).toContainEqual({ $ne: [`$$${as}.isActive`, false] });
    expect(pipeline).toContainEqual(
      expect.objectContaining({
        $project: expect.objectContaining({ 'tasks.resources.profilePic': 0 }),
      }),
    );
  });

  it('converts tracked seconds to hours', () => {
    helper.getTasksForSingleUser(USER_ID);

    const [pipeline] = userProfile.aggregate.mock.calls[0];
    const hoursStage = pipeline.find((stage) => stage.$project?.totaltime_hrs);
    expect(hoursStage.$project.totaltime_hrs).toEqual({ $divide: ['$totalSeconds', 3600] });
    expect(hoursStage.$project.totaltangibletime_hrs).toEqual({
      $divide: ['$tangibletime', 3600],
    });
  });

  it('propagates aggregation errors', async () => {
    userProfile.aggregate.mockRejectedValue(new Error('aggregate failed'));

    await expect(helper.getTasksForSingleUser(USER_ID)).rejects.toThrow('aggregate failed');
  });
});

describe('taskHelper.getUserProfileFirstAndLastName', () => {
  it('returns "First Last" for an existing user', async () => {
    userProfile.findById.mockResolvedValue({ firstName: 'Grace', lastName: 'Hopper' });

    await expect(helper.getUserProfileFirstAndLastName(USER_ID)).resolves.toBe('Grace Hopper');
    expect(userProfile.findById).toHaveBeenCalledWith(USER_ID);
  });

  it('returns a single space when the user does not exist', async () => {
    userProfile.findById.mockResolvedValue(null);

    await expect(helper.getUserProfileFirstAndLastName(USER_ID)).resolves.toBe(' ');
  });

  it('propagates lookup errors', async () => {
    userProfile.findById.mockRejectedValue(new Error('lookup failed'));

    await expect(helper.getUserProfileFirstAndLastName(USER_ID)).rejects.toThrow('lookup failed');
  });
});
