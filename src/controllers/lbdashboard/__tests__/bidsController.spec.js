/**
 * Unit tests for the lbdashboard bids controller (bids + PayPal order flow).
 *
 * PayPal (axios), the models, sockets, email and the payments / bid-deadline controllers are mocked.
 * card-validator is the real library, so card checks behave as in production.
 *
 * `test.failing` cases describe the intended behaviour of known bugs: they pass while the bug
 * exists and will start failing once it is fixed — then switch them to a normal `it`.
 */

const mockPayments = {
  postPayments: jest.fn(),
  postPaymentsWithoutCard: jest.fn(),
  postPaymentUpdateOrderWithoutCard: jest.fn(),
  postPaymentAuthorizationsWithoutCard: jest.fn(),
  postPaymentCheckoutNowWithoutCard: jest.fn(),
  postPaymentStatusWithoutCard: jest.fn(),
};
const mockAddBidToHistory = jest.fn();

jest.mock('axios', () => ({ get: jest.fn(), post: jest.fn(), patch: jest.fn() }));
jest.mock('../../../models/lbdashboard/payments', () => ({ findOne: jest.fn() }));
jest.mock('../../../models/lbdashboard/users', () => ({ findOne: jest.fn() }));
jest.mock('../../../models/lbdashboard/listings', () => ({ findOne: jest.fn() }));
jest.mock('../../../models/lbdashboard/bidDeadline', () => ({ name: 'BidDeadlines' }));
jest.mock('../../../sockets/BiddingService/connServer', () => ({ getIO: jest.fn() }));
jest.mock('../../../utilities/emailSender', () => jest.fn());
jest.mock('../paymentsController', () => jest.fn(() => mockPayments));
jest.mock('../bidDeadlinesController', () =>
  jest.fn(() => ({ addBidToHistory: mockAddBidToHistory })),
);

const axios = require('axios');
const Payments = require('../../../models/lbdashboard/payments');
const Users = require('../../../models/lbdashboard/users');
const Listings = require('../../../models/lbdashboard/listings');
const BidDeadlines = require('../../../models/lbdashboard/bidDeadline');
const { getIO } = require('../../../sockets/BiddingService/connServer');
const emailSender = require('../../../utilities/emailSender');
const bidsControllerFactory = require('../bidsController');

const BASE_URL = 'https://api-m.sandbox.paypal.com';
const TOKEN = 'access-token-123';
const USER = { _id: 'user-1', name: 'Jane Doe', email: 'jane@example.com' };
const LISTING = { _id: 'listing-1' };
const ORDER = {
  id: 'ORDER-1',
  status: 'CREATED',
  links: [
    { rel: 'self', href: `${BASE_URL}/v2/checkout/orders/ORDER-1` },
    { rel: 'approve', href: 'https://www.sandbox.paypal.com/checkoutnow?token=ORDER-1' },
  ],
};
const expiryYear = new Date().getFullYear() + 3;
const VALID_CARD = { cardNumber: '4111111111111111', expiry: `12/31/${expiryYear}`, cvv: '123' };

// ---------------------------------------------------------------------------- helpers

const makeRes = () => {
  const res = { headersSent: false };
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

/** A Bids model: constructor whose instances `save()`, plus static find/findOne. */
const makeBidsModel = () => {
  const Bids = jest.fn(function Bid(data) {
    Object.assign(this, data);
    this.save = jest.fn().mockResolvedValue({ _id: 'bid-1', ...data });
  });
  Bids.find = jest.fn();
  Bids.findOne = jest.fn();
  return Bids;
};

/** An axios-style HTTP error, like PayPal returns. */
const paypalError = (error, message = 'Request failed') =>
  Object.assign(new Error(message), { response: { data: { error } } });

/**
 * Route axios.post by URL substring. A value that is an Error rejects; anything else resolves
 * as `{ data: value }`. The OAuth token route succeeds unless overridden.
 */
const mockPost = (routes = {}) => {
  const all = { '/v1/oauth2/token': { access_token: TOKEN }, ...routes };
  axios.post.mockImplementation(async (url) => {
    const key = Object.keys(all).find((k) => url.includes(k));
    if (!key) throw new Error(`Unexpected POST ${url}`);
    if (all[key] instanceof Error) throw all[key];
    return { data: all[key] };
  });
};

const postCall = (fragment) => axios.post.mock.calls.find(([url]) => url.includes(fragment));

const bidBody = (overrides = {}) => ({
  listingId: LISTING._id,
  termsAgreed: true,
  email: USER.email,
  phone: '555-123-4567',
  startDate: '12/10/2026',
  endDate: '12/13/2026', // 3 nights
  biddingHistory: { bidPrice: 100 },
  ...overrides,
});

const cardBody = (overrides = {}) => ({
  ...bidBody(),
  card: { ...VALID_CARD },
  name: 'Jane Doe',
  ...overrides,
});

// ---------------------------------------------------------------------------- setup

let Bids;
let controller;

beforeEach(() => {
  jest.clearAllMocks();
  // clearAllMocks keeps queued mock*Once values; reset so they can't leak between tests
  axios.get.mockReset();
  axios.patch.mockReset();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  process.env.BASE_URL = BASE_URL;
  process.env.PAYPAL_CLIENT_ID = 'client-id';
  process.env.PAYPAL_CLIENT_SECRET = 'client-secret';

  Users.findOne.mockResolvedValue(USER);
  Listings.findOne.mockResolvedValue(LISTING);
  getIO.mockReturnValue(null);
  mockAddBidToHistory.mockResolvedValue({ status: 200 });
  mockPost();

  Bids = makeBidsModel();
  controller = bidsControllerFactory(Bids);
  controller.init();
});

afterEach(() => {
  jest.restoreAllMocks();
});

// ---------------------------------------------------------------------------- tests

describe('getPayPalAccessToken', () => {
  test.failing('returns the access token without the internal status wrapper', async () => {
    const res = makeRes();
    await controller.getPayPalAccessToken({}, res);
    expect(res.json).toHaveBeenCalledWith({ paypalAccessToken: TOKEN });
  });

  it('requests the token using basic auth with the client credentials', async () => {
    const res = makeRes();

    await controller.getPayPalAccessToken({}, res);

    expect(res.status).toHaveBeenCalledWith(200);
    const [url, body, { headers }] = postCall('/v1/oauth2/token');
    expect(url).toBe(`${BASE_URL}/v1/oauth2/token`);
    expect(body).toBe('grant_type=client_credentials');
    expect(headers.Authorization).toBe(
      `Basic ${Buffer.from('client-id:client-secret').toString('base64')}`,
    );
  });

  it('responds 500 without calling PayPal when BASE_URL is missing', async () => {
    delete process.env.BASE_URL;
    const res = makeRes();

    await controller.getPayPalAccessToken({}, res);

    expect(axios.post).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: 'Missing required environment variable BASE_URL ',
    });
  });

  it("responds 500 with PayPal's error when the token request fails", async () => {
    mockPost({ '/v1/oauth2/token': paypalError('invalid_client') });
    const res = makeRes();

    await controller.getPayPalAccessToken({}, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: 'PayPalAccessToken error :invalid_client',
    });
  });
});

