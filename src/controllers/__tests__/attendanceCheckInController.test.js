jest.mock('../../models/attendanceLog', () => ({
  findOne: jest.fn(),
  find: jest.fn(),
  create: jest.fn(),
  findOneAndUpdate: jest.fn(),
}));

jest.mock('../../models/event', () => ({
  findById: jest.fn(),
}));

jest.mock('../../models/userProfile', () => ({
  findById: jest.fn(),
}));

const AttendanceLog = require('../../models/attendanceLog');
const Event = require('../../models/event');
const { createCheckInCode } = require('../../utilities/attendanceCheckIn');
const attendanceCheckInController = require('../attendanceCheckInController');

const eventId = '507f1f77bcf86cd799439011';
const otherEventId = '507f1f77bcf86cd799439022';
const userId = '507f1f77bcf86cd799439012';
const unregisteredUserId = '507f1f77bcf86cd799439033';
const logId = '507f1f77bcf86cd799439044';
const scannerId = '507f1f77bcf86cd799439055';

const minutesFromNow = (minutes) => new Date(Date.now() + minutes * 60000).toISOString();

const buildEvent = (overrides = {}) => ({
  _id: eventId,
  location: 'In person',
  isActive: true,
  startTime: minutesFromNow(-10),
  endTime: minutesFromNow(50),
  resources: [{ name: 'Test Attendee', userID: { toString: () => userId } }],
  ...overrides,
});

const userCode = (forEventId = eventId, forUserId = userId) =>
  createCheckInCode({ eventId: forEventId, subjectType: 'u', subjectId: forUserId });

