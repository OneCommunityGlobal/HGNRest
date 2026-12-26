const { createCipheriv, createDecipheriv, randomBytes } = require('node:crypto');

const PREFIX = 'ig:v1:';

function tokenKey() {
  const key = Buffer.from(process.env.INSTAGRAM_TOKEN_KEY || '', 'base64');
  if (key.length !== 32) {
    throw new Error('Set INSTAGRAM_TOKEN_KEY to a base64-encoded 32-byte key.');
  }
  return key;
}

function encryptToken(value) {
  if (!value) throw new Error('Missing Instagram access token.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', tokenKey(), iv);
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

function decryptToken(value) {
  // Legacy records are encrypted on the next successful refresh.
  if (!value.startsWith(PREFIX)) return value;
  const payload = Buffer.from(value.slice(PREFIX.length), 'base64');
  if (payload.length <= 28) throw new Error('Invalid stored Instagram credential.');
  const decipher = createDecipheriv('aes-256-gcm', tokenKey(), payload.subarray(0, 12), {
    authTagLength: 16,
  });
  decipher.setAuthTag(payload.subarray(12, 28));
  return Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString('utf8');
}

module.exports = { encryptToken, decryptToken, tokenKey };