describe('getBids', () => {
  it("returns the user's active bids", async () => {
    const bids = [{ listingId: LISTING._id, bidPrice: 100 }];
    const select = jest.fn().mockResolvedValue(bids);
    Bids.find.mockReturnValue({ select });
    const res = makeRes();

    await controller.getBids({ body: { email: USER.email } }, res);

    expect(Users.findOne).toHaveBeenCalledWith({ email: USER.email });
    expect(Bids.find).toHaveBeenCalledWith({ userId: USER._id, isActive: { $ne: false } });
    expect(select).toHaveBeenCalledWith('userId listingId startDate bidPrice -_id');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: bids });
  });

  it('responds 500 when the query fails', async () => {
    Bids.find.mockReturnValue({ select: jest.fn().mockRejectedValue(new Error('db down')) });
    const res = makeRes();

    await controller.getBids({ body: { email: USER.email } }, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'db down' });
  });

  // BUG: returns a plain object instead of responding, so the request hangs.
  test.failing('responds 400 for an unknown email', async () => {
    Users.findOne.mockResolvedValue(null);
    const res = makeRes();

    await controller.getBids({ body: { email: 'nobody@example.com' } }, res);

    expect(res.status).toHaveBeenCalledWith(400);
  });
});

describe('postBids', () => {
  const invalidBids = [
    [
      'the email is unknown',
      { email: 'nobody@example.com' },
      'Invalid email',
      () => Users.findOne.mockResolvedValue(null),
    ],
    ['listingId is missing', { listingId: '' }, 'listingId cannot be empty', null],
    [
      'the listing does not exist',
      {},
      'Invalid listingId',
      () => Listings.findOne.mockResolvedValue(null),
    ],
    ['terms are not agreed', { termsAgreed: false }, 'termsAgreed cannot be empty', null],
    [
      'endDate equals startDate',
      { endDate: '12/10/2026' },
      'endDate should be greater than the startDate',
      null,
    ],
    [
      'endDate is before startDate',
      { endDate: '12/01/2026' },
      'endDate should be greater than the startDate',
      null,
    ],
    [
      'bidPrice is 0',
      { biddingHistory: { bidPrice: 0 } },
      'Bid price should be greater than 0',
      null,
    ],
  ];

  it.each(invalidBids)('rejects the bid when %s', async (_, overrides, error, arrange) => {
    arrange?.();
    const res = makeRes();

    await controller.postBids({ body: bidBody(overrides) }, res);

    expect(res.json).toHaveBeenCalledWith({ success: false, error });
  });

  test.failing.each(invalidBids)('responds 400: %s', async (_, overrides, error, arrange) => {
    arrange?.();
    const res = makeRes();
    await controller.postBids({ body: bidBody(overrides) }, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  // BUG: compares the result object to 200 (`savedBids !== 200`), so a saved bid still gets a 500.
  test.failing('responds 200 with the saved bid', async () => {
    const res = makeRes();

    await controller.postBids({ body: bidBody() }, res);

    expect(res.status).toHaveBeenCalledWith(200);
  });
});

describe('createOrderWithoutCard', () => {
  it('creates an AUTHORIZE order for bidPrice × rental nights', async () => {
    mockPost({ '/v2/checkout/orders': ORDER });
    const res = makeRes();

    await controller.createOrderWithoutCard({ body: bidBody() }, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: ORDER });
    const [url, payload, { headers }] = postCall('/v2/checkout/orders');
    expect(url).toBe(`${BASE_URL}/v2/checkout/orders`);
    expect(payload).toEqual({
      intent: 'AUTHORIZE',
      purchase_units: [{ reference_id: 100, amount: { currency_code: 'USD', value: 300 } }],
      payer: { email_address: USER.email },
    });
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(headers['PayPal-Request-Id']).toMatch(/^request-\d+-\d+$/);
  });

  it.each([
    ['startDate is missing', { startDate: '' }, 'startDate cannot be empty'],
    ['endDate is missing', { endDate: '' }, 'endDate cannot be empty'],
    [
      'endDate is not after startDate',
      { endDate: '12/10/2026' },
      'endDate should be greater than the startDate',
    ],
    ['bidPrice is missing', { biddingHistory: {} }, 'Bid price should be greater than 0'],
  ])('responds 500 without creating an order when %s', async (_, overrides, error) => {
    const res = makeRes();

    await controller.createOrderWithoutCard({ body: bidBody(overrides) }, res);

    expect(postCall('/v2/checkout/orders')).toBeUndefined();
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ success: false, error });
  });

  it('responds 500 when the access token cannot be obtained', async () => {
    mockPost({ '/v1/oauth2/token': paypalError('invalid_client') });
    const res = makeRes();

    await controller.createOrderWithoutCard({ body: bidBody() }, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json.mock.calls[0][0].error).toContain('invalid_client');
  });

  it("responds 500 with PayPal's error when order creation fails", async () => {
    mockPost({ '/v2/checkout/orders': paypalError('INVALID_REQUEST') });
    const res = makeRes();

    await controller.createOrderWithoutCard({ body: bidBody() }, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'INVALID_REQUEST' });
  });

  // BUG: MM/DD/YYYY strings are compared as text, so a stay crossing New Year is rejected.
  test.failing('accepts a stay that crosses into the next year', async () => {
    mockPost({ '/v2/checkout/orders': ORDER });
    const res = makeRes();

    await controller.createOrderWithoutCard(
      { body: bidBody({ startDate: '12/30/2026', endDate: '01/02/2027' }) },
      res,
    );

    expect(res.status).toHaveBeenCalledWith(200);
  });
});

