const express = require('express');
const request = require('supertest');

jest.mock('../../middleware/authenticateHelpRequest', () => (req, res, next) => {
  const role = req.header('x-test-role');

  if (req.header('x-test-no-user')) {
    return next();
  }

  if (!role) {
    return res.status(401).json({ message: 'No token provided' });
  }

  req.user = { role, requestorId: '507f1f77bcf86cd799439012' };
  next();
});

jest.mock('../../utilities/permissions', () => ({
  hasPermission: jest.fn(async (user, action) => {
    if (user.role === 'Broken') throw new Error('role lookup failed');
    return user.role === 'Activity Organizer' ? action === 'checkInEventAttendees' : false;
  }),
}));

jest.mock('../../startup/logger', () => ({ logException: jest.fn() }));

jest.mock('../../controllers/attendanceCheckInController', () => () => ({
  checkInByCode: (req, res) => res.status(200).json({ result: 'checked_in' }),
  getCheckInCodes: (req, res) => res.status(200).json([]),
  getMyCheckInCode: (req, res) => res.status(200).json({ code: 'x' }),
}));

jest.mock('../../controllers/attendanceController', () => () => ({
  createAttendanceLog: (req, res) => res.status(200).json({ ok: true }),
  getAttendanceByEvent: (req, res) => res.status(200).json([]),
  getAttendanceSummary: (req, res) => res.status(200).json({}),
  seedAttendanceForEvent: (req, res) => res.status(200).json({ ok: true }),
  getMockAttendanceForEvent: (req, res) => res.status(200).json([]),
  updateAttendanceLog: (req, res) => res.status(200).json({ ok: true }),
  deleteAttendanceLog: (req, res) => res.status(200).json({ ok: true }),
}));

const attendanceRouter = require('../attendanceRouter');

const app = express();
app.use(express.json());
app.use('/api', attendanceRouter);

describe('attendanceRouter permissions', () => {
  it('allows Owner to create attendance', async () => {
    await request(app).post('/api/attendance').set('x-test-role', 'Owner').expect(200);
  });

  it('allows Administrator to update attendance', async () => {
    await request(app)
      .put('/api/attendance/123')
      .set('x-test-role', 'Administrator')
      .send({})
      .expect(200);
  });

  it('blocks a Volunteer from modifying attendance', async () => {
    await request(app).delete('/api/attendance/123').set('x-test-role', 'Volunteer').expect(403);
  });

  it('blocks unauthenticated users from modifying attendance', async () => {
    await request(app).post('/api/attendance/event/123/seed').expect(401);
  });

  it('leaves attendance reads accessible', async () => {
    await request(app).get('/api/attendance/event/123').expect(200);
  });

  it('allows Owner and Administrator to scan check-ins', async () => {
    await request(app)
      .post('/api/attendance/event/123/check-in')
      .set('x-test-role', 'Owner')
      .send({})
      .expect(200);
    await request(app)
      .post('/api/attendance/event/123/check-in')
      .set('x-test-role', 'Administrator')
      .send({})
      .expect(200);
  });

  it('allows a role granted checkInEventAttendees to scan', async () => {
    await request(app)
      .post('/api/attendance/event/123/check-in')
      .set('x-test-role', 'Activity Organizer')
      .send({})
      .expect(200);
  });

  it('does not let the scan permission open manual corrections', async () => {
    await request(app)
      .put('/api/attendance/123')
      .set('x-test-role', 'Activity Organizer')
      .send({})
      .expect(403);
  });

  it('blocks a Visitor from scanning or listing check-in codes', async () => {
    await request(app)
      .post('/api/attendance/event/123/check-in')
      .set('x-test-role', 'Visitor')
      .send({})
      .expect(403);
    await request(app)
      .get('/api/attendance/event/123/check-in-codes')
      .set('x-test-role', 'Visitor')
      .expect(403);
  });

  it('lets a signed-in Visitor fetch their own check-in code', async () => {
    await request(app)
      .get('/api/attendance/event/123/my-check-in-code')
      .set('x-test-role', 'Visitor')
      .expect(200);
  });

  it('blocks unauthenticated scans', async () => {
    await request(app).post('/api/attendance/event/123/check-in').send({}).expect(401);
  });

  it('returns 401 when no user reaches the scanner check', async () => {
    await request(app)
      .post('/api/attendance/event/123/check-in')
      .set('x-test-no-user', '1')
      .send({})
      .expect(401);
  });

  it('returns 500 when the permission lookup fails', async () => {
    const req = { user: { role: 'Broken' } };
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };
    const next = jest.fn();

    await attendanceRouter.requireCheckInScanner(req, res, next);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      message: 'Unable to verify check-in permission.',
    });
    expect(next).not.toHaveBeenCalled();
  });
});
