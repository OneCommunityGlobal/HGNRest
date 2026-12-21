const Task = require('../models/task');
const TaskChangeLog = require('../models/taskChangeLog');
const TaskChangeTracker = require('../middleware/taskChangeTracker');
const taskHistoryHelper = require('./taskHistoryHelper');

const id = (hex) => `64b0000000000000000000${hex}`;

const TASK_A = id('a1');
const TASK_B = id('b1');
const TASK_GONE = id('c1');
const ALICE = id('01');
const BOB = id('02');
const ADMIN = id('99');

// Mongoose query chains used by the helper: find().lean() and find().sort().lean().
const mockFind = (model, resultFor) =>
  jest.spyOn(model, 'find').mockImplementation((filter) => {
    const result = Promise.resolve(resultFor(filter));
    const chain = { lean: () => result, sort: () => chain };
    return chain;
  });

describe('taskHistoryHelper', () => {
  afterEach(() => jest.restoreAllMocks());

  describe('getResolvedAssignments', () => {
    const tasks = [
      {
        _id: TASK_A,
        num: '1.2',
        taskName: 'Write docs',
        modifiedDatetime: new Date('2026-12-15T18:00:00Z'),
        resources: [
          { userID: ALICE, name: 'Alice', completedTask: true },
          { userID: BOB, name: 'Bob', completedTask: false },
        ],
      },
      {
        _id: TASK_B,
        num: '3',
        taskName: 'Old task',
        modifiedDatetime: new Date('2026-12-10T18:00:00Z'),
        resources: [{ userID: BOB, name: 'Bob', completedTask: true }],
      },
    ];

    const logs = [
      {
        taskId: TASK_A,
        userId: ADMIN,
        userName: 'Admin User',
        timestamp: new Date('2026-12-14T16:00:00Z'),
        newValue: { userID: ALICE, name: 'Alice', completedTask: true },
      },
    ];

    test('uses the green-check log for when and who, falling back to the task modified time', async () => {
      mockFind(Task, () => tasks);
      mockFind(TaskChangeLog, () => logs);

      const rows = await taskHistoryHelper.getResolvedAssignments();

      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        action: 'Resolved',
        actionAt: logs[0].timestamp,
        actionBy: { userId: ADMIN, name: 'Admin User' },
        member: { userId: ALICE, name: 'Alice' },
        task: { _id: TASK_A, num: '1.2', taskName: 'Write docs' },
      });
      // Resolved before tracking existed: no log, so who is unknown.
      expect(rows[1]).toMatchObject({
        action: 'Resolved',
        actionAt: tasks[1].modifiedDatetime,
        actionBy: null,
        member: { userId: BOB, name: 'Bob' },
      });
    });

    test('only counts members resolved inside the range', async () => {
      const taskFind = mockFind(Task, () => tasks);
      mockFind(TaskChangeLog, () => logs);
      const startDate = new Date('2026-12-13T08:00:00Z');
      const endDate = new Date('2026-12-20T07:59:59Z');

      const rows = await taskHistoryHelper.getResolvedAssignments({ startDate, endDate });

      expect(rows.map((r) => r.member.name)).toEqual(['Alice']);
      expect(taskFind.mock.calls[0][0]).toEqual({
        'resources.completedTask': true,
        modifiedDatetime: { $gte: startDate },
      });
      await expect(taskHistoryHelper.countResolvedAssignments(startDate, endDate)).resolves.toBe(1);
    });
  });

  describe('getDeletedAssignments', () => {
    test('turns red-X removals in assignment changes into one row per removed member', async () => {
      const logs = [
        {
          taskId: TASK_A,
          userId: ADMIN,
          userName: 'Admin User',
          timestamp: new Date('2026-12-16T12:00:00Z'),
          oldValue: [
            { userID: ALICE, name: 'Alice' },
            { userID: BOB, name: 'Bob' },
          ],
          newValue: [{ userID: ALICE, name: 'Alice' }],
        },
        {
          // A member being added is not a deletion.
          taskId: TASK_A,
          userId: ADMIN,
          userName: 'Admin User',
          timestamp: new Date('2026-12-12T12:00:00Z'),
          oldValue: [{ userID: ALICE, name: 'Alice' }],
          newValue: [
            { userID: ALICE, name: 'Alice' },
            { userID: BOB, name: 'Bob' },
          ],
        },
        {
          taskId: TASK_GONE,
          userId: ADMIN,
          userName: 'Admin User',
          timestamp: new Date('2026-12-11T12:00:00Z'),
          oldValue: [{ userID: BOB, name: 'Bob' }],
          newValue: [],
        },
      ];
      mockFind(TaskChangeLog, () => logs);
      mockFind(Task, () => [{ _id: TASK_A, num: '1.2', taskName: 'Write docs', resources: [] }]);

      const rows = await taskHistoryHelper.getDeletedAssignments();

      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        action: 'Deleted',
        actionAt: logs[0].timestamp,
        actionBy: { userId: ADMIN, name: 'Admin User' },
        member: { userId: BOB, name: 'Bob' },
        task: { _id: TASK_A, taskName: 'Write docs' },
      });
      // The whole task was deleted later: only its id is left.
      expect(rows[1].task).toEqual({ _id: TASK_GONE });
    });

    test('filters change logs by timestamp when a range is given', async () => {
      const logFind = mockFind(TaskChangeLog, () => []);
      const startDate = new Date('2026-12-13T08:00:00Z');
      const endDate = new Date('2026-12-20T07:59:59Z');

      await taskHistoryHelper.getDeletedAssignments({ startDate, endDate });

      expect(logFind.mock.calls[0][0]).toEqual({
        changeType: 'assignment_change',
        timestamp: { $gte: startDate, $lte: endDate },
      });
    });
  });

  describe('getTaskHistory', () => {
    test('merges resolved and deleted rows, newest first', async () => {
      mockFind(Task, (filter) =>
        filter['resources.completedTask']
          ? [
              {
                _id: TASK_B,
                modifiedDatetime: new Date('2026-12-14T00:00:00Z'),
                resources: [{ userID: BOB, name: 'Bob', completedTask: true }],
              },
            ]
          : [],
      );
      mockFind(TaskChangeLog, (filter) =>
        filter.changeType === 'assignment_change'
          ? [
              {
                taskId: TASK_A,
                userId: ADMIN,
                userName: 'Admin User',
                timestamp: new Date('2026-12-16T00:00:00Z'),
                oldValue: [{ userID: ALICE, name: 'Alice' }],
                newValue: [],
              },
              {
                taskId: TASK_A,
                userId: ADMIN,
                userName: 'Admin User',
                timestamp: new Date('2026-12-01T00:00:00Z'),
                oldValue: [{ userID: BOB, name: 'Bob' }],
                newValue: [],
              },
            ]
          : [],
      );

      const rows = await taskHistoryHelper.getTaskHistory();

      expect(rows.map((r) => [r.action, r.member.name])).toEqual([
        ['Deleted', 'Alice'],
        ['Resolved', 'Bob'],
        ['Deleted', 'Bob'],
      ]);
    });
  });
});

describe('TaskChangeTracker green check logging', () => {
  const resource = (userID, name, completedTask) => ({ userID, name, completedTask });

  test('logs one task_resolved change when a member is marked as done', () => {
    const changes = TaskChangeTracker.detectChanges(
      { resources: [resource(ALICE, 'Alice', false), resource(BOB, 'Bob', false)] },
      // The frontend sends userID as a string; the stored task has ObjectIds.
      { resources: [resource(String(ALICE), 'Alice', true), resource(BOB, 'Bob', false)] },
    );

    const resolved = changes.filter((c) => c.type === 'task_resolved');
    expect(resolved).toEqual([
      expect.objectContaining({
        field: 'resources.completedTask',
        newValue: { userID: ALICE, name: 'Alice', completedTask: true },
        description: 'Marked task as done for Alice',
      }),
    ]);
  });

  test('does not log members who were already done or were just added as done', () => {
    const changes = TaskChangeTracker.detectChanges(
      { resources: [resource(ALICE, 'Alice', true)] },
      { resources: [resource(ALICE, 'Alice', true), resource(BOB, 'Bob', true)] },
    );

    expect(changes.filter((c) => c.type === 'task_resolved')).toEqual([]);
  });
});