describe('createOrder (with card)', () => {
  test.failing('returns the order without the internal status wrapper', async () => {
    mockPost({ '/v2/checkout/orders': ORDER });
    const res = makeRes();
    await controller.createOrder({ body: cardBody() }, res);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: ORDER });
  });

  it('creates an order with the card, item breakdown and yyyy-mm expiry', async () => {
    mockPost({ '/v2/checkout/orders': ORDER });
    const res = makeRes();

    await controller.createOrder({ body: cardBody() }, res);

    expect(res.status).toHaveBeenCalledWith(200);
    const [, payload] = postCall('/v2/checkout/orders');
    expect(payload.intent).toBe('AUTHORIZE');
    expect(payload.payment_source.card).toEqual({
      number: VALID_CARD.cardNumber,
      expiry: `${expiryYear}-12`,
      security_code: '123',
    });
    const [unit] = payload.purchase_units;
    expect(unit.amount.value).toBe(300);
    expect(unit.amount.breakdown.item_total.value).toBe(300);
    expect(unit.items[0]).toMatchObject({ name: 'Rent', quantity: 3, unit_amount: { value: 100 } });
    expect(payload.payer).toEqual({ email_address: USER.email });
  });

  it.each([
    ['the email is missing', { email: '' }, 'Email cannot be empty'],
    [
      'the card number is invalid',
      { card: { ...VALID_CARD, cardNumber: '1234' } },
      'Invalid CardNumber',
    ],
    ['the cvv is invalid', { card: { ...VALID_CARD, cvv: '1' } }, 'Invalid cvv'],
    [
      'the expiry is missing',
      { card: { ...VALID_CARD, expiry: undefined } },
      'Expiry Date is required and must be a string',
    ],
    [
      'the expiry is not MM/DD/YYYY',
      { card: { ...VALID_CARD, expiry: `${expiryYear}-12-31` } },
      'Invalid expiry format. Use MM/DD/YYYY (e.g., 01/31/2025)',
    ],
    [
      'the card has expired',
      { card: { ...VALID_CARD, expiry: '01/31/2020' } },
      'Expiry date is invalid. Use MM/YY format and ensure it’s not expired.',
    ],
    [
      'endDate is not after startDate',
      { endDate: '12/10/2026' },
      'endDate should be greater than the startDate',
    ],
    ['bidPrice is missing', { biddingHistory: {} }, 'Bid price should be greater than 0'],
  ])('responds 500 without creating an order when %s', async (_, overrides, error) => {
    const res = makeRes();

    await controller.createOrder({ body: cardBody(overrides) }, res);

    expect(postCall('/v2/checkout/orders')).toBeUndefined();
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ success: false, error });
  });

  it('responds 500 for an unknown email', async () => {
    Users.findOne.mockResolvedValue(null);
    const res = makeRes();

    await controller.createOrder({ body: cardBody() }, res);

    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Invalid email' });
  });

  it('responds 500 when PayPal rejects the order', async () => {
    mockPost({ '/v2/checkout/orders': paypalError('UNPROCESSABLE_ENTITY') });
    const res = makeRes();

    await controller.createOrder({ body: cardBody() }, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json.mock.calls[0][0].error).toBe(
      'Unknown error in createOrderl UNPROCESSABLE_ENTITY',
    );
  });
});

