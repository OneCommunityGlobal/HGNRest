jest.mock('../../models/taskChangeLog', () => ({
  create: jest.fn(),
  updateMany: jest.fn(),
}));

const TaskChangeLog = require('../../models/taskChangeLog');
const TaskChangeTracker = require('../taskChangeTracker');

const user = { _id: 'user-1', firstName: 'Jane', lastName: 'Doe', email: 'jane@example.com' };
const makeReq = (body = {}) => ({ body });

const throwingId = () => ({
  toString() {
    throw new Error('bad id');
  },
});

const emptyTask = {
  taskName: '',
  priority: null,
  status: undefined,
  dueDatetime: null,
  estimatedHours: 0,
  hoursBest: 0,
  hoursWorst: 0,
  hoursMost: 0,
  hoursLogged: 0,
  resources: undefined,
  startedDatetime: null,
  whyInfo: '',
  intentInfo: '',
  endstateInfo: '',
  classification: '',
};

const fullTask = {
  taskName: 'Build API',
  priority: 'High',
  status: 'Active',
  dueDatetime: '2026-03-15T12:00:00.000Z',
  estimatedHours: 10,
  hoursBest: 5,
  hoursWorst: 20,
  hoursMost: 8,
  hoursLogged: 3,
  resources: [{ userID: 'u1', name: 'Ann' }, { userID: 'u2' }],
  startedDatetime: '2026-02-01T12:00:00.000Z',
  whyInfo: 'Because',
  intentInfo: 'Intent',
  endstateInfo: 'Done state',
  classification: 'Backend',
};

