const {
  createCheckInCode,
  parseCheckInCode,
  getCheckInWindow,
  CHECK_IN_OPENS_MINUTES_BEFORE_START,
  CHECK_IN_CLOSES_MINUTES_AFTER_END,
} = require('../attendanceCheckIn');

describe('attendanceCheckIn utilities', () => {
  const eventId = '507f1f77bcf86cd799439011';
  const userId = '507f1f77bcf86cd799439012';
  const otherUserId = '507f1f77bcf86cd799439099';

  it('round-trips a signed code', () => {
    const code = createCheckInCode({ eventId, subjectType: 'u', subjectId: userId });
    expect(parseCheckInCode(code)).toEqual({ eventId, subjectType: 'u', subjectId: userId });
  });

  it('accepts surrounding whitespace from handheld scanners', () => {
    const code = createCheckInCode({ eventId, subjectType: 'u', subjectId: userId });
    expect(parseCheckInCode(`  ${code}\n`)).not.toBeNull();
  });

  it('rejects a code whose attendee was edited', () => {
    const code = createCheckInCode({ eventId, subjectType: 'u', subjectId: userId });
    expect(parseCheckInCode(code.replace(userId, otherUserId))).toBeNull();
  });

  it('rejects a code whose event was edited', () => {
    const code = createCheckInCode({ eventId, subjectType: 'u', subjectId: userId });
    expect(parseCheckInCode(code.replace(eventId, '507f1f77bcf86cd799439000'))).toBeNull();
  });

  it('rejects malformed and non-string input', () => {
    expect(parseCheckInCode('')).toBeNull();
    expect(parseCheckInCode('not-a-code')).toBeNull();
    expect(parseCheckInCode(undefined)).toBeNull();
    expect(parseCheckInCode({ code: 'x' })).toBeNull();
  });

  it('builds the check-in window around start and end time', () => {
    const window = getCheckInWindow({
      startTime: '2026-12-20T10:00:00-08:00',
      endTime: '2026-12-20T12:00:00-08:00',
    });
    expect(window.opensAt.toISOString()).toBe(
      new Date(
        Date.parse('2026-12-20T10:00:00-08:00') - CHECK_IN_OPENS_MINUTES_BEFORE_START * 60000,
      ).toISOString(),
    );
    expect(window.closesAt.toISOString()).toBe(
      new Date(
        Date.parse('2026-12-20T12:00:00-08:00') + CHECK_IN_CLOSES_MINUTES_AFTER_END * 60000,
      ).toISOString(),
    );
  });

  it('returns null when the event has no usable times', () => {
    expect(getCheckInWindow({ startTime: 'nope', endTime: 'nope' })).toBeNull();
  });
});