describe('getPaymentCardToken', () => {
  const req = (overrides = {}) => ({ query: {}, body: { card: { ...VALID_CARD } }, ...overrides });

  it('creates a setup token from the card, then exchanges it for a payment token', async () => {
    mockPost({
      '/v3/vault/setup-tokens': { id: 'SETUP-1' },
      '/v3/vault/payment-tokens': { id: 'PAYTOKEN-1' },
    });
    const res = makeRes();

    await controller.getPaymentCardToken(req(), res);

    expect(res.json).toHaveBeenCalledWith({ success: true, data: { id: 'PAYTOKEN-1' } });
    expect(postCall('/v3/vault/setup-tokens')[1]).toEqual({
      payment_source: {
        card: {
          number: VALID_CARD.cardNumber,
          expiry: `${expiryYear}-12`,
          security_code: '123',
          name: null,
        },
      },
    });
    expect(postCall('/v3/vault/payment-tokens')[1]).toEqual({
      payment_source: { token: { id: 'SETUP-1', type: 'SETUP_TOKEN' } },
    });
  });

  it('includes the cardholder name when includeCardholderName=Y', async () => {
    mockPost({
      '/v3/vault/setup-tokens': { id: 'SETUP-1' },
      '/v3/vault/payment-tokens': { id: 'PAYTOKEN-1' },
    });
    const res = makeRes();

    await controller.getPaymentCardToken(
      req({
        query: { includeCardholderName: 'Y' },
        body: { card: { ...VALID_CARD }, name: 'Jane Doe' },
      }),
      res,
    );

    expect(postCall('/v3/vault/setup-tokens')[1].payment_source.card.name).toBe('Jane Doe');
  });

  it.each([
    [
      'the card number is invalid',
      { card: { ...VALID_CARD, cardNumber: '1234' } },
      {},
      'Invalid CardNumber',
    ],
    ['the cvv is missing', { card: { ...VALID_CARD, cvv: '' } }, {}, 'cvv cannot be empty'],
    [
      'the card has expired',
      { card: { ...VALID_CARD, expiry: '01/31/2020' } },
      {},
      'Invalid expiration date',
    ],
    [
      'the cardholder name is invalid',
      { card: { ...VALID_CARD }, name: '' },
      { includeCardholderName: 'Y' },
      'Invalid cardholder name',
    ],
  ])('responds 500 without vaulting when %s', async (_, body, query, error) => {
    const res = makeRes();

    await controller.getPaymentCardToken(req({ body, query }), res);

    expect(postCall('/v3/vault')).toBeUndefined();
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ success: false, error });
  });

  it('responds 500 when the payment token request fails', async () => {
    mockPost({
      '/v3/vault/setup-tokens': { id: 'SETUP-1' },
      '/v3/vault/payment-tokens': paypalError('INVALID_RESOURCE_ID'),
    });
    const res = makeRes();

    await controller.getPaymentCardToken(req(), res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'INVALID_RESOURCE_ID' });
  });
});

describe('orderAuthorize (with card)', () => {
  it('authorizes the order with the card details', async () => {
    mockPost({ '/authorize': { id: 'ORDER-1', status: 'COMPLETED' } });
    const res = makeRes();

    await controller.orderAuthorize({ query: { id: 'ORDER-1' }, body: cardBody() }, res);

    expect(res.status).toHaveBeenCalledWith(200);
    const [url, payload] = postCall('/authorize');
    expect(url).toBe(`${BASE_URL}/v2/checkout/orders/ORDER-1/authorize`);
    expect(payload.payment_source.card).toEqual({
      number: VALID_CARD.cardNumber,
      expiry: `${expiryYear}-12`,
      security_code: '123',
    });
  });

  it('responds 500 without calling PayPal when the cardholder name is invalid', async () => {
    const res = makeRes();

    await controller.orderAuthorize(
      { query: { id: 'ORDER-1' }, body: cardBody({ name: '' }) },
      res,
    );

    expect(postCall('/authorize')).toBeUndefined();
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Invalid cardholder name' });
  });
});

describe('orderAuthorizeWithoutCard', () => {
  it('authorizes the order and records the authorization on the payment', async () => {
    const authorization = { id: 'ORDER-1', status: 'COMPLETED' };
    mockPost({ '/authorize': authorization });
    mockPayments.postPaymentAuthorizationsWithoutCard.mockResolvedValue({
      status: 200,
      data: { saved: true },
    });
    const res = makeRes();

    await controller.orderAuthorizeWithoutCard({ body: { id: 'ORDER-1' } }, res);

    expect(postCall('/authorize')[0]).toBe(`${BASE_URL}/v2/checkout/orders/ORDER-1/authorize`);
    expect(mockPayments.postPaymentAuthorizationsWithoutCard).toHaveBeenCalledWith(authorization);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { saved: true } });
  });

  it('responds 500 and records nothing when PayPal refuses', async () => {
    mockPost({ '/authorize': paypalError('ORDER_NOT_APPROVED') });
    const res = makeRes();

    await controller.orderAuthorizeWithoutCard({ body: { id: 'ORDER-1' } }, res);

    expect(mockPayments.postPaymentAuthorizationsWithoutCard).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'ORDER_NOT_APPROVED' });
  });

  it('responds 500 when recording the authorization fails', async () => {
    mockPost({ '/authorize': { id: 'ORDER-1' } });
    mockPayments.postPaymentAuthorizationsWithoutCard.mockResolvedValue({
      status: 500,
      error: 'save failed',
    });
    const res = makeRes();

    await controller.orderAuthorizeWithoutCard({ body: { id: 'ORDER-1' } }, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'save failed' });
  });
});

describe('orderCapture', () => {
  it('captures the authorization and marks the payment as captured', async () => {
    mockPost({ '/capture': { id: 'CAPTURE-1', status: 'COMPLETED' } });
    const req = { body: { authorId: 'AUTH-1' } };
    const res = makeRes();

    await controller.orderCapture(req, res);

    expect(postCall('/capture')[0]).toBe(`${BASE_URL}/v2/payments/authorizations/AUTH-1/capture`);
    expect(mockPayments.postPaymentStatusWithoutCard).toHaveBeenCalledWith(
      'PAYMENT.CAPTURE.COMPLETED',
      req,
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { id: 'CAPTURE-1', status: 'COMPLETED' },
    });
  });

  it('responds 500 and leaves the payment status alone when capture fails', async () => {
    mockPost({ '/capture': paypalError('AUTHORIZATION_EXPIRED') });
    const res = makeRes();

    await controller.orderCapture({ body: { authorId: 'AUTH-1' } }, res);

    expect(mockPayments.postPaymentStatusWithoutCard).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'AUTHORIZATION_EXPIRED' });
  });
});

