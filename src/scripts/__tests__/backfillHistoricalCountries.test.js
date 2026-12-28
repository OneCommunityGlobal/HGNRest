const {
  auditHistoricalCountries,
  auditCountryCoverage,
  selectHistoricalContributors,
  buildHistoricalMapRecords,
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
describe('selectHistoricalContributors', () => {
  it('selects only one contributor per missing country', () => {
    const result = selectHistoricalContributors(
      [
        { country: 'Australia', name: 'Alex' },
        { country: 'Australia', name: 'John Smith' },
      ],
      ['Australia'],
    );

    expect(result.selectedCount).toBe(1);
    expect(result.candidates[0].name).toBe('John Smith');
  });

  it('prioritizes full names with roles', () => {
    const result = selectHistoricalContributors(
      [
        { country: 'Canada', name: 'Alex Smith' },
        { country: 'Canada', name: 'John Doe', role: 'Engineer' },
      ],
      ['Canada'],
    );

    expect(result.candidates[0].name).toBe('John Doe');
    expect(result.candidates[0].role).toBe('Engineer');
  });

  it('accepts first names when full names are unavailable', () => {
    const result = selectHistoricalContributors([{ country: 'Italy', name: 'Marco' }], ['Italy']);

    expect(result.selectedCount).toBe(1);
  });

  it('excludes countries already represented', () => {
    const result = selectHistoricalContributors(
      [
        { country: 'Canada', name: 'Alex Smith' },
        { country: 'Brazil', name: 'Carlos Silva' },
      ],
      ['Brazil'],
    );

    expect(result.selectedCount).toBe(1);
    expect(result.candidates[0].country).toBe('Brazil');
  });

  it('flags countries without contributor names', () => {
    const result = selectHistoricalContributors([{ country: 'Peru', name: '' }], ['Peru']);

    expect(result.selectedCount).toBe(0);
    expect(result.unresolved).toEqual(['peru']);
  });

  it('ignores malformed names containing URLs', () => {
    const result = selectHistoricalContributors(
      [{ country: 'Brazil', name: 'https://example.com' }],
      ['Brazil'],
    );

    expect(result.selectedCount).toBe(0);
  });

  it('normalizes country aliases during selection', () => {
    const result = selectHistoricalContributors(
      [{ country: 'USA', name: 'Alex Smith' }],
      ['United States of America'],
    );

    expect(result.selectedCount).toBe(1);
    expect(result.unresolvedCount).toBe(0);
  });

  it('handles an empty list of missing countries', () => {
    const result = selectHistoricalContributors([{ country: 'Italy', name: 'Marco' }], []);

    expect(result.selectedCount).toBe(0);
    expect(result.unresolvedCount).toBe(0);
  });
});
describe('buildHistoricalMapRecords', () => {
  const candidate = {
    name: 'Alex Smith',
    country: 'Canada',
    role: 'Software Engineer',
  };

  const coordinates = {
    canada: { lat: 60, lng: -95 },
  };

  it('generates a valid historical map record', () => {
    const result = buildHistoricalMapRecords([candidate], coordinates);

    expect(result.generatedCount).toBe(1);
    expect(result.records[0]).toEqual(
      expect.objectContaining({
        firstName: 'Alex',
        lastName: 'Smith',
        jobTitle: 'Software Engineer',
        isActive: false,
        title: 'Prior to HGN Data Collection',
      }),
    );
  });

  it('stores coordinates as strings', () => {
    const result = buildHistoricalMapRecords([candidate], coordinates);

    expect(result.records[0].location.coords).toEqual({
      lat: '60',
      lng: '-95',
    });
  });

  it('supports contributors without last names or roles', () => {
    const result = buildHistoricalMapRecords([{ name: 'Alex', country: 'Canada' }], coordinates);

    expect(result.records[0].lastName).toBe('');
    expect(result.records[0].jobTitle).toBe('');
  });

  it('prevents duplicate countries', () => {
    const result = buildHistoricalMapRecords(
      [candidate, { ...candidate, name: 'John Doe' }],
      coordinates,
    );

    expect(result.generatedCount).toBe(1);
    expect(result.skippedCount).toBe(1);
  });

  it('skips countries without coordinates', () => {
    const result = buildHistoricalMapRecords([candidate], {});

    expect(result.generatedCount).toBe(0);
    expect(result.skippedCount).toBe(1);
  });

  it.each([
    { lat: 91, lng: 10 },
    { lat: 10, lng: 181 },
    { lat: -91, lng: 10 },
    { lat: 10, lng: -181 },
  ])('rejects out-of-range coordinates', (coords) => {
    const result = buildHistoricalMapRecords([candidate], { canada: coords });

    expect(result.generatedCount).toBe(0);
    expect(result.skippedCount).toBe(1);
  });

  it('accepts valid zero coordinates', () => {
    const result = buildHistoricalMapRecords([candidate], { canada: { lat: 0, lng: 0 } });

    expect(result.generatedCount).toBe(1);
  });

  it('does not regenerate previously represented countries', () => {
    const first = buildHistoricalMapRecords([candidate], coordinates);

    const coverage = auditCountryCoverage(['Canada'], [], first.records);

    const second = selectHistoricalContributors([candidate], coverage.missing);

    expect(second.selectedCount).toBe(0);
  });
});
