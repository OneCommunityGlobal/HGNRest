const yearMonthDayDateValidator = require('../yearMonthDayDateValidator');

describe('yearMonthDayDateValidator', () => {
  it.each(['2026-12-11', '2024-02-29', '2000-01-01'])('returns true for valid date %s', (date) => {
    expect(yearMonthDayDateValidator(date)).toBe(true);
  });

  it.each([
    ['a different format', '12/11/2026'],
    ['an impossible day', '2026-02-30'],
    ['a non-leap-year Feb 29', '2025-02-29'],
    ['an invalid month', '2026-13-01'],
    ['missing leading zeros', '2026-1-5'],
    ['a date with a time', '2026-12-11T10:00:00'],
    ['plain text', 'not-a-date'],
    ['an empty string', ''],
  ])('returns false for %s (%s)', (_label, date) => {
    expect(yearMonthDayDateValidator(date)).toBe(false);
  });

  it('returns false for undefined and null', () => {
    expect(yearMonthDayDateValidator(undefined)).toBe(false);
    expect(yearMonthDayDateValidator(null)).toBe(false);
  });
});
