jest.mock('../../../utilities/permissions', () => ({
  hasPermission: jest.fn(),
}));

const { hasPermission } = require('../../../utilities/permissions');
const { checkAppAccess } = require('../utils');

describe('automation utils', () => {
  describe('checkAppAccess', () => {
    const requestor = { requestorId: 'user123', role: 'Administrator' };

    beforeEach(() => {
      jest.clearAllMocks();
    });

    it('checks the manageHGNAccessSetup permission for the requestor', async () => {
      hasPermission.mockResolvedValue(true);

      await checkAppAccess(requestor);

      expect(hasPermission).toHaveBeenCalledTimes(1);
      expect(hasPermission).toHaveBeenCalledWith(requestor, 'manageHGNAccessSetup');
    });

    it('resolves true when the requestor has the permission', async () => {
      hasPermission.mockResolvedValue(true);

      await expect(checkAppAccess(requestor)).resolves.toBe(true);
    });

    it('resolves false when the requestor lacks the permission', async () => {
      hasPermission.mockResolvedValue(false);

      await expect(checkAppAccess(requestor)).resolves.toBe(false);
    });

    it('returns a promise even when hasPermission returns synchronously', async () => {
      hasPermission.mockReturnValue(true);

      const result = checkAppAccess(requestor);

      expect(result).toBeInstanceOf(Promise);
      await expect(result).resolves.toBe(true);
    });

    it('rejects with the same error when hasPermission rejects', async () => {
      const error = new Error('permission lookup failed');
      hasPermission.mockRejectedValue(error);

      await expect(checkAppAccess(requestor)).rejects.toBe(error);
    });

    it.each([undefined, null])('passes a %p requestor through unchanged', async (value) => {
      hasPermission.mockResolvedValue(false);

      await expect(checkAppAccess(value)).resolves.toBe(false);
      expect(hasPermission).toHaveBeenCalledWith(value, 'manageHGNAccessSetup');
    });
  });
});
