const {
  isQualifiedForBio,
  BIO_MIN_TANGIBLE_HOURS,
  BIO_MIN_VALID_SUMMARIES,
} = require('../bioEligibility');

const qualified = {
  totalTangibleHrs: 100,
  weeklySummariesCount: 10,
  bioPosted: 'default',
};

describe('isQualifiedForBio', () => {
  it('uses the same minimums as the Weekly Summaries Report page', () => {
    expect(BIO_MIN_TANGIBLE_HOURS).toBe(80);
    expect(BIO_MIN_VALID_SUMMARIES).toBe(8);
  });

  it.each([
    ['meets both minimums and the bio is not posted', {}],
    ['has a requested bio', { bioPosted: 'requested' }],
    [
      'has a requested bio under both minimums',
      { bioPosted: 'requested', totalTangibleHrs: 0, weeklySummariesCount: 0 },
    ],
    ['has no saved bio status', { bioPosted: undefined }],
    ['has exactly the minimum hours', { totalTangibleHrs: BIO_MIN_TANGIBLE_HOURS }],
    ['has exactly the minimum summaries', { weeklySummariesCount: BIO_MIN_VALID_SUMMARIES }],
    ['has the summary count as a numeric string', { weeklySummariesCount: '8' }],
  ])('qualifies a row that %s', (_case, changes) => {
    expect(isQualifiedForBio({ ...qualified, ...changes })).toBe(true);
  });

  it.each([
    ['has a posted bio', { bioPosted: 'posted' }],
    ['is just under the minimum hours', { totalTangibleHrs: BIO_MIN_TANGIBLE_HOURS - 0.01 }],
    ['is one summary short', { weeklySummariesCount: BIO_MIN_VALID_SUMMARIES - 1 }],
    ['has a low summary count as a string', { weeklySummariesCount: '3' }],
    ['has no summary count', { weeklySummariesCount: undefined }],
    ['has a null summary count', { weeklySummariesCount: null }],
    ['has no tangible hours', { totalTangibleHrs: undefined }],
    ['has many days in the team but few summaries', { daysInTeam: 400, weeklySummariesCount: 3 }],
  ])('does not qualify a row that %s', (_case, changes) => {
    expect(isQualifiedForBio({ ...qualified, ...changes })).toBe(false);
  });

  it.each([null, undefined, {}])('does not qualify a missing or empty row (%p)', (row) => {
    expect(isQualifiedForBio(row)).toBe(false);
  });
});
