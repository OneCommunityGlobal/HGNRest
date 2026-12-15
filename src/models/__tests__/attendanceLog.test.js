const mongoose = require('mongoose');
const AttendanceLog = require('../attendanceLog');

describe('AttendanceLog model', () => {
  const base = {
    eventId: new mongoose.Types.ObjectId(),
    participantName: 'Test Attendee',
  };

  it('accepts the on-site check-in fields', () => {
    const doc = new AttendanceLog({
      ...base,
      status: 'checked_in',
      checkInMethod: 'bracelet',
      checkedInBy: new mongoose.Types.ObjectId(),
    });
    expect(doc.validateSync()).toBeUndefined();
  });

  it('rejects an unknown check-in method', () => {
    const doc = new AttendanceLog({ ...base, checkInMethod: 'manual' });
    expect(doc.validateSync().errors.checkInMethod).toBeDefined();
  });

  it('exposes the allowed statuses and methods', () => {
    expect(AttendanceLog.AttendanceStatuses).toContain('checked_in');
    expect(AttendanceLog.CheckInMethods).toEqual(['qr', 'bracelet']);
  });
});
