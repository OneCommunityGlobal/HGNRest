jest.mock('../../utilities/nodeCache', () =>
  jest.fn(() => ({
    hasCache: jest.fn(() => false),
    getCache: jest.fn(),
    removeCache: jest.fn(),
    setCache: jest.fn(),
  })),
);

const jwt = require('jsonwebtoken');
const config = require('../../config');
const logger = require('../../startup/logger');
const userProfileController = require('../userProfileController');

const ownId = '64a000000000000000000001';
const otherId = '64a000000000000000000002';

const activeUser = {
  _id: ownId,
  role: 'Volunteer',
  permissions: { frontPermissions: [] },
  firstName: 'Test',
  lastName: 'Volunteer',
  email: 'test.volunteer@example.org',
  isActive: true,
};

// Calls refreshToken as the signed-in user ownId, asking for userId
const refresh = async ({ userId = ownId, user = activeUser, findError } = {}) => {
  const model = {
    findById: jest.fn(async () => {
      if (findError) throw findError;
      return user;
    }),
  };
  const res = { status: jest.fn(), send: jest.fn() };
  res.status.mockReturnValue(res);
  await userProfileController(model).refreshToken(
    { params: { userId }, body: { requestor: { requestorId: ownId } } },
    res,
  );
  return { model, res };
};

describe('refreshToken', () => {
  it("refuses someone else's token before reading the database", async () => {
    const { model, res } = await refresh({ userId: otherId });
    expect(res.status).toHaveBeenCalledWith(403);
    expect(model.findById).not.toHaveBeenCalled();
  });

  it('refuses a malformed id', async () => {
    const { model, res } = await refresh({ userId: 'not-an-id' });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(model.findById).not.toHaveBeenCalled();
  });

  it('gives your own token the same fields as login, and an expiry', async () => {
    const { res } = await refresh();
    expect(res.status).toHaveBeenCalledWith(200);
    const claims = jwt.verify(res.send.mock.calls[0][0].refreshToken, config.JWT_SECRET);
    expect(claims).toMatchObject({
      userid: ownId,
      role: 'Volunteer',
      firstName: 'Test',
      lastName: 'Volunteer',
      email: 'test.volunteer@example.org',
    });
    expect(claims.exp).toBeGreaterThan(Date.now() / 1000);
  });

  it('refuses a missing or inactive account', async () => {
    expect((await refresh({ user: null })).res.status).toHaveBeenCalledWith(403);
    const inactive = await refresh({ user: { ...activeUser, isActive: false } });
    expect(inactive.res.status).toHaveBeenCalledWith(403);
  });

  it('answers 500 when reading the user fails', async () => {
    jest.spyOn(logger, 'logException').mockImplementation(() => {});
    const { res } = await refresh({ findError: new Error('database down') });
    expect(res.status).toHaveBeenCalledWith(500);
  });
});
