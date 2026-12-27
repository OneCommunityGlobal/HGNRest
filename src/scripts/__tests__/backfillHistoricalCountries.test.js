const {
  auditHistoricalCountries,
  auditCountryCoverage,
} = require('../backfillHistoricalCountries');

describe('auditCountryCoverage', () => {
  it('identifies missing contributing countries', () => {
    const result = auditCountryCoverage(
      ['Brazil', 'Canada', 'India'],
      [{ location: { country: 'Brazil' } }],
      [],
    );

    expect(result.missing).toEqual(['canada', 'india']);
    expect(result.matchedCount).toBe(1);
    expect(result.missingCount).toBe(2);
  });

  it('includes historical map locations', () => {
    const result = auditCountryCoverage(
      ['Brazil', 'Canada'],
      [],
      [{ location: { country: 'Canada' } }],
    );

    expect(result.matchedCount).toBe(1);
    expect(result.missing).toEqual(['brazil']);
  });

  it('normalizes country aliases', () => {
    const result = auditCountryCoverage(
      ['United States of America', 'United Kingdom'],
      [{ location: { country: 'USA' } }, { location: { country: 'UK' } }],
      [],
    );

    expect(result.missingCount).toBe(0);
  });

  it('avoids counting duplicate countries', () => {
    const result = auditCountryCoverage(
      ['Brazil', 'Brazil'],
      [{ location: { country: 'BRAZIL' } }],
      [{ location: { country: ' Brazil ' } }],
    );

    expect(result.existingCount).toBe(1);
    expect(result.officialCount).toBe(1);
  });

  it('falls back to home country when location is missing', () => {
    const result = auditCountryCoverage(['India'], [{ homeCountry: { country: 'India' } }], []);

    expect(result.missingCount).toBe(0);
  });

  it('ignores empty and invalid country values', () => {
    const result = auditCountryCoverage(
      ['Canada', '', null],
      [{}, { location: { country: '  ' } }],
      [{}],
    );

    expect(result.existingCount).toBe(0);
    expect(result.missing).toEqual(['canada']);
  });

  it('handles an empty database', () => {
    const result = auditCountryCoverage(['Italy', 'Japan'], [], []);

    expect(result.missingCount).toBe(2);
    expect(result.matchedCount).toBe(0);
  });
});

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
