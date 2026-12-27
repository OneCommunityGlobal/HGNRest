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

module.exports = { auditHistoricalCountries };
async function runAudit() {
  const fs = require('node:fs');
  const mongoose = require('mongoose');
  const UserProfile = require('../models/userProfile');

  const filePath = process.argv[2];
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
