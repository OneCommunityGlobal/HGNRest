const { MAX_SESSION_HOURS, MAX_SESSION_MS, capSessionTotal } = require('../bmTimeLogLimits');

const HOUR = 60 * 60 * 1000;

describe('bmTimeLogLimits', () => {
  it('uses a 12-hour maximum session', () => {
    expect(MAX_SESSION_HOURS).toBe(12);
    expect(MAX_SESSION_MS).toBe(12 * HOUR);
  });

  it('keeps totals up to the maximum', () => {
    expect(capSessionTotal(2 * HOUR)).toEqual({ totalElapsedTime: 2 * HOUR, capped: false });
    expect(capSessionTotal(MAX_SESSION_MS)).toEqual({
      totalElapsedTime: MAX_SESSION_MS,
      capped: false,
    });
  });

  it('caps totals over the maximum and flags them', () => {
    expect(capSessionTotal(4799 * HOUR)).toEqual({
      totalElapsedTime: MAX_SESSION_MS,
      capped: true,
    });
  });

  it('treats invalid totals as 0', () => {
    expect(capSessionTotal(undefined)).toEqual({ totalElapsedTime: 0, capped: false });
    expect(capSessionTotal(Number.NaN)).toEqual({ totalElapsedTime: 0, capped: false });
  });
});