describe('voidPayment', () => {
  it('voids the authorization and responds 204', async () => {
    mockPost({ '/void': {} });
    const res = makeRes();

    await controller.voidPayment({ body: { authorId: 'AUTH-1' } }, res);

    expect(postCall('/void')[0]).toBe(`${BASE_URL}/v2/payments/authorizations/AUTH-1/void`);
    expect(res.status).toHaveBeenCalledWith(204);
  });

  test.failing('ends a successful 204 response without sending JSON', async () => {
    mockPost({ '/void': {} });
    const res = makeRes();
    res.end = jest.fn();
    await controller.voidPayment({ body: { authorId: 'AUTH-1' } }, res);
    expect(res.json).not.toHaveBeenCalled();
    expect(res.end).toHaveBeenCalled();
  });

  it('responds 500 when PayPal cannot void it', async () => {
    mockPost({ '/void': paypalError('AUTHORIZATION_ALREADY_CAPTURED') });
    const res = makeRes();

    await controller.voidPayment({ body: { authorId: 'AUTH-1' } }, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: 'AUTHORIZATION_ALREADY_CAPTURED',
    });
  });
});

describe('postBidsAndPay (with card)', () => {
  beforeEach(() => {
    mockPost({ '/v2/checkout/orders': ORDER });
    mockPayments.postPayments.mockResolvedValue({ success: true, data: { paymentId: 'PAY-1' } });
  });

  it('creates the order, saves the bid and records the payment', async () => {
    const req = { body: cardBody() };
    const res = makeRes();

    await controller.postBidsAndPay(req, res);

    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { paymentId: 'PAY-1' } });
    expect(Bids).toHaveBeenCalledWith(
      expect.objectContaining({
        listingId: LISTING._id,
        userId: USER._id,
        paypalOrderId: 'ORDER-1',
        paypalCheckoutNowLink: 'https://www.sandbox.paypal.com/checkoutnow?token=ORDER-1',
      }),
    );
    const savedBid = await Bids.mock.instances[0].save.mock.results[0].value;
    expect(mockPayments.postPayments).toHaveBeenCalledWith(req, ORDER, savedBid);
  });

  it.each(['555-123-4567', '5551234567', '555.123.4567', '+1 555 123 4567'])(
    'accepts the US phone number %s',
    async (phone) => {
      const res = makeRes();

      await controller.postBidsAndPay({ body: cardBody({ phone }) }, res);

      expect(res.status).toHaveBeenCalledWith(201);
    },
  );

  const invalidPayments = [
    ['the card is invalid', { card: { ...VALID_CARD, cardNumber: '1234' } }, 'Invalid CardNumber'],
    ['the phone number is not a US number', { phone: '12345' }, 'Invalid PhoneNumber'],
    ['the cardholder name is missing', { name: '' }, 'Invalid cardholder name'],
  ];

  it.each(invalidPayments)(
    'rejects payment without creating an order when %s',
    async (_, overrides, error) => {
      const res = makeRes();

      await controller.postBidsAndPay({ body: cardBody(overrides) }, res);

      expect(postCall('/v2/checkout/orders')).toBeUndefined();
      expect(res.json).toHaveBeenCalledWith({ success: false, error });
    },
  );

  test.failing.each(invalidPayments)('responds 400: %s', async (_, overrides) => {
    const res = makeRes();
    await controller.postBidsAndPay({ body: cardBody(overrides) }, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  const missingRecords = [
    ['email', () => Users.findOne.mockResolvedValue(null), 'Invalid email'],
    ['listing', () => Listings.findOne.mockResolvedValue(null), 'Invalid listingId'],
  ];

  it.each(missingRecords)('rejects an unknown %s', async (_, arrange, error) => {
    arrange();
    const res = makeRes();

    await controller.postBidsAndPay({ body: cardBody() }, res);

    expect(res.json).toHaveBeenCalledWith({ success: false, error });
    expect(Bids).not.toHaveBeenCalled();
  });

  test.failing.each(missingRecords)('responds 400: %s', async (_, arrange) => {
    arrange();
    const res = makeRes();
    await controller.postBidsAndPay({ body: cardBody() }, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('responds 500 when the access token cannot be obtained', async () => {
    mockPost({ '/v1/oauth2/token': paypalError('invalid_client') });
    const res = makeRes();

    await controller.postBidsAndPay({ body: cardBody() }, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(Users.findOne).not.toHaveBeenCalled();
  });

  it('responds 500 when recording the payment fails', async () => {
    mockPayments.postPayments.mockResolvedValue({ success: false, error: 'payment not saved' });
    const res = makeRes();

    await controller.postBidsAndPay({ body: cardBody() }, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'payment not saved' });
  });
});

describe('postBidsAndPayWithoutCard', () => {
  beforeEach(() => {
    mockPost({ '/v2/checkout/orders': ORDER });
    mockPayments.postPaymentsWithoutCard.mockResolvedValue({
      status: 200,
      data: { paymentId: 'PAY-1' },
    });
  });

  it('creates the order, saves the bid, adds it to the bid history and records the payment', async () => {
    const req = { body: bidBody() };
    const res = makeRes();

    await controller.postBidsAndPayWithoutCard(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { paymentId: 'PAY-1' } });
    expect(Bids).toHaveBeenCalledWith(
      expect.objectContaining({
        email: USER.email,
        phone: '555-123-4567',
        termsAgreed: true,
        startDate: '12/10/2026',
        endDate: '12/13/2026',
        biddingHistory: { bidPrice: 100 },
        userId: USER._id,
        paypalOrderId: 'ORDER-1',
        paypalCheckoutNowLink: 'https://www.sandbox.paypal.com/checkoutnow?token=ORDER-1',
      }),
    );
    expect(mockAddBidToHistory).toHaveBeenCalledWith(BidDeadlines, LISTING._id, 100);
    const savedBid = await Bids.mock.instances[0].save.mock.results[0].value;
    expect(mockPayments.postPaymentsWithoutCard).toHaveBeenCalledWith(req, ORDER, savedBid);
  });

  it('broadcasts the new bid price to connected clients', async () => {
    const io = { emit: jest.fn() };
    getIO.mockReturnValue(io);

    await controller.postBidsAndPayWithoutCard({ body: bidBody() }, makeRes());

    expect(io.emit).toHaveBeenCalledWith('bid-updated', 'current bid price is 100');
  });

  it.each([
    ['email', () => Users.findOne.mockResolvedValue(null), 'Invalid email'],
    ['listing', () => Listings.findOne.mockResolvedValue(null), 'Invalid listingId'],
  ])('responds 400 for an unknown %s', async (_, arrange, error) => {
    arrange();
    const res = makeRes();

    await controller.postBidsAndPayWithoutCard({ body: bidBody() }, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ success: false, error });
    expect(postCall('/v2/checkout/orders')).toBeUndefined();
  });

  it('responds 500 and saves nothing when the order cannot be created', async () => {
    mockPost({ '/v2/checkout/orders': paypalError('INVALID_REQUEST') });
    const res = makeRes();

    await controller.postBidsAndPayWithoutCard({ body: bidBody() }, res);

    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'INVALID_REQUEST' });
    expect(Bids).not.toHaveBeenCalled();
  });

  it('responds 500 when the bid history cannot be updated', async () => {
    mockAddBidToHistory.mockResolvedValue({ status: 500, error: 'history failed' });
    const res = makeRes();

    await controller.postBidsAndPayWithoutCard({ body: bidBody() }, res);

    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'history failed' });
    expect(mockPayments.postPaymentsWithoutCard).not.toHaveBeenCalled();
  });

  it('responds 500 when recording the payment fails', async () => {
    mockPayments.postPaymentsWithoutCard.mockResolvedValue({
      status: 500,
      error: 'payment not saved',
    });
    const res = makeRes();

    await controller.postBidsAndPayWithoutCard({ body: bidBody() }, res);

    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'payment not saved' });
  });
});