describe('attendanceCheckInController.checkInByCode', () => {
  let controller;
  let res;

  const scan = (code, params = { eventId }, method = 'qr') =>
    controller.checkInByCode(
      { params, body: { code, method }, user: { requestorId: scannerId, role: 'Owner' } },
      res,
    );

  beforeEach(() => {
    jest.clearAllMocks();
    controller = attendanceCheckInController();
    res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  });

  it('creates one checked-in record on the first valid scan', async () => {
    Event.findById.mockResolvedValue(buildEvent());
    AttendanceLog.findOne.mockResolvedValue(null);
    AttendanceLog.create.mockImplementation(async (doc) => ({ _id: 'new', ...doc }));

    await scan(userCode());

    expect(AttendanceLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId,
        participantId: userId,
        participantName: 'Test Attendee',
        status: 'checked_in',
        checkInMethod: 'qr',
        checkedInBy: scannerId,
      }),
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ result: 'checked_in' }));
  });

  it('checks in an existing pending record with a conditional update', async () => {
    Event.findById.mockResolvedValue(buildEvent());
    AttendanceLog.findOne.mockResolvedValue({ _id: logId, status: 'pending' });
    AttendanceLog.findOneAndUpdate.mockResolvedValue({ _id: logId, status: 'checked_in' });

    await scan(userCode(), { eventId }, 'bracelet');

    expect(AttendanceLog.create).not.toHaveBeenCalled();
    expect(AttendanceLog.findOneAndUpdate).toHaveBeenCalledWith(
      { eventId, participantId: userId, status: { $in: ['pending', 'no_show'] } },
      { $set: expect.objectContaining({ status: 'checked_in', checkInMethod: 'bracelet' }) },
      { new: true },
    );
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ result: 'checked_in' }));
  });

  it('reports already checked in for a repeated scan without writing again', async () => {
    const existing = { _id: logId, status: 'checked_in', checkInTime: new Date() };
    Event.findById.mockResolvedValue(buildEvent());
    AttendanceLog.findOne.mockResolvedValue(existing);
    AttendanceLog.findOneAndUpdate.mockResolvedValue(null);

    await scan(userCode());

    expect(AttendanceLog.create).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ result: 'already_checked_in', record: existing });
  });

  it('treats a lost race on create as a repeat scan instead of a duplicate', async () => {
    const existing = { _id: logId, status: 'checked_in' };
    Event.findById.mockResolvedValue(buildEvent());
    AttendanceLog.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce(existing);
    AttendanceLog.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 11000 }));
    AttendanceLog.findOneAndUpdate.mockResolvedValue(null);

    await scan(userCode());

    expect(res.json).toHaveBeenCalledWith({ result: 'already_checked_in', record: existing });
  });

  it('allows a safe retry after a failed save', async () => {
    Event.findById.mockResolvedValue(buildEvent());
    AttendanceLog.findOne.mockResolvedValue(null);
    AttendanceLog.create
      .mockRejectedValueOnce(new Error('network'))
      .mockImplementationOnce(async (doc) => ({ _id: 'new', ...doc }));

    await scan(userCode());
    expect(res.status).toHaveBeenLastCalledWith(500);

    await scan(userCode());
    expect(res.status).toHaveBeenLastCalledWith(200);
    expect(res.json).toHaveBeenLastCalledWith(expect.objectContaining({ result: 'checked_in' }));
    expect(AttendanceLog.create).toHaveBeenCalledTimes(2);
  });

  it('rejects an invalid or tampered code before touching the database', async () => {
    await scan(userCode().replace(userId, unregisteredUserId));

    expect(Event.findById).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ result: 'invalid' }));
  });

  it('rejects a code issued for a different event', async () => {
    await scan(userCode(otherEventId));

    expect(Event.findById).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ result: 'wrong_event' }));
  });

  it('rejects scans after the check-in window closes', async () => {
    Event.findById.mockResolvedValue(
      buildEvent({ startTime: minutesFromNow(-240), endTime: minutesFromNow(-120) }),
    );

    await scan(userCode());

    expect(res.status).toHaveBeenCalledWith(410);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ result: 'expired' }));
    expect(AttendanceLog.create).not.toHaveBeenCalled();
  });

  it('rejects scans before the check-in window opens', async () => {
    Event.findById.mockResolvedValue(
      buildEvent({ startTime: minutesFromNow(240), endTime: minutesFromNow(300) }),
    );

    await scan(userCode());

    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ result: 'not_open' }));
  });

  it('rejects virtual events', async () => {
    Event.findById.mockResolvedValue(buildEvent({ location: 'Virtual' }));

    await scan(userCode());

    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ result: 'not_in_person' }));
  });

  it('rejects a valid code for someone who is not registered', async () => {
    Event.findById.mockResolvedValue(buildEvent());
    AttendanceLog.findOne.mockResolvedValue(null);

    await scan(userCode(eventId, unregisteredUserId));

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ result: 'not_registered' }));
    expect(AttendanceLog.create).not.toHaveBeenCalled();
  });

  it('does not check in a cancelled registration', async () => {
    const cancelled = { _id: logId, status: 'cancelled' };
    Event.findById.mockResolvedValue(buildEvent());
    AttendanceLog.findOne.mockResolvedValue(cancelled);
    AttendanceLog.findOneAndUpdate.mockResolvedValue(null);

    await scan(userCode());

    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ result: 'cancelled' }));
  });

  it('checks in an external attendee by attendance-log code scoped to the event', async () => {
    Event.findById.mockResolvedValue(buildEvent());
    AttendanceLog.findOne.mockResolvedValue({ _id: logId, status: 'pending' });
    AttendanceLog.findOneAndUpdate.mockResolvedValue({ _id: logId, status: 'checked_in' });

    await scan(createCheckInCode({ eventId, subjectType: 'a', subjectId: logId }));

    expect(AttendanceLog.findOne).toHaveBeenCalledWith({ _id: logId, eventId });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ result: 'checked_in' }));
  });
});

describe('attendanceCheckInController.getMyCheckInCode', () => {
  let controller;
  let res;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = attendanceCheckInController();
    res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  });

  it('returns the signed-in registrant their own code', async () => {
    Event.findById.mockResolvedValue(buildEvent());
    AttendanceLog.findOne.mockResolvedValue(null);

    await controller.getMyCheckInCode({ params: { eventId }, user: { requestorId: userId } }, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: userCode() }));
  });

  it('refuses a code to someone who is not registered', async () => {
    Event.findById.mockResolvedValue(buildEvent());
    AttendanceLog.findOne.mockResolvedValue(null);

    await controller.getMyCheckInCode(
      { params: { eventId }, user: { requestorId: unregisteredUserId } },
      res,
    );

    expect(res.status).toHaveBeenCalledWith(404);
  });
});
