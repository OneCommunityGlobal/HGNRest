jest.mock('../../utilities/permissions', () => ({ hasPermission: jest.fn() }));
jest.mock('../../startup/logger', () => ({ logException: jest.fn() }));

const { hasPermission } = require('../../utilities/permissions');
const logger = require('../../startup/logger');
const {
  requirePermission,
  requireListingAndBiddingAdvancedAccess,
  LISTING_AND_BIDDING_ADVANCED_ACCESS,
} = require('../requirePermission');

const makeRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

const requestor = { requestorId: 'u1', role: 'Volunteer' };

describe('requirePermission middleware', () => {
  beforeEach(() => jest.clearAllMocks());

  it('returns 401 when there is no authenticated requestor', async () => {
    const res = makeRes();
    const next = jest.fn();

    await requirePermission('anyAction')({ body: {} }, res, next);
    await requirePermission('anyAction')({}, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.status).toHaveBeenCalledTimes(2);
    expect(hasPermission).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it('returns 403 when the requestor lacks the permission', async () => {
    hasPermission.mockResolvedValue(false);
    const res = makeRes();
    const next = jest.fn();

    await requireListingAndBiddingAdvancedAccess({ body: { requestor } }, res, next);

    expect(hasPermission).toHaveBeenCalledWith(requestor, LISTING_AND_BIDDING_ADVANCED_ACCESS);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({
      error: 'You do not have the listingAndBiddingAdvancedAccess permission.',
    });
    expect(next).not.toHaveBeenCalled();
  });

  it('calls next when the requestor has the permission', async () => {
    hasPermission.mockResolvedValue(true);
    const res = makeRes();
    const next = jest.fn();

    await requireListingAndBiddingAdvancedAccess({ body: { requestor } }, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('returns 500 and logs when the permission lookup throws', async () => {
    hasPermission.mockRejectedValue(new Error('db down'));
    const res = makeRes();
    const next = jest.fn();

    await requireListingAndBiddingAdvancedAccess({ body: { requestor } }, res, next);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(logger.logException).toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });
});
