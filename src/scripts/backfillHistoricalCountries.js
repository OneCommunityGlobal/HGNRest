const normalize = (value) =>
  typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').toLowerCase() : '';

const getFullName = (profile) => normalize(`${profile.firstName || ''} ${profile.lastName || ''}`);

function auditHistoricalCountries(records, profiles) {
  const profilesByName = new Map();

  profiles.forEach((profile) => {
    const name = getFullName(profile);

    if (!name) return;

    if (!profilesByName.has(name)) {
      profilesByName.set(name, []);
    }

    profilesByName.get(name).push(profile);
  });

  const sourceNames = new Map();

  records.forEach((record) => {
    const name = normalize(record.name);
    sourceNames.set(name, (sourceNames.get(name) || 0) + 1);
  });

  return records.map((record) => {
    const name = normalize(record.name);
    const country = normalize(record.country);
    const matches = profilesByName.get(name) || [];

    if (!name || !country) {
      return { ...record, status: 'incomplete' };
    }

    if (sourceNames.get(name) > 1) {
      return { ...record, status: 'duplicate-source' };
    }

    if (!matches.length) {
      return { ...record, status: 'unmatched' };
    }

    if (matches.length > 1) {
      return { ...record, status: 'ambiguous' };
    }

    const [profile] = matches;

    const existingCountry =
      normalize(profile.location?.country) || normalize(profile.homeCountry?.country);

    if (existingCountry) {
      return { ...record, status: 'existing-country' };
    }

    return {
      ...record,
      profileId: profile._id,
      status: 'pending-verification',
    };
  });
}

function normalizeCountry(value) {
  const country = normalize(value);

  const aliases = new Map([
    ['usa', 'united states'],
    ['u.s.a.', 'united states'],
    ['united states of america', 'united states'],
    ['uk', 'united kingdom'],
    ['reino unido', 'united kingdom'],
    ['türkiye', 'turkey'],
    ['turkiye', 'turkey'],
  ]);

  return aliases.get(country) || country;
}