describe('updateOrder', () => {
  const existingBid = {
    paypalOrderId: 'ORDER-1',
    startDate: '12/10/2026',
    endDate: '12/13/2026',
    biddingHistory: [{ bidPrice: 100 }, { bidPrice: 120 }],
  };
  const updateBody = (overrides = {}) => ({
    email: USER.email,
    listingId: LISTING._id,
    paypalOrderId: 'ORDER-1',
    bidPrice: 150,
    ...overrides,
  });

  beforeEach(() => {
    Bids.findOne.mockResolvedValue(existingBid);
    Payments.findOne.mockResolvedValue({ paypalOrderId: 'ORDER-1' });
    axios.get
      .mockResolvedValueOnce({ data: { purchase_units: [{ reference_id: '100' }] } })
      .mockResolvedValueOnce({ data: { id: 'ORDER-1', amount: 450 } });
    axios.patch.mockResolvedValue({ status: 204 });
    mockPayments.postPaymentUpdateOrderWithoutCard.mockResolvedValue({
      status: 200,
      data: { updated: true },
    });
  });

  it('patches the order amount to rental nights × new bid, keyed on the first bid price', async () => {
    const res = makeRes();

    await controller.updateOrder({ body: updateBody() }, res);

    expect(Bids.findOne).toHaveBeenCalledWith({ paypalOrderId: 'ORDER-1' });
    const [url, ops, { headers }] = axios.patch.mock.calls[0];
    expect(url).toBe(`${BASE_URL}/v2/checkout/orders/ORDER-1`);
    expect(ops).toEqual([
      {
        op: 'replace',
        path: "/purchase_units/@reference_id=='100'/amount",
        value: { currency_code: 'USD', value: 450 },
      },
    ]);
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('records the new bid and the updated order, then responds with the payment update', async () => {
    const res = makeRes();

    await controller.updateOrder({ body: updateBody() }, res);

    expect(mockAddBidToHistory).toHaveBeenCalledWith(Bids, LISTING._id, 150, 'ORDER-1');
    expect(mockPayments.postPaymentUpdateOrderWithoutCard).toHaveBeenCalledWith({
      id: 'ORDER-1',
      amount: 450,
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { updated: true } });
  });

  it('finds the bid by listing and dates when no PayPal order id is given', async () => {
    await controller.updateOrder(
      {
        body: updateBody({
          paypalOrderId: undefined,
          startDate: '12/10/2026',
          endDate: '12/13/2026',
        }),
      },
      makeRes(),
    );

    expect(Bids.findOne).toHaveBeenCalledWith({
      listingId: LISTING._id,
      startDate: '12/10/2026',
      endDate: '12/13/2026',
    });
  });

  it.each([
    ['the email is unknown', () => Users.findOne.mockResolvedValue(null), 'Invalid email'],
    ['no bid matches', () => Bids.findOne.mockResolvedValue(null), 'Invalid matching details'],
  ])('responds 500 without patching when %s', async (_, arrange, error) => {
    arrange();
    const res = makeRes();

    await controller.updateOrder({ body: updateBody() }, res);

    expect(axios.patch).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ success: false, error });
  });

  it('responds 500 when PayPal rejects the patch', async () => {
    axios.patch.mockRejectedValue(paypalError('UNPROCESSABLE_ENTITY'));
    const res = makeRes();

    await controller.updateOrder({ body: updateBody() }, res);

    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'UNPROCESSABLE_ENTITY' });
    expect(mockAddBidToHistory).not.toHaveBeenCalled();
  });

  it('responds 500 when the bid history cannot be updated', async () => {
    mockAddBidToHistory.mockResolvedValue({ status: 500, error: 'history failed' });
    const res = makeRes();

    await controller.updateOrder({ body: updateBody() }, res);

    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'history failed' });
    expect(mockPayments.postPaymentUpdateOrderWithoutCard).not.toHaveBeenCalled();
  });

  it('updateOrderLocal also accepts the fields directly (no req.body)', async () => {
    const result = await controller.updateOrderLocal(updateBody());

    expect(result).toEqual({ status: 200, data: { id: 'ORDER-1', amount: 450 } });
  });
});

