const userService = require('../services/userService');
const { PROTECTED_EMAIL_ACCOUNT, ALLOWED_EMAIL_ACCOUNT } = require('./constants');
const { canRequestorUpdateUser } = require('./permissions');

// Mock modules
jest.mock('../startup/logger', () => ({
  logException: jest.fn(),
  logInfo: jest.fn(), // Add any other mocked methods if needed
}));
jest.mock('../services/userService');
jest.mock('./nodeCache', () =>
  jest.fn().mockImplementation(() => ({
    hasCache: jest.fn(),
    getCache: jest.fn(),
    setCache: jest.fn(),
  })),
);

// Mock function return
const mockGetUserIdAndEmailByEmails = (value) =>
  jest
    .spyOn(userService, 'getUserIdAndEmailByEmails')
    .mockImplementationOnce(() => Promise.resolve(value));

describe('canRequestorUpdateUser', () => {
  let serverCache;

  beforeEach(() => {
    jest.clearAllMocks();
    serverCache = require('./nodeCache')();
    // Each test starts without the account lists and answers of the one before
    const cache = jest.requireActual('./nodeCache')();
    cache.removeCache('protectedEmailAccountIds');
    cache.removeCache('allowedEmailAccountIds');
    jest.spyOn(userService, 'getUserIdAndEmailByEmails').mockReset();
  });

  it('should return true if requestorId is not in protectedEmailAccountIds and targetUserId is also not in protectedEmailAccountIds', async () => {
    serverCache.hasCache.mockReturnValue(false);
    mockGetUserIdAndEmailByEmails([
      { _id: 'protectedUserId_1', email: PROTECTED_EMAIL_ACCOUNT[0] },
      { _id: 'protectedUserId_2', email: PROTECTED_EMAIL_ACCOUNT[1] },
      { _id: 'protectedUserId_3', email: PROTECTED_EMAIL_ACCOUNT[2] },
      { _id: 'protectedUserId_4', email: PROTECTED_EMAIL_ACCOUNT[3] },
    ]);

    const result = await canRequestorUpdateUser('nonProctedId_1', 'nonProctedId_2');
    expect(result).toBe(true);
  });

  it('should return true if requestorId is in protectedEmailAccountIds and targetUserId is also in protectedEmailAccountIds', async () => {
    serverCache.hasCache.mockReturnValue(false);
    mockGetUserIdAndEmailByEmails([
      { _id: 'protectedUserId_1', email: PROTECTED_EMAIL_ACCOUNT[0] },
      { _id: 'protectedUserId_2', email: PROTECTED_EMAIL_ACCOUNT[1] },
      { _id: 'protectedUserId_3', email: PROTECTED_EMAIL_ACCOUNT[2] },
      { _id: 'protectedUserId_4', email: PROTECTED_EMAIL_ACCOUNT[3] },
    ]);

    const result = await canRequestorUpdateUser('protectedUserId_1', 'protectedUserId_2');
    expect(result).toBe(true);
  });

  it('should return false if requestorId is not in protectedEmailAccountIds and targetUserId is in protectedEmailAccountIds', async () => {
    serverCache.hasCache.mockReturnValue(false);
    mockGetUserIdAndEmailByEmails([
      { _id: 'protectedUserId_1', email: PROTECTED_EMAIL_ACCOUNT[0] },
      { _id: 'protectedUserId_2', email: PROTECTED_EMAIL_ACCOUNT[1] },
      { _id: 'protectedUserId_3', email: PROTECTED_EMAIL_ACCOUNT[2] },
      { _id: 'protectedUserId_4', email: PROTECTED_EMAIL_ACCOUNT[3] },
    ]);

    const result = await canRequestorUpdateUser('nonProctedId_1', 'protectedUserId_2');
    expect(result).toBe(false);
  });

  it('should return true if requestorId is in protectedEmailAccountIds and targetUserId is not in protectedEmailAccountIds', async () => {
    serverCache.hasCache.mockReturnValue(false);
    mockGetUserIdAndEmailByEmails([
      { _id: 'protectedUserId_1', email: PROTECTED_EMAIL_ACCOUNT[0] },
      { _id: 'protectedUserId_2', email: PROTECTED_EMAIL_ACCOUNT[1] },
      { _id: 'protectedUserId_3', email: PROTECTED_EMAIL_ACCOUNT[2] },
      { _id: 'protectedUserId_4', email: PROTECTED_EMAIL_ACCOUNT[3] },
    ]);

    const result = await canRequestorUpdateUser('protectedUserId_2', 'nonProctedId_1');
    expect(result).toBe(true);
  });

  describe('when the targetUserId is written in another way', () => {
    const allowedId = '5f8a1b2c3d4e5f60718293aa';
    const protectedId = '5f8a1b2c3d4e5f60718293bb';
    const otherId = '5f8a1b2c3d4e5f60718293cc';

    // Each form finds the same account in the database
    const inCapitals = (id) => id.toUpperCase();
    const in12Characters = (id) => Buffer.from(id, 'hex').toString('latin1');
    const in12HigherCharacters = (id) =>
      Array.from(in12Characters(id), (c) => String.fromCharCode(c.charCodeAt(0) + 256)).join('');
    const forms = [
      ['capital letters', inCapitals],
      ['12 characters', in12Characters],
      ['12 characters with higher codes', in12HigherCharacters],
    ];

    beforeEach(() => {
      mockGetUserIdAndEmailByEmails([
        { _id: allowedId, email: ALLOWED_EMAIL_ACCOUNT[0] },
        { _id: protectedId, email: PROTECTED_EMAIL_ACCOUNT[3] },
      ]);
    });

    it.each(forms)('should return false for a protected account in %s', async (_form, write) => {
      expect(await canRequestorUpdateUser(otherId, write(protectedId))).toBe(false);
    });

    it.each(forms)('should return true for any other account in %s', async (_form, write) => {
      expect(await canRequestorUpdateUser(protectedId, write(otherId))).toBe(true);
    });

    it.each(forms)('should return true for an allowed requestor in %s', async (_form, write) => {
      expect(await canRequestorUpdateUser(allowedId, write(protectedId))).toBe(true);
    });
  });
});
