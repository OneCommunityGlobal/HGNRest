const { encryptToken, decryptToken } = require('../instagramTokenStorage');

const originalEnv = process.env;
beforeEach(() => {
  process.env = { ...originalEnv, INSTAGRAM_TOKEN_KEY: Buffer.alloc(32, 1).toString('base64') };
});
afterEach(() => {
  process.env = originalEnv;
});

it('randomizes stored values and reads legacy values', () => {
  const saved = encryptToken('test-token');
  expect(saved).not.toEqual(encryptToken('test-token'));
  expect(decryptToken(saved)).toBe('test-token');
  expect(() => decryptToken('ig:v1:bad')).toThrow('Invalid stored');
  expect(decryptToken('legacy')).toBe('legacy');
});

it('rejects missing credentials or an invalid storage key', () => {
  expect(() => encryptToken('')).toThrow('Missing');
  delete process.env.INSTAGRAM_TOKEN_KEY;
  expect(() => encryptToken('test-token')).toThrow('INSTAGRAM_TOKEN_KEY');
});

it('does not return token data when the configured key is wrong', () => {
  const saved = encryptToken('test-token');
  process.env.INSTAGRAM_TOKEN_KEY = Buffer.alloc(32, 2).toString('base64');
  expect(() => decryptToken(saved)).toThrow();
});
