jest.mock('../models/taskChangeLog', () => ({ countDocuments: jest.fn() }));
jest.mock('../utilities/permissions', () => ({ hasPermission: jest.fn() }));
jest.mock('../startup/logger', () => ({ logException: jest.fn(), logInfo: jest.fn() }));

const TaskChangeLog = require('../models/taskChangeLog');
const { hasPermission } = require('../utilities/permissions');
const taskController = require('./taskController');

const makeRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.send = jest.fn().mockReturnValue(res);
  return res;
};

const call = async (role) => {
  const res = makeRes();
  await taskController({}).getExtensionsThisWeek({ body: { requestor: { role } } }, res);
  return res;
};

describe('taskController.getExtensionsThisWeek', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Tuesday 2026-12-29 12:00 Pacific
    jest.useFakeTimers().setSystemTime(new Date('2026-12-29T20:00:00Z'));
    hasPermission.mockResolvedValue(false);
    TaskChangeLog.countDocuments.mockResolvedValue(9);
  });

  afterEach(() => jest.useRealTimers());

  it.each(['Administrator', 'Owner', 'Core Team'])('lets %s see the count', async (role) => {
    const res = await call(role);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith(expect.objectContaining({ count: 9 }));
  });

  it('lets another role with the deadline boxes permission see the count', async () => {
    hasPermission.mockResolvedValue(true);
    const res = await call('Volunteer');
    expect(hasPermission).toHaveBeenCalledWith(
      { role: 'Volunteer' },
      'viewAndInteractWithTaskDeadlinesBoxes',
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('rejects everyone else without querying', async () => {
    const res = await call('Manager');
    expect(res.status).toHaveBeenCalledWith(403);
    expect(TaskChangeLog.countDocuments).not.toHaveBeenCalled();
  });

  it('counts only estimated-hour increases from Sunday to Saturday, Pacific Time', async () => {
    await call('Owner');
    expect(TaskChangeLog.countDocuments).toHaveBeenCalledWith({
      changeType: 'hours_change',
      field: 'estimatedHours',
      timestamp: {
        $gte: new Date('2026-12-27T08:00:00.000Z'),
        $lte: new Date('2027-01-03T07:59:59.999Z'),
      },
      $expr: { $gt: ['$newValue', '$oldValue'] },
    });
  });

  it('returns 500 when the query fails', async () => {
    TaskChangeLog.countDocuments.mockRejectedValue(new Error('db down'));
    const res = await call('Owner');
    expect(res.status).toHaveBeenCalledWith(500);
  });
});
