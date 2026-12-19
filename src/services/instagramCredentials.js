const MetaToken = require('../models/metaToken');
const { decryptToken } = require('./instagramTokenStorage');

const getInstagramCredentials = async () => {
  const tokenDoc = await MetaToken.findOne({ platform: 'instagram' });

  if (!tokenDoc?.accessToken || !(tokenDoc.expiresAt > new Date())) {
    throw new Error('Instagram access token is missing or expired. Refresh required.');
  }

  if (!process.env.INSTAGRAM_ACCOUNT_ID) throw new Error('Instagram account ID is not configured.');
  return {
    instagramAccountId: process.env.INSTAGRAM_ACCOUNT_ID,
    accessToken: decryptToken(tokenDoc.accessToken),
  };
};

module.exports = getInstagramCredentials;
