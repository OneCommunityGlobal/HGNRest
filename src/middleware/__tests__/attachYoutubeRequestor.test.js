jest.mock('../../utilities/jwtVerificationLogic', () => jest.fn());

const jwtVerificationLogic = require('../../utilities/jwtVerificationLogic');
const { attachYoutubeRequestor } = require('../attachYoutubeRequestor');

describe('attachYoutubeRequestor middleware', () => {
  let req;
  let res;
  let next;

  beforeEach(() => {
    jest.clearAllMocks();
    req = {
      header: jest.fn(),
    };
    res = {
      headersSent: false,
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };
    next = jest.fn();
  });

  it('verifies the Authorization header, attaches req.requestor, and calls next()', () => {
    req.header.mockReturnValue('Bearer valid-jwt-token');
    jwtVerificationLogic.mockReturnValue({
      userid: 'user-123',
      role: 'Administrator',
      permissions: { frontPermissions: ['postYoutubeContent'] },
    });

    attachYoutubeRequestor(req, res, next);

    expect(req.header).toHaveBeenCalledWith('Authorization');
    expect(jwtVerificationLogic).toHaveBeenCalledWith('Bearer valid-jwt-token', res);
    expect(req.requestor).toEqual({
      requestorId: 'user-123',
      role: 'Administrator',
      permissions: { frontPermissions: ['postYoutubeContent'] },
    });
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('returns early without setting req.requestor or calling next() when jwtVerificationLogic already sent a response', () => {
    req.header.mockReturnValue(undefined);
    jwtVerificationLogic.mockImplementation((_token, response) => {
      response.headersSent = true;
      return undefined;
    });

    const result = attachYoutubeRequestor(req, res, next);

    expect(req.header).toHaveBeenCalledWith('Authorization');
    expect(jwtVerificationLogic).toHaveBeenCalledWith(undefined, res);
    expect(result).toBeUndefined();
    expect(req.requestor).toBeUndefined();
    expect(next).not.toHaveBeenCalled();
  });
});
