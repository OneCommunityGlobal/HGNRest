const MAX_LATITUDE = 90;
const MAX_LONGITUDE = 180;
const OBJECT_ID_HEX_LENGTH = 24;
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
    const name = candidate.name
      ?.trim()
      .replace(/^(?:Eng|Dr|Prof|Mr|Mrs|Ms)\.\s+/i, '')
      .trim();
    const coords = coordinates[country];

    if (!country || !name || processed.has(country)) {
      skipped.push({ country, reason: 'Invalid or duplicate record' });
      return;
    }

    if (
      !coords ||
      !Number.isFinite(coords.lat) ||
      !Number.isFinite(coords.lng) ||
      Math.abs(coords.lat) > MAX_LATITUDE ||
      Math.abs(coords.lng) > MAX_LONGITUDE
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
async function importHistoricalRecords(collection, records, apply = false) {
  const mongoose = require('mongoose');
  const crypto = require('node:crypto');
  const MapLocation = require('../models/mapLocation');

  const documents = records.map((record) => {
    const country = normalizeCountry(record.location.country);

    const id = crypto
      .createHash('sha256')
      .update(`historical-country:${country}`)
      .digest('hex')
      .slice(0, OBJECT_ID_HEX_LENGTH);

    const document = new MapLocation({
      ...record,
      _id: new mongoose.Types.ObjectId(id),
      isActive: false,
    });

    const error = document.validateSync();

    if (error) {
      throw new Error('Historical record validation failed.');
    }

    return document.toObject();
  });

  if (!apply || !documents.length) {
    return {
      planned: documents.length,
      inserted: 0,
    };
  }

  const operations = documents.map((document) => ({
    updateOne: {
      filter: {
        _id: document._id,
        'location.country': document.location.country,
      },
      update: {
        $setOnInsert: document,
      },
      upsert: true,
    },
  }));

  const result = await collection.bulkWrite(operations, {
    ordered: true,
  });

  return {
    planned: documents.length,
    inserted: result.upsertedCount ?? result.nUpserted ?? 0,
  };
}

function parseAuditOptions(flags) {
  if (flags.length > 1 || flags.some((flag) => flag !== '--apply')) {
    throw new Error('Invalid command options.');
  }

  return {
    apply: flags.includes('--apply'),
  };
}

function loadHistoricalData() {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');

  const inputDirectory = path.join(os.homedir(), 'hgn-historical-data');

  const directoryInfo = fs.lstatSync(inputDirectory);

  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) {
    throw new Error('Invalid historical data directory.');
  }

  const allowedFiles = new Set([
    'updatedHistoricalCountries.json',
    'updatedOfficialCountries.json',
    'historicalCountryCoordinates.json',
  ]);

  const readJson = (filename) => {
    if (!allowedFiles.has(filename)) {
      throw new Error('Unapproved input file.');
    }

    const filePath = path.join(inputDirectory, filename);
    const fileInfo = fs.lstatSync(filePath);

    if (!fileInfo.isFile() || fileInfo.isSymbolicLink()) {
      throw new Error('Invalid historical data file.');
    }

    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  };

  const records = readJson('updatedHistoricalCountries.json');
  const countries = readJson('updatedOfficialCountries.json');
  const coordinates = readJson('historicalCountryCoordinates.json');

  if (
    !Array.isArray(records) ||
    !Array.isArray(countries) ||
    !coordinates ||
    typeof coordinates !== 'object' ||
    Array.isArray(coordinates)
  ) {
    throw new Error('Invalid input data.');
  }

  return { records, countries, coordinates };
}

module.exports = {
  auditHistoricalCountries,
  auditCountryCoverage,
  selectHistoricalContributors,
  buildHistoricalMapRecords,
  importHistoricalRecords,
  parseAuditOptions,
  loadHistoricalData,
};

async function runAudit() {
  const mongoose = require('mongoose');
  const UserProfile = require('../models/userProfile');

  const { apply } = parseAuditOptions(process.argv.slice(2));
  const uri = process.env.HGN_AUDIT_URI;

  if (!uri) {
    throw new Error('Database connection is required.');
  }

  const { records, countries, coordinates } = loadHistoricalData();

  const client = new mongoose.mongo.MongoClient(uri, {
    useNewUrlParser: true,
    useUnifiedTopology: true,
  });

  try {
    await client.connect();

    const db = client.db();

    if (apply && process.env.HGN_IMPORT_DB !== db.databaseName) {
      throw new Error('Explicit database confirmation required.');
    }

    const collection = db.collection('maplocations');

    const profiles = await db
      .collection(UserProfile.collection.name)
      .find(
        {},
        {
          projection: {
            'location.country': 1,
            'homeCountry.country': 1,
          },
        },
      )
      .toArray();

    const getLocations = () =>
      collection.find({}, { projection: { 'location.country': 1 } }).toArray();

    const locations = await getLocations();

    const coverage = auditCountryCoverage(countries, profiles, locations);

    const selection = selectHistoricalContributors(records, coverage.missing);

    const generated = buildHistoricalMapRecords(selection.candidates, coordinates);

    if (apply && generated.skippedCount > 0) {
      throw new Error('Resolve invalid records before applying.');
    }

    const result = await importHistoricalRecords(collection, generated.records, apply);

    const finalLocations = apply ? await getLocations() : locations;

    const finalCoverage = auditCountryCoverage(countries, profiles, finalLocations);

    console.table({
      mode: apply ? 'APPLY' : 'DRY RUN',
      officialCountries: coverage.officialCount,
      existingCountries: coverage.existingCount,
      missingCountries: coverage.missingCount,
      selectedContributors: selection.selectedCount,
      validatedRecords: result.planned,
      insertedRecords: result.inserted,
      skippedRecords: generated.skippedCount,
      unresolvedCountries: selection.unresolvedCount,
      remainingMissingCountries: finalCoverage.missingCount,
    });
    if (!apply) {
      console.log('Validated historical contributors proposed for import:');

      console.table(
        generated.records.map((record) => ({
          country: record.location.country,
          firstName: record.firstName,
          lastName: record.lastName || 'Not available',
          role: record.jobTitle || 'Not available',
          status: 'Inactive',
          locationAccuracy: 'Approximate country-level',
        })),
      );
    }

    if (!apply) {
      console.log('Dry run completed. No database records modified.');
    }
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  runAudit().catch(() => {
    console.error(
      'Historical import failed. Check configuration and input data. Verify database state before retrying.',
    );
    process.exitCode = 1;
  });
}