describe('TaskChangeTracker', () => {
  let errorSpy;

  beforeEach(() => {
    jest.clearAllMocks();
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
  });

  describe('logChanges', () => {
    it('creates no logs and does not link anything when nothing changed', async () => {
      const task = { taskName: 'Same', resources: [{ userID: 'u1' }] };

      const result = await TaskChangeTracker.logChanges(
        'task-1',
        task,
        { ...task },
        user,
        makeReq(),
      );

      expect(result).toEqual([]);
      expect(TaskChangeLog.create).not.toHaveBeenCalled();
      expect(TaskChangeLog.updateMany).not.toHaveBeenCalled();
    });

    it('creates one log with the full payload and skips linking for a single change', async () => {
      const entry = { _id: 'log-1' };
      TaskChangeLog.create.mockResolvedValue(entry);

      const result = await TaskChangeTracker.logChanges(
        'task-1',
        { taskName: 'Old' },
        { taskName: 'New' },
        user,
        makeReq({ changeReason: 'Renamed for clarity' }),
      );

      expect(result).toEqual([entry]);
      expect(TaskChangeLog.create).toHaveBeenCalledTimes(1);
      expect(TaskChangeLog.create).toHaveBeenCalledWith({
        taskId: 'task-1',
        userId: 'user-1',
        userName: 'Jane Doe',
        userEmail: 'jane@example.com',
        changeType: 'field_change',
        field: 'taskName',
        oldValue: 'Old',
        newValue: 'New',
        oldValueFormatted: 'Old',
        newValueFormatted: 'New',
        changeDescription: 'Changed taskName from "Old" to "New"',
        metadata: { source: 'web_ui', reason: 'Renamed for clarity' },
      });
      expect(TaskChangeLog.updateMany).not.toHaveBeenCalled();
    });

    it('leaves the reason undefined when the request has no changeReason', async () => {
      TaskChangeLog.create.mockResolvedValue({ _id: 'log-1' });

      await TaskChangeTracker.logChanges(
        'task-1',
        { status: 'Active' },
        { status: 'Complete' },
        user,
        makeReq(),
      );

      expect(TaskChangeLog.create.mock.calls[0][0].metadata).toEqual({
        source: 'web_ui',
        reason: undefined,
      });
    });

    it('links all entries together when there is more than one change', async () => {
      TaskChangeLog.create
        .mockResolvedValueOnce({ _id: 'log-1' })
        .mockResolvedValueOnce({ _id: 'log-2' });
      TaskChangeLog.updateMany.mockResolvedValue({ modifiedCount: 2 });

      const result = await TaskChangeTracker.logChanges(
        'task-1',
        { taskName: 'Old', priority: 'Low' },
        { taskName: 'New', priority: 'High' },
        user,
        makeReq(),
      );

      expect(result).toEqual([{ _id: 'log-1' }, { _id: 'log-2' }]);
      expect(TaskChangeLog.create).toHaveBeenCalledTimes(2);
      expect(TaskChangeLog.updateMany).toHaveBeenCalledWith(
        { _id: { $in: ['log-1', 'log-2'] } },
        { $set: { 'metadata.relatedChanges': ['log-1', 'log-2'] } },
      );
    });

    it('returns [] and logs the error when creating a log fails', async () => {
      const error = new Error('db down');
      TaskChangeLog.create.mockRejectedValue(error);

      const result = await TaskChangeTracker.logChanges(
        'task-1',
        { taskName: 'Old' },
        { taskName: 'New' },
        user,
        makeReq(),
      );

      expect(result).toEqual([]);
      expect(TaskChangeLog.updateMany).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith('Error logging task changes:', error);
    });
  });

  describe('detectChanges', () => {
    it('returns no changes when the tasks are the same', () => {
      expect(TaskChangeTracker.detectChanges(fullTask, { ...fullTask })).toEqual([]);
    });

    it('reports every tracked field with its type and formats empty and set values', () => {
      const changes = TaskChangeTracker.detectChanges(emptyTask, fullTask);
      const byField = Object.fromEntries(changes.map((c) => [c.field, c]));

      expect(changes.map((c) => c.field)).toEqual([
        'taskName',
        'priority',
        'status',
        'dueDatetime',
        'estimatedHours',
        'hoursBest',
        'hoursWorst',
        'hoursMost',
        'hoursLogged',
        'resources',
        'startedDatetime',
        'whyInfo',
        'intentInfo',
        'endstateInfo',
        'classification',
      ]);

      const expected = {
        taskName: ['field_change', 'Not set', 'Build API'],
        priority: ['priority_change', 'Not set', 'High'],
        status: ['status_change', 'Not started', 'Active'],
        dueDatetime: [
          'deadline_change',
          'No due date',
          new Date(fullTask.dueDatetime).toLocaleDateString(),
        ],
        estimatedHours: ['hours_change', '0 hours', '10 hours'],
        hoursBest: ['hours_change', '0 hours', '5 hours'],
        hoursWorst: ['hours_change', '0 hours', '20 hours'],
        hoursMost: ['hours_change', '0 hours', '8 hours'],
        hoursLogged: ['hours_change', '0 hours', '3 hours'],
        resources: ['assignment_change', 'None assigned', 'Ann, Unknown'],
        startedDatetime: [
          'deadline_change',
          'No start date',
          new Date(fullTask.startedDatetime).toLocaleDateString(),
        ],
        whyInfo: ['field_change', 'Not set', 'Because'],
        intentInfo: ['field_change', 'Not set', 'Intent'],
        endstateInfo: ['field_change', 'Not set', 'Done state'],
        classification: ['field_change', 'Not set', 'Backend'],
      };

      Object.entries(expected).forEach(([field, [type, oldFormatted, newFormatted]]) => {
        expect(byField[field]).toEqual({
          type,
          field,
          oldValue: emptyTask[field],
          newValue: fullTask[field],
          oldValueFormatted: oldFormatted,
          newValueFormatted: newFormatted,
          description: `Changed ${field} from "${oldFormatted}" to "${newFormatted}"`,
        });
      });
    });

    it('formats an empty resources array as "None assigned"', () => {
      const changes = TaskChangeTracker.detectChanges(
        { resources: [] },
        { resources: [{ _id: 'u9', name: 'Bob' }] },
      );

      expect(changes).toHaveLength(1);
      expect(changes[0]).toMatchObject({
        field: 'resources',
        oldValueFormatted: 'None assigned',
        newValueFormatted: 'Bob',
      });
    });

    it('compares resources by id, not by reference or order', () => {
      const changes = TaskChangeTracker.detectChanges(
        { resources: [{ userID: 'u1', name: 'Ann' }, { userID: 'u2' }] },
        { resources: [{ userID: 'u2' }, { userID: 'u1', name: 'Ann' }] },
      );

      expect(changes).toEqual([]);
    });

    it('uses strict inequality for non-resource fields', () => {
      const changes = TaskChangeTracker.detectChanges(
        { estimatedHours: 5 },
        { estimatedHours: '5' },
      );

      expect(changes).toHaveLength(1);
      expect(changes[0]).toMatchObject({
        field: 'estimatedHours',
        oldValueFormatted: '5 hours',
        newValueFormatted: '5 hours',
      });
    });
  });

  describe('arraysEqual', () => {
    it('treats two missing arrays as equal', () => {
      expect(TaskChangeTracker.arraysEqual(null, undefined)).toBe(true);
    });

    it('treats one missing array as different', () => {
      expect(TaskChangeTracker.arraysEqual(null, [])).toBe(false);
      expect(TaskChangeTracker.arraysEqual([], undefined)).toBe(false);
    });

    it('returns false when lengths differ', () => {
      expect(TaskChangeTracker.arraysEqual([{ userID: 'a' }], [])).toBe(false);
    });

    it('skips null entries and entries without an id, and falls back from userID to _id', () => {
      const arr1 = [null, { userID: 'a' }, { _id: 'b' }, {}];
      const arr2 = [{ _id: 'a' }, { userID: 'b' }, null, { name: 'no id' }];

      expect(TaskChangeTracker.arraysEqual(arr1, arr2)).toBe(true);
    });

    it('converts ObjectId-like ids with toString', () => {
      const id = { toString: () => 'abc' };

      expect(TaskChangeTracker.arraysEqual([{ userID: id }], [{ _id: 'abc' }])).toBe(true);
    });

    it('returns false when the number of valid ids differs', () => {
      expect(
        TaskChangeTracker.arraysEqual([{ userID: 'a' }, { userID: 'b' }], [{ userID: 'a' }, {}]),
      ).toBe(false);
    });

    it('returns true for the same ids in a different order', () => {
      expect(
        TaskChangeTracker.arraysEqual(
          [{ userID: 'b' }, { userID: 'a' }],
          [{ userID: 'a' }, { userID: 'b' }],
        ),
      ).toBe(true);
    });

    it('returns false for different ids', () => {
      expect(TaskChangeTracker.arraysEqual([{ userID: 'a' }], [{ userID: 'z' }])).toBe(false);
    });

    it('falls back to JSON comparison and returns true when an id cannot be converted and the JSON matches', () => {
      const result = TaskChangeTracker.arraysEqual(
        [{ userID: throwingId(), name: 'Ann' }],
        [{ userID: throwingId(), name: 'Ann' }],
      );

      expect(result).toBe(true);
      expect(errorSpy).toHaveBeenCalledWith('Error comparing resource arrays:', expect.any(Error));
    });

    it('falls back to JSON comparison and returns false when an id cannot be converted and the JSON differs', () => {
      const result = TaskChangeTracker.arraysEqual(
        [{ userID: throwingId(), name: 'Ann' }],
        [{ userID: throwingId(), name: 'Bob' }],
      );

      expect(result).toBe(false);
      expect(errorSpy).toHaveBeenCalledTimes(1);
    });
  });
});
