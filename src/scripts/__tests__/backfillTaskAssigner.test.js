jest.mock('../../models/task', () => ({ find: jest.fn(), updateOne: jest.fn() }));
jest.mock('../../models/taskChangeLog', () => ({ find: jest.fn() }));

const Task = require('../../models/task');
const TaskChangeLog = require('../../models/taskChangeLog');
const { backfill, findAssigner } = require('../backfillTaskAssigner');

const created = new Date('2026-01-01T00:00:00Z');
const added = new Date('2026-02-01T00:00:00Z');
const task = { _id: 't1', createdBy: 'creator', createdDatetime: created };
const log = { userId: 'lead', timestamp: added, oldValue: [], newValue: [{ userID: 'u1' }] };

const mockData = (tasks, logs) => {
  const next = jest.fn();
  tasks.forEach((t) => next.mockResolvedValueOnce(t));
  next.mockResolvedValue(null);
  Task.find.mockReturnValue({ select: () => ({ lean: () => ({ cursor: () => ({ next }) }) }) });
  TaskChangeLog.find.mockReturnValue({ sort: () => ({ lean: () => Promise.resolve(logs) }) });
};

describe('backfillTaskAssigner', () => {
  beforeEach(() => jest.clearAllMocks());

  it('prefers the change log, then the creator, and otherwise finds nothing', () => {
    expect(findAssigner(task, 'u1', [log]).assignedBy).toBe('lead');
    expect(findAssigner(task, 'u2', [log]).assignedBy).toBe('creator');
    expect(findAssigner({}, 'u2', [log])).toBeNull();
  });

  it('uses the latest time a person was added', () => {
    const again = { ...log, userId: 'lead2' };

    expect(findAssigner(task, 'u1', [log, again]).assignedBy).toBe('lead2');
  });

  it('writes nothing on a dry run', async () => {
    mockData([{ ...task, resources: [{ userID: 'u1' }, { userID: 'u2' }] }], [log]);

    await expect(backfill()).resolves.toEqual({ fromChangeLog: 1, fromCreator: 1, unknown: 0 });
    expect(Task.updateOne).not.toHaveBeenCalled();
  });

  it('writes only the assigner fields when applied', async () => {
    mockData([{ ...task, resources: [{ userID: 'u1' }] }], [log]);

    await backfill({ apply: true });

    expect(Task.updateOne).toHaveBeenCalledWith(
      { _id: 't1', 'resources.userID': 'u1' },
      { $set: { 'resources.$.assignedBy': 'lead', 'resources.$.assignedDatetime': added } },
    );
  });
});