function auditCountryCoverage(officialCountries, profiles, locations) {
  const existing = new Set();

  profiles.forEach((profile) => {
    const country =
      normalizeCountry(profile.location?.country) || normalizeCountry(profile.homeCountry?.country);

    if (country) existing.add(country);
  });

  locations.forEach((location) => {
    const country = normalizeCountry(location.location?.country);

    if (country) existing.add(country);
  });

  const official = new Set(officialCountries.map(normalizeCountry).filter(Boolean));

  const missing = [...official].filter((country) => !existing.has(country));

  return {
    officialCount: official.size,
    existingCount: existing.size,
    matchedCount: official.size - missing.length,
    missingCount: missing.length,
    missing,
  };
}
function selectHistoricalContributors(records, missingCountries) {
  const missing = new Set(missingCountries.map(normalizeCountry).filter(Boolean));

  const selected = new Map();

  records.forEach((record) => {
    const country = normalizeCountry(record.country);
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    const role = typeof record.role === 'string' ? record.role.trim() : '';

    if (!missing.has(country) || !name) return;

    if (/https?:\/\/|[?@]|\bwww\./i.test(name)) return;

    if (!/^[\p{L}\p{M}\s.'’-]+$/u.test(name)) return;

    const hasFullName = name.split(/\s+/).length > 1;
    const score = (hasFullName ? 2 : 0) + (role ? 1 : 0);

    const existing = selected.get(country);

    if (!existing || score > existing.score) {
      selected.set(country, {
        country: record.country.trim(),
        name,
        role,
        score,
      });
    }
  });

  const candidates = [...selected.values()].map(({ country, name, role }) => ({
    country,
    name,
    role,
  }));

  const unresolved = [...missing].filter((country) => !selected.has(country));

  return {
    candidates,
    unresolved,
    selectedCount: candidates.length,
    unresolvedCount: unresolved.length,
  };
}
function buildHistoricalMapRecords(candidates, coordinates) {
  const records = [];
  const skipped = [];
  const processed = new Set();

  candidates.forEach((candidate) => {
    const country = normalizeCountry(candidate.country);
    const name = candidate.name?.trim();
    const coords = coordinates[country];

    if (!country || !name || processed.has(country)) {
      skipped.push({ country, reason: 'Invalid or duplicate record' });
      return;
    }

    if (
      !coords ||
      !Number.isFinite(coords.lat) ||
      !Number.isFinite(coords.lng) ||
      Math.abs(coords.lat) > 90 ||
      Math.abs(coords.lng) > 180
    ) {
      skipped.push({ country, reason: 'Invalid coordinates' });
      return;
    }

    const [firstName, ...remainingNames] = name.split(/\s+/);

    records.push({
      title: 'Prior to HGN Data Collection',
      firstName,
      lastName: remainingNames.join(' '),
      jobTitle: candidate.role?.trim() || '',
      isActive: false,
      location: {
        userProvided: `${candidate.country} (approximate country-level location)`,
        country: candidate.country.trim(),
        city: '',
        coords: {
          lat: String(coords.lat),
          lng: String(coords.lng),
        },
      },
    });

    processed.add(country);
  });

  return {
    records,
    skipped,
    generatedCount: records.length,
    skippedCount: skipped.length,
  };
}
module.exports = {
  auditHistoricalCountries,
  auditCountryCoverage,
  selectHistoricalContributors,
  buildHistoricalMapRecords,
};
async function runAudit() {
  const fs = require('node:fs');
  const mongoose = require('mongoose');
  const UserProfile = require('../models/userProfile');

  const filePath = process.argv[2];
  const officialPath = process.argv[3];

  if (!officialPath || !fs.existsSync(officialPath)) {
    throw new Error('Official countries file not found.');
  }

  const officialCountries = JSON.parse(fs.readFileSync(officialPath, 'utf8'));

  if (!Array.isArray(officialCountries)) {
    throw new Error('Invalid official countries format.');
  }
  const uri = process.env.HGN_AUDIT_URI;

  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error('Historical records file not found.');
  }

  const records = JSON.parse(fs.readFileSync(filePath, 'utf8'));

  if (!Array.isArray(records)) {
    throw new Error('Invalid historical records format.');
  }

  if (!uri) {
    throw new Error('A read-only database connection is required.');
  }

  const client = new mongoose.mongo.MongoClient(uri);

  try {
    await client.connect();

    const profiles = await client
      .db()
      .collection(UserProfile.collection.name)
      .find(
        {},
        {
          projection: {
            firstName: 1,
            lastName: 1,
            'location.country': 1,
            'homeCountry.country': 1,
          },
        },
      )
      .toArray();

    const results = auditHistoricalCountries(records, profiles);
    const locations = await client
      .db()
      .collection('maplocations')
      .find({}, { projection: { 'location.country': 1 } })
      .toArray();

    const coverage = auditCountryCoverage(officialCountries, profiles, locations);
    const selection = selectHistoricalContributors(records, coverage.missing);

    console.table({
      selectedContributors: selection.selectedCount,
      unresolvedCountries: selection.unresolvedCount,
    });

    console.log('Countries requiring review:', selection.unresolved);

    console.table({
      officialCountries: coverage.officialCount,
      databaseCountries: coverage.existingCount,
      matchedCountries: coverage.matchedCount,
      missingCountries: coverage.missingCount,
    });

    console.log('Missing countries:', coverage.missing);

    const summary = results.reduce((totals, item) => {
      const counts = totals;
      counts[item.status] = (counts[item.status] || 0) + 1;
      return counts;
    }, {});

    console.table(summary);
    console.log('Total historical records:', records.length);
    console.log('Read-only audit completed. No records modified.');
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  runAudit().catch(() => {
    console.error('Audit failed. Check the input file and database configuration.');
    process.exitCode = 1;
  });
}
