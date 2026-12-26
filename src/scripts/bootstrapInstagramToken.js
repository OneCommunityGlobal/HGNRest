const { encryptToken } = require('../services/instagramTokenStorage');
require('dotenv').config();
const mongoose = require('mongoose');
const MetaToken = require('../models/metaToken');

async function seed() {
  const accessToken = encryptToken(process.env.INSTAGRAM_ACCESS_TOKEN);
  const expiresInSeconds = Number(process.env.INSTAGRAM_TOKEN_TTL_SECONDS || 5184000);
  if (!Number.isFinite(expiresInSeconds) || expiresInSeconds <= 0)
    throw new Error('Invalid token lifetime.');
  const appName = process.env.appName || 'HGNRest';
  const uri = `mongodb+srv://${encodeURIComponent(process.env.user)}:${encodeURIComponent(process.env.password)}@${process.env.cluster}/${process.env.dbName}?retryWrites=true&w=majority&appName=${appName}`;
  await mongoose.connect(uri, {
    useNewUrlParser: true,
    useUnifiedTopology: true,
  });

  const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);

  await MetaToken.findOneAndUpdate(
    { platform: 'instagram' },
    { accessToken, expiresAt, lastRefreshedAt: new Date() },
    { upsert: true },
  );

  await mongoose.disconnect();
  process.exit(0);
}

seed().catch((err) => {
  console.error('❌ Seed failed:', err.message);
  process.exit(1);
});