describe('orderCheckoutNow', () => {
  const HREF = 'https://www.sandbox.paypal.com/checkoutnow?token=ORDER-1';

  beforeEach(() => {
    Bids.findOne.mockResolvedValue({ userId: USER._id, paypalOrderId: 'ORDER-1' });
    emailSender.mockResolvedValue(undefined);
    mockPayments.postPaymentCheckoutNowWithoutCard.mockResolvedValue({ status: 200 });
  });

  it('emails the bidder the PayPal approval link and records the checkout', async () => {
    const req = { body: { paypalOrderId: 'ORDER-1', hrefLink: HREF } };
    const res = makeRes();

    await controller.orderCheckoutNow(req, res);

    expect(Bids.findOne).toHaveBeenCalledWith({ paypalOrderId: 'ORDER-1' });
    expect(Users.findOne).toHaveBeenCalledWith({ _id: USER._id });
    const [to, subject, body, attachments, cc, replyTo] = emailSender.mock.calls[0];
    expect(to).toBe(USER.email);
    expect(subject).toBe('Approve Your Payment via PayPal');
    expect(body).toContain(`Hi ${USER.name}`);
    expect(body).toContain(`<a href="${HREF}">`);
    expect([attachments, cc, replyTo]).toEqual([null, null, 'onecommunityglobal@gmail.com']);
    expect(mockPayments.postPaymentCheckoutNowWithoutCard).toHaveBeenCalledWith(req);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: 'Email sent successfully.' });
  });

  it.each([
    ['the order id is unknown', () => Bids.findOne.mockResolvedValue(null), 'Invalid orderId'],
    ['the bidder no longer exists', () => Users.findOne.mockResolvedValue(null), 'Invalid email'],
    [
      'the email fails to send',
      () => emailSender.mockRejectedValue(new Error('SMTP down')),
      'SMTP down',
    ],
  ])('responds 500 without recording the checkout when %s', async (_, arrange, error) => {
    arrange();
    const res = makeRes();

    await controller.orderCheckoutNow({ body: { paypalOrderId: 'ORDER-1', hrefLink: HREF } }, res);

    expect(mockPayments.postPaymentCheckoutNowWithoutCard).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ success: false, error });
  });

  it('responds 500 when recording the checkout fails', async () => {
    mockPayments.postPaymentCheckoutNowWithoutCard.mockResolvedValue({
      status: 500,
      error: 'not saved',
    });
    const res = makeRes();

    await controller.orderCheckoutNow({ body: { paypalOrderId: 'ORDER-1', hrefLink: HREF } }, res);

    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'not saved' });
  });

  it('orderCheckoutNowLocal also accepts the fields directly (no req.body)', async () => {
    const result = await controller.orderCheckoutNowLocal({
      paypalOrderId: 'ORDER-1',
      hrefLink: HREF,
    });

    expect(result).toEqual({ status: 200, data: 'Email sent successfully.' });
    expect(emailSender.mock.calls[0][2]).toContain(HREF);
  });
});

describe('getOrderDetails', () => {
  it('returns the PayPal order', async () => {
    axios.get.mockResolvedValue({ data: { id: 'ORDER-1', status: 'APPROVED' } });
    const res = makeRes();

    await controller.getOrderDetails({ params: { orderId: 'ORDER-1' } }, res);

    expect(axios.get).toHaveBeenCalledWith(`${BASE_URL}/v2/checkout/orders/ORDER-1`, {
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { id: 'ORDER-1', status: 'APPROVED' },
    });
  });

  it('responds 500 when PayPal cannot find the order', async () => {
    axios.get.mockRejectedValue(paypalError('RESOURCE_NOT_FOUND'));
    const res = makeRes();

    await controller.getOrderDetails({ params: { orderId: 'NOPE' } }, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'RESOURCE_NOT_FOUND' });
  });

  // BUG: the token-failure branch only responds when headers were *already* sent, so it falls
  // through and calls PayPal with "Bearer undefined".
  test.failing('responds 500 without calling PayPal when the access token fails', async () => {
    mockPost({ '/v1/oauth2/token': paypalError('invalid_client') });
    const res = makeRes();

    await controller.getOrderDetails({ params: { orderId: 'ORDER-1' } }, res);

    expect(axios.get).not.toHaveBeenCalled();
  });
});

describe('init / readiness', () => {
  it.each(['updateOrderLocal', 'orderCheckoutNowLocal'])(
    '%s throws until init() has been called',
    async (method) => {
      let fresh;
      jest.isolateModules(() => {
        // eslint-disable-next-line global-require
        fresh = require('../bidsController')(makeBidsModel());
      });

      await expect(fresh[method]({ body: {} })).rejects.toThrow('Bids Controllere Init not ready!');
    },
  );
});

