const MetaToken = require('../models/metaToken');
const { decryptToken } = require('./instagramTokenStorage');

const getInstagramCredentials = async () => {
  const tokenDoc = await MetaToken.findOne({ platform: 'instagram' });

  const expiresAt = new Date(tokenDoc?.expiresAt).getTime();
  if (!tokenDoc?.accessToken || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    throw new Error('Instagram access token is missing or expired. Refresh required.');
  }

  if (!process.env.INSTAGRAM_ACCOUNT_ID) throw new Error('Instagram account ID is not configured.');
  return {
    instagramAccountId: process.env.INSTAGRAM_ACCOUNT_ID,
    accessToken: decryptToken(tokenDoc.accessToken),
  };
};

module.exports = getInstagramCredentials;
