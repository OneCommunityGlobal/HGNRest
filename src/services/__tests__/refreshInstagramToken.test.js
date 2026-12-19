jest.mock('axios');
jest.mock('../../models/metaToken');

const axios = require('axios');
const { decryptToken } = require('../instagramTokenStorage');
const MetaToken = require('../../models/metaToken');
const refreshInstagramToken = require('../refreshInstagramToken');

describe('refreshInstagramToken', () => {
  const OLD_ENV = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...OLD_ENV,
      INSTAGRAM_TOKEN_KEY: Buffer.alloc(32, 1).toString('base64'),
      META_APP_ID: 'app-id-123',
      META_APP_SECRET: 'app-secret-456',
    };
  });

  afterAll(() => {
    process.env = OLD_ENV;
  });

  it('throws when no Instagram token document exists, without calling the API', async () => {
    MetaToken.findOne.mockResolvedValue(null);

    await expect(refreshInstagramToken()).rejects.toThrow(
      'No Instagram token found — run bootstrap script first.',
    );

    expect(MetaToken.findOne).toHaveBeenCalledWith({ platform: 'instagram' });
    expect(axios.get).not.toHaveBeenCalled();
  });

  describe('when a token document exists', () => {
    const existingToken = {
      platform: 'instagram',
      accessToken: 'old-access-token',
      expiresAt: new Date('2026-01-01T00:00:00Z'),
      lastRefreshedAt: new Date('2025-12-01T00:00:00Z'),
      save: jest.fn(),
    };

    let tokenDoc;

    beforeEach(() => {
      tokenDoc = {
        ...existingToken,
        save: jest.fn().mockResolvedValue(undefined),
      };
      MetaToken.findOne.mockResolvedValue(tokenDoc);
    });

    it('requests a refreshed token from the Graph API with the correct params', async () => {
      axios.get.mockResolvedValue({
        data: { access_token: 'new-access-token', expires_in: 5184000 },
      });

      await refreshInstagramToken();

      expect(axios.get).toHaveBeenCalledTimes(1);
      expect(axios.get).toHaveBeenCalledWith(
        'https://graph.facebook.com/v23.0/oauth/access_token',
        {
          params: {
            grant_type: 'fb_exchange_token',
            client_id: 'app-id-123',
            client_secret: 'app-secret-456',
            fb_exchange_token: 'old-access-token',
          },
          timeout: 15000,
        },
      );
    });

    it('uses the selected Graph API version and decrypts a previously stored token', async () => {
      process.env.META_GRAPH_API_VERSION = 'v24.0';
      axios.get.mockResolvedValue({ data: { access_token: 'next-token', expires_in: 3600 } });
      await refreshInstagramToken();
      await refreshInstagramToken();
      expect(axios.get).toHaveBeenLastCalledWith(
        'https://graph.facebook.com/v24.0/oauth/access_token',
        expect.objectContaining({
          params: expect.objectContaining({ fb_exchange_token: 'next-token' }),
        }),
      );
    });

    it('updates the token document with the new access token and saves it', async () => {
      axios.get.mockResolvedValue({
        data: { access_token: 'new-access-token', expires_in: 5184000 },
      });

      await refreshInstagramToken();

      expect(tokenDoc.accessToken).not.toContain('new-access-token');
      expect(decryptToken(tokenDoc.accessToken)).toBe('new-access-token');
      expect(tokenDoc.save).toHaveBeenCalledTimes(1);
    });

    it('computes expiresAt as now + expires_in seconds', async () => {
      const fixedNow = new Date('2026-06-01T12:00:00Z').getTime();
      jest.spyOn(Date, 'now').mockReturnValue(fixedNow);

      axios.get.mockResolvedValue({
        data: { access_token: 'new-access-token', expires_in: 3600 },
      });

      await refreshInstagramToken();

      expect(tokenDoc.expiresAt).toEqual(new Date(fixedNow + 3600 * 1000));

      Date.now.mockRestore();
    });

    it('sets lastRefreshedAt to the current time', async () => {
      const before = Date.now();
      axios.get.mockResolvedValue({
        data: { access_token: 'new-access-token', expires_in: 3600 },
      });

      await refreshInstagramToken();
      const after = Date.now();

      expect(tokenDoc.lastRefreshedAt).toBeInstanceOf(Date);
      expect(tokenDoc.lastRefreshedAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(tokenDoc.lastRefreshedAt.getTime()).toBeLessThanOrEqual(after);
    });

    it('returns the updated token document', async () => {
      axios.get.mockResolvedValue({
        data: { access_token: 'new-access-token', expires_in: 3600 },
      });

      const result = await refreshInstagramToken();

      expect(result.tokenDoc).toBe(tokenDoc);
      expect(result.refreshed).toBe(true);
    });

    it('propagates the error and does not save if the Graph API call fails', async () => {
      const apiError = new Error('Graph API unavailable');
      axios.get.mockRejectedValue(apiError);

      await expect(refreshInstagramToken()).rejects.toThrow('Graph API unavailable');

      expect(tokenDoc.save).not.toHaveBeenCalled();
    });

    it('propagates the error if saving the token document fails', async () => {
      axios.get.mockResolvedValue({
        data: { access_token: 'new-access-token', expires_in: 3600 },
      });
      const saveError = new Error('DB write failed');
      tokenDoc.save.mockRejectedValue(saveError);

      await expect(refreshInstagramToken()).rejects.toThrow('DB write failed');

      // The in-memory doc was still mutated before the failed save.
      expect(tokenDoc.accessToken).not.toContain('new-access-token');
      expect(decryptToken(tokenDoc.accessToken)).toBe('new-access-token');
    });

    it('overwrites a previously set accessToken, expiresAt, and lastRefreshedAt', async () => {
      axios.get.mockResolvedValue({
        data: { access_token: 'brand-new-token', expires_in: 7200 },
      });

      await refreshInstagramToken();

      expect(tokenDoc.accessToken).not.toBe(existingToken.accessToken);
      expect(tokenDoc.expiresAt.getTime()).not.toBe(existingToken.expiresAt.getTime());
      expect(tokenDoc.lastRefreshedAt.getTime()).not.toBe(existingToken.lastRefreshedAt.getTime());
    });

    it('skips the Graph API call when the token is not close to expiry', async () => {
      tokenDoc.expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

      const result = await refreshInstagramToken();

      expect(result).toEqual({ tokenDoc, refreshed: false });
      expect(axios.get).not.toHaveBeenCalled();
      expect(tokenDoc.save).not.toHaveBeenCalled();
      expect(tokenDoc.accessToken).toBe('old-access-token');
    });

    it('throws only the Meta error message, without leaking the app secret or token', async () => {
      axios.get.mockRejectedValue(
        Object.assign(new Error('Request failed with status code 400'), {
          response: { data: { error: { message: 'Invalid OAuth access token.' } } },
          config: {
            params: { client_secret: 'app-secret-456', fb_exchange_token: 'old-access-token' },
          },
        }),
      );

      const error = await refreshInstagramToken().catch((err) => err);

      expect(error.message).toBe('Instagram token refresh failed: Invalid OAuth access token.');
      expect(error.message).not.toContain('app-secret-456');
      expect(error.message).not.toContain('old-access-token');
      expect(tokenDoc.save).not.toHaveBeenCalled();
    });

    it('reports an unknown error when the rejection has no message', async () => {
      axios.get.mockRejectedValue({});

      await expect(refreshInstagramToken()).rejects.toThrow(
        'Instagram token refresh failed: Unknown error',
      );
    });

    it.each([
      ['has no access_token', { expires_in: 3600 }],
      ['has no expires_in', { access_token: 'new-access-token' }],
      ['has a zero expires_in', { access_token: 'new-access-token', expires_in: 0 }],
    ])('throws and does not save when the response %s', async (_label, data) => {
      axios.get.mockResolvedValue({ data });

      await expect(refreshInstagramToken()).rejects.toThrow(
        'Instagram token refresh failed: response had no access_token or expires_in.',
      );

      expect(tokenDoc.save).not.toHaveBeenCalled();
      expect(tokenDoc.accessToken).toBe('old-access-token');
    });
  });
});
