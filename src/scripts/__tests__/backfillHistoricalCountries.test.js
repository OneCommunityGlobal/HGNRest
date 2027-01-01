const {
  auditHistoricalCountries,
  auditCountryCoverage,
  selectHistoricalContributors,
  buildHistoricalMapRecords,
  importHistoricalRecords,
  parseAuditOptions,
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
  it.each(['Eng.', 'Dr.', 'Prof.', 'Mr.', 'Mrs.', 'Ms.'])(
    'removes the title %s from contributor names',
    (title) => {
      const result = buildHistoricalMapRecords(
        [{ ...candidate, name: `${title} Alex Smith` }],
        coordinates,
      );

      expect(result.generatedCount).toBe(1);
      expect(result.records[0].firstName).toBe('Alex');
      expect(result.records[0].lastName).toBe('Smith');
      expect(result.records[0].jobTitle).toBe('Software Engineer');
    },
  );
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
describe('importHistoricalRecords', () => {
  const record = {
    firstName: 'Alex',
    lastName: 'Smith',
    jobTitle: 'Software Engineer',
    isActive: false,
    location: {
      country: 'Canada',
      userProvided: 'Canada (approximate country-level location)',
      city: '',
      coords: { lat: '60', lng: '-95' },
    },
  };

  let collection;

  beforeEach(() => {
    collection = {
      bulkWrite: jest.fn().mockResolvedValue({
        upsertedCount: 1,
      }),
    };
  });

  it('defaults to dry-run mode without database writes', async () => {
    const result = await importHistoricalRecords(collection, [record]);

    expect(result.planned).toBe(1);
    expect(result.inserted).toBe(0);
    expect(collection.bulkWrite).not.toHaveBeenCalled();
  });

  it('inserts records when apply is enabled', async () => {
    const result = await importHistoricalRecords(collection, [record], true);

    expect(collection.bulkWrite).toHaveBeenCalledTimes(1);
    expect(result.inserted).toBe(1);
  });

  it('uses insert-only updates to preserve existing records', async () => {
    await importHistoricalRecords(collection, [record], true);

    const operations = collection.bulkWrite.mock.calls[0][0];

    expect(operations[0].updateOne.upsert).toBe(true);
    expect(operations[0].updateOne.update).toHaveProperty('$setOnInsert');
    expect(operations[0].updateOne.update).not.toHaveProperty('$set');
  });

  it('generates consistent identifiers across repeated imports', async () => {
    await importHistoricalRecords(collection, [record], true);
    await importHistoricalRecords(collection, [record], true);

    const first = collection.bulkWrite.mock.calls[0][0][0];
    const second = collection.bulkWrite.mock.calls[1][0][0];

    expect(first.updateOne.filter._id.toString()).toBe(second.updateOne.filter._id.toString());
  });

  it('rejects invalid records before writing', async () => {
    const invalid = {
      ...record,
      location: { country: 'Canada' },
    };

    await expect(importHistoricalRecords(collection, [record, invalid], true)).rejects.toThrow();

    expect(collection.bulkWrite).not.toHaveBeenCalled();
  });

  it('avoids database writes for empty records', async () => {
    const result = await importHistoricalRecords(collection, [], true);

    expect(result.planned).toBe(0);
    expect(result.inserted).toBe(0);
    expect(collection.bulkWrite).not.toHaveBeenCalled();
  });

  it('keeps historical contributors inactive', async () => {
    await importHistoricalRecords(collection, [{ ...record, isActive: true }], true);

    const operations = collection.bulkWrite.mock.calls[0][0];

    expect(operations[0].updateOne.update.$setOnInsert.isActive).toBe(false);
  });

  it('propagates database write failures', async () => {
    collection.bulkWrite.mockRejectedValueOnce(new Error('Write failed'));

    await expect(importHistoricalRecords(collection, [record], true)).rejects.toThrow(
      'Write failed',
    );
  });
});
describe('parseAuditOptions', () => {
  it('defaults to dry-run mode', () => {
    expect(parseAuditOptions([])).toEqual({ apply: false });
  });

  it('accepts the explicit apply flag', () => {
    expect(parseAuditOptions(['--apply'])).toEqual({ apply: true });
  });

  it.each([
    ['../example.json'],
    ['C:\\example.json'],
    ['/tmp/example.json'],
    ['--unknown'],
    ['--apply=true'],
  ])('rejects unsupported argument %s', (argument) => {
    expect(() => parseAuditOptions([argument])).toThrow('Invalid command options.');
  });

  it('rejects multiple arguments', () => {
    expect(() => parseAuditOptions(['--apply', 'example.json'])).toThrow(
      'Invalid command options.',
    );
  });

  it('rejects duplicate apply flags', () => {
    expect(() => parseAuditOptions(['--apply', '--apply'])).toThrow('Invalid command options.');
  });
});
