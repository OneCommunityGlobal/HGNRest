const { auditHistoricalCountries } = require('../backfillHistoricalCountries');

describe('auditHistoricalCountries', () => {
  const profile = {
    _id: 'user-1',
    firstName: 'Alex',
    lastName: 'Smith',
    location: { country: '' },
    homeCountry: { country: '' },
  };

  const record = {
    name: 'Alex Smith',
    country: 'Canada',
  };

  it('identifies contributors missing country information', () => {
    const result = auditHistoricalCountries([record], [profile]);

    expect(result[0]).toEqual({
      ...record,
      profileId: 'user-1',
      status: 'pending-verification',
    });
  });

  it('normalizes contributor names before matching', () => {
    const result = auditHistoricalCountries([{ ...record, name: '  ALEX   smith  ' }], [profile]);

    expect(result[0].status).toBe('pending-verification');
  });

  it.each(['location', 'homeCountry'])('preserves existing country information in %s', (field) => {
    const existing = {
      ...profile,
      [field]: { country: 'Germany' },
    };

    const result = auditHistoricalCountries([record], [existing]);

    expect(result[0].status).toBe('existing-country');
  });

  it('flags contributors without matching profiles', () => {
    const result = auditHistoricalCountries([record], []);

    expect(result[0].status).toBe('unmatched');
  });

  it('flags ambiguous profile matches', () => {
    const profiles = [profile, { ...profile, _id: 'user-2' }];

    const result = auditHistoricalCountries([record], profiles);

    expect(result[0].status).toBe('ambiguous');
  });

  it('detects duplicate historical records', () => {
    const records = [record, { ...record, country: 'Brazil' }];

    const result = auditHistoricalCountries(records, [profile]);

    expect(result.every((item) => item.status === 'duplicate-source')).toBe(true);
  });

  it.each([
    { name: '', country: 'Canada' },
    { name: 'Alex Smith', country: '' },
    { name: 'Alex Smith', country: null },
  ])('flags incomplete historical records', (incomplete) => {
    const result = auditHistoricalCountries([incomplete], [profile]);

    expect(result[0].status).toBe('incomplete');
  });
});