describe('access token failures', () => {
  const tokenFailure = () => mockPost({ '/v1/oauth2/token': paypalError('invalid_client') });

  it.each([
    ['getPaymentCardToken', () => ({ query: {}, body: { card: { ...VALID_CARD } } })],
    ['createOrder', () => ({ body: cardBody() })],
    ['orderAuthorize', () => ({ query: { id: 'ORDER-1' }, body: cardBody() })],
    ['orderAuthorizeWithoutCard', () => ({ body: { id: 'ORDER-1' } })],
    ['orderCapture', () => ({ body: { authorId: 'AUTH-1' } })],
    ['voidPayment', () => ({ body: { authorId: 'AUTH-1' } })],
    [
      'updateOrder',
      () => ({ body: { email: USER.email, paypalOrderId: 'ORDER-1', bidPrice: 150 } }),
    ],
  ])('%s responds 500 and makes no other PayPal call', async (method, makeReq) => {
    tokenFailure();
    const res = makeRes();

    await controller[method](makeReq(), res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json.mock.calls[0][0].error).toContain('invalid_client');
    expect(axios.post).toHaveBeenCalledTimes(1); // only the token request
    expect(axios.get).not.toHaveBeenCalled();
    expect(axios.patch).not.toHaveBeenCalled();
  });
});

describe('card validation details', () => {
  it.each([
    [
      'the expiry is missing',
      { expiry: undefined },
      'Expiry Date is required and must be a string',
    ],
    [
      'the expiry is not MM/DD/YYYY',
      { expiry: `12/${expiryYear}` },
      'Invalid expiry format. Use MM/DD/YYYY (e.g., 01/31/2025)',
    ],
    ['the cvv is invalid', { cvv: '12' }, 'Invalid cvv'],
  ])('getPaymentCardToken rejects the card when %s', async (_, card, error) => {
    const res = makeRes();

    await controller.getPaymentCardToken(
      { query: {}, body: { card: { ...VALID_CARD, ...card } } },
      res,
    );

    expect(res.json).toHaveBeenCalledWith({ success: false, error });
  });

  it.each([
    [
      'the expiry is missing',
      { expiry: undefined },
      'Expiry Date is required and must be a string',
    ],
    [
      'the expiry is not MM/DD/YYYY',
      { expiry: `12/${expiryYear}` },
      'Invalid expiry format. Use MM/DD/YYYY (e.g., 01/31/2025)',
    ],
    ['the card has expired', { expiry: '01/31/2020' }, 'Invalid expiration date'],
    ['the cvv is invalid', { cvv: '12' }, 'Invalid cvv'],
  ])('postBidsAndPay rejects the card when %s', async (_, card, error) => {
    const res = makeRes();

    await controller.postBidsAndPay({ body: cardBody({ card: { ...VALID_CARD, ...card } }) }, res);

    expect(res.json).toHaveBeenCalledWith({ success: false, error });
  });

  it('getPaymentCardToken responds 500 when the setup token request fails', async () => {
    mockPost({ '/v3/vault/setup-tokens': paypalError('INVALID_REQUEST') });
    const res = makeRes();

    await controller.getPaymentCardToken({ query: {}, body: { card: { ...VALID_CARD } } }, res);

    expect(postCall('/v3/vault/payment-tokens')).toBeUndefined();
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'INVALID_REQUEST' });
  });
});

describe('downstream failures', () => {
  it('orderAuthorize responds 500 when PayPal declines the card', async () => {
    mockPost({ '/authorize': paypalError('INSTRUMENT_DECLINED') });
    const res = makeRes();

    await controller.orderAuthorize({ query: { id: 'ORDER-1' }, body: cardBody() }, res);

    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'INSTRUMENT_DECLINED' });
  });

  it('postBidsAndPay responds 500 and saves no bid when the order cannot be created', async () => {
    mockPost({ '/v2/checkout/orders': paypalError('UNPROCESSABLE_ENTITY') });
    const res = makeRes();

    await controller.postBidsAndPay({ body: cardBody() }, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(Bids).not.toHaveBeenCalled();
  });

  it('postBidsAndPay responds 500 and records no payment when the bid cannot be saved', async () => {
    mockPost({ '/v2/checkout/orders': ORDER });
    Bids.mockImplementationOnce(function FailingBid(data) {
      Object.assign(this, data);
      this.save = jest.fn().mockRejectedValue(new Error('duplicate bid'));
    });
    const res = makeRes();

    await controller.postBidsAndPay({ body: cardBody() }, res);

    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'duplicate bid' });
    expect(mockPayments.postPayments).not.toHaveBeenCalled();
  });

  it('updateOrder responds 500 when recording the updated order fails', async () => {
    Bids.findOne.mockResolvedValue({
      paypalOrderId: 'ORDER-1',
      startDate: '12/10/2026',
      endDate: '12/13/2026',
      biddingHistory: [{ bidPrice: 100 }],
    });
    Payments.findOne.mockResolvedValue({ paypalOrderId: 'ORDER-1' });
    axios.get.mockResolvedValue({ data: { purchase_units: [{ reference_id: '100' }] } });
    axios.patch.mockResolvedValue({ status: 204 });
    mockPayments.postPaymentUpdateOrderWithoutCard.mockResolvedValue({
      status: 500,
      error: 'not saved',
    });
    const res = makeRes();

    await controller.updateOrder(
      {
        body: {
          email: USER.email,
          listingId: LISTING._id,
          paypalOrderId: 'ORDER-1',
          bidPrice: 150,
        },
      },
      res,
    );

    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'not saved' });
  });
});
