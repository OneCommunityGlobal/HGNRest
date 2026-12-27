jest.mock('@paypal/checkout-server-sdk', () => {
  const sdk = jest.requireActual('@paypal/checkout-server-sdk');
  return {
    ...sdk,
    core: {
      ...sdk.core,
      SandboxEnvironment: jest.fn(),
      LiveEnvironment: jest.fn(),
      PayPalHttpClient: jest.fn(() => ({ execute: jest.fn() })),
    },
  };
});
jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));
jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../config', () => ({ JWT_SECRET: 'bookings-integration-fixture-secret' }));

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const paypal = require('@paypal/checkout-server-sdk');
const nodemailer = require('nodemailer');
const config = require('../../config');
const Booking = require('../../models/lbdashboard/bookings');
const Listing = require('../../models/lbdashboard/listings');
const Hold = require('../../models/lbdashboard/bookinghold');
const User = require('../../models/userProfile');
const startupMiddleware = require('../../startup/middleware');
const router = require('../../routes/lbdashboard/bookingsRouter');

// Real production auth middleware, router, controller and database models.
// Only PayPal/SMTP/credential-loading boundaries and signing configuration are isolated.
const app = express();
startupMiddleware(app);
app.use('/api/lbdashboard/bookings', router);
const self = new mongoose.Types.ObjectId('507f1f77bcf86cd799439011');
const other = new mongoose.Types.ObjectId('507f1f77bcf86cd799439012');
const host = new mongoose.Types.ObjectId('507f1f77bcf86cd799439013');
const village = new mongoose.Types.ObjectId('507f1f77bcf86cd799439014');
const day = 86400000;
const start = new Date();
start.setUTCDate(start.getUTCDate() + 10);
start.setUTCHours(0, 0, 0, 0);
const end = new Date(start.getTime() + 3 * day);
const shift = (date, days) => new Date(date.getTime() + days * day);
const client = paypal.core.PayPalHttpClient.mock.results[0].value;
const originalEnv = Object.fromEntries(
  ['NODE_ENV', 'EMAIL_USER', 'EMAIL_PASS'].map((key) => [key, process.env[key]]),
);
let mongo;
let listing;
let payment;
let sendMail;
const token = (overrides = {}) =>
  jwt.sign(
    {
      userid: String(self),
      role: 'Volunteer',
      expiryTimestamp: new Date(Date.now() + 3600000).toISOString(),
      ...overrides,
    },
    config.JWT_SECRET,
  );
const body = (overrides = {}) => ({
  listingId: String(listing._id),
  startDate: start.toISOString(),
  endDate: end.toISOString(),
  ...overrides,
});
const call = (route, data, overrides) =>
  request(app)
    .post(`/api/lbdashboard/bookings/${route}`)
    .set('Authorization', `Bearer ${token(overrides)}`)
    .send(data);
const pay = (overrides, identity) => call('create-payment-intent', body(overrides), identity);
const book = (overrides, identity) =>
  call('book', body({ paypalOrderId: 'TEST-ORDER', ...overrides }), identity);
const bookingFixture = (overrides = {}) => ({
  userId: other,
  listingId: listing._id,
  startDate: start,
  endDate: end,
  totalPrice: 60,
  paypalOrderId: 'EXISTING-ORDER',
  status: 'confirmed',
  ...overrides,
});
const holdFixture = (overrides = {}) => ({
  userId: other,
  listingId: listing._id,
  startDate: start,
  endDate: end,
  paypalOrderId: 'EXISTING-HOLD',
  expiresAt: new Date(Date.now() + 300000),
  ...overrides,
});
const expectNoBooking = async () => {
  expect(await Booking.countDocuments({})).toBe(0);
  expect(sendMail).not.toHaveBeenCalled();
};

beforeAll(async () => {
  // Keep expired fixtures stored so tests prove filtering, not TTL deletion.
  mongo = await MongoMemoryServer.create({
    instance: { args: ['--setParameter', 'ttlMonitorEnabled=false'] },
  });
  await mongoose.connect(mongo.getUri('bookings_controller_tests'), {
    useNewUrlParser: true,
    useUnifiedTopology: true,
    useFindAndModify: false,
  });
  await Booking.init();
  await Hold.init();
});
beforeEach(async () => {
  jest.clearAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  process.env.NODE_ENV = 'test';
  process.env.EMAIL_USER = 'sender@example.test';
  process.env.EMAIL_PASS = 'synthetic-test-only';
  await Promise.all([
    Booking.deleteMany({}),
    Hold.deleteMany({}),
    Listing.deleteMany({}),
    User.deleteMany({}),
  ]);
  // Stored profiles support real populate; unrelated onboarding validation is bypassed.
  await User.collection.insertMany([
    { _id: self, firstName: 'Fixture', lastName: 'Guest', email: 'guest@example.test' },
    { _id: other, firstName: 'Other', lastName: 'Guest', email: 'other@example.test' },
    { _id: host, firstName: 'Fixture', lastName: 'Host', email: 'host@example.test' },
  ]);
  listing = await Listing.create({
    title: 'Fixture cabin',
    price: 20,
    createdBy: host,
    updatedBy: host,
    perUnit: 'night',
    village,
    coordinates: [-118, 34],
  });
  payment = {
    result: {
      id: 'TEST-ORDER',
      status: 'COMPLETED',
      purchase_units: [
        {
          amount: { value: '60.00', currency_code: 'USD' },
          custom_id: `dates|${start.toISOString().slice(0, 10)}|${end.toISOString().slice(0, 10)}|${listing._id}`,
        },
      ],
    },
  };
  client.execute.mockReset().mockImplementation(async (sdkRequest) => {
    if (sdkRequest instanceof paypal.orders.OrdersCreateRequest)
      return { result: { id: 'TEST-ORDER' } };
    return payment;
  });
  sendMail = jest.fn().mockResolvedValue({});
  nodemailer.createTransport.mockReset().mockReturnValue({ sendMail });
});
afterEach(() => {
  jest.restoreAllMocks();
  Object.entries(originalEnv).forEach(([key, value]) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  });
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

describe('bookings routes with real authentication and stored records', () => {
  it.each(['create-payment-intent', 'book'])(
    'rejects unauthenticated %s without payment or storage',
    async (route) => {
      const result = await request(app)
        .post(`/api/lbdashboard/bookings/${route}`)
        .send(body({ paypalOrderId: 'TEST-ORDER' }));
      expect(result.status).toBe(401);
      expect(client.execute).not.toHaveBeenCalled();
      expect(await Hold.countDocuments({})).toBe(0);
      await expectNoBooking();
    },
  );

  it.each(['invalid', 'expired'])('rejects %s credentials before payment', async (kind) => {
    const credential =
      kind === 'invalid'
        ? 'not-a-token'
        : token({ expiryTimestamp: new Date(Date.now() - 60000).toISOString() });
    const result = await request(app)
      .post('/api/lbdashboard/bookings/create-payment-intent')
      .set('Authorization', `Bearer ${credential}`)
      .send(body());
    expect(result.status).toBe(401);
    expect(client.execute).not.toHaveBeenCalled();
    expect(await Hold.countDocuments({})).toBe(0);
  });

  it('uses token identity instead of a forged body requestor when saving a hold', async () => {
    const before = Date.now();
    const result = await pay({ requestor: { requestorId: String(other), role: 'Owner' } });
    const after = Date.now();
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      success: true,
      orderId: 'TEST-ORDER',
      totalAmount: 60,
      listingId: String(listing._id),
      currency: 'USD',
      holdExpiresAt: expect.any(String),
    });
    const hold = await Hold.findOne({});
    expect(String(hold.userId)).toBe(String(self));
    expect(String(hold.listingId)).toBe(String(listing._id));
    expect(hold.startDate).toEqual(start);
    expect(hold.endDate).toEqual(end);
    expect(hold.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 600000);
    expect(hold.expiresAt.getTime()).toBeLessThanOrEqual(after + 600000);
    expect(result.body.holdExpiresAt).toBe(hold.expiresAt.toISOString());
    expect(client.execute.mock.calls[0][0].body.purchase_units[0].amount).toEqual({
      currency_code: 'USD',
      value: '60',
    });
    await expectNoBooking();
  });

  it('refreshes the same user/listing hold rather than inserting a second one', async () => {
    const old = await Hold.create(
      holdFixture({ userId: self, startDate: shift(start, -2), paypalOrderId: 'OLD-ORDER' }),
    );
    const result = await pay();
    expect(result.status).toBe(200);
    expect(await Hold.countDocuments({})).toBe(1);
    const refreshed = await Hold.findById(old._id);
    expect(refreshed.paypalOrderId).toBe('TEST-ORDER');
    expect(refreshed.startDate).toEqual(start);
    expect(refreshed.endDate).toEqual(end);
  });

  it('blocks a competing active hold and returns its exact expiry', async () => {
    const hold = await Hold.create(holdFixture());
    const result = await pay();
    expect(result.status).toBe(409);
    expect(result.body.error).toBe('unavailable_hold');
    expect(result.body.retryAfter).toBe(hold.expiresAt.toISOString());
    expect(client.execute).not.toHaveBeenCalled();
    expect(await Hold.countDocuments({})).toBe(1);
  });

  it('ignores an expired hold even though that document is still stored', async () => {
    const expired = await Hold.create(holdFixture({ expiresAt: new Date(Date.now() - 60000) }));
    const result = await pay();
    expect(result.status).toBe(200);
    expect(await Hold.findById(expired._id)).not.toBeNull();
    expect(await Hold.countDocuments({})).toBe(2);
  });

  it.each(['ends at start', 'starts at end'])('allows an adjacent hold that %s', async (kind) => {
    await Hold.create(
      holdFixture(
        kind === 'ends at start'
          ? { startDate: shift(start, -1), endDate: start }
          : { startDate: end, endDate: shift(end, 1) },
      ),
    );
    expect((await pay()).status).toBe(200);
  });

  it.each(['pending', 'confirmed'])(
    'blocks overlapping %s bookings before contacting PayPal',
    async (status) => {
      await Booking.create(bookingFixture({ status }));
      const result = await pay();
      expect(result.status).toBe(400);
      expect(result.body.error).toContain('unavailable');
      expect(client.execute).not.toHaveBeenCalled();
      expect(await Hold.countDocuments({})).toBe(0);
    },
  );

  it('allows a cancelled booking on the requested dates', async () => {
    await Booking.create(bookingFixture({ status: 'cancelled' }));
    expect((await pay()).status).toBe(200);
  });

  it.each(['ends at start', 'starts at end'])(
    'allows an adjacent booking that %s',
    async (kind) => {
      await Booking.create(
        bookingFixture(
          kind === 'ends at start'
            ? { startDate: shift(start, -1), endDate: start }
            : { startDate: end, endDate: shift(end, 1) },
        ),
      );
      expect((await pay()).status).toBe(200);
    },
  );

  it('ignores bookings and holds belonging to another listing', async () => {
    const otherListing = new mongoose.Types.ObjectId();
    await Booking.create(bookingFixture({ listingId: otherListing }));
    await Hold.create(holdFixture({ listingId: otherListing }));
    expect((await pay()).status).toBe(200);
  });

  it('does not create a hold after a PayPal provider error', async () => {
    client.execute.mockRejectedValue(
      Object.assign(new Error('Fixture provider failure'), { statusCode: 422 }),
    );
    const result = await pay();
    expect(result.status).toBe(400);
    expect(await Hold.countDocuments({})).toBe(0);
    await expectNoBooking();
  });

  it.each([
    ['reversed dates', () => ({ endDate: start.toISOString() })],
    ['unsupported currency', () => ({ currency: 'INR' })],
    ['invalid listing ID', () => ({ listingId: 'bad-id' })],
  ])('rejects %s without payment or persistent side effects', async (_label, overrides) => {
    const result = await pay(overrides());
    expect(result.status).toBe(400);
    expect(client.execute).not.toHaveBeenCalled();
    expect(await Hold.countDocuments({})).toBe(0);
    await expectNoBooking();
  });

  it('returns 404 for a valid but missing listing without creating a hold', async () => {
    const result = await pay({ listingId: String(new mongoose.Types.ObjectId()) });
    expect(result.status).toBe(404);
    expect(client.execute).not.toHaveBeenCalled();
    expect(await Hold.countDocuments({})).toBe(0);
  });

  it('completes the order/hold/booking flow with real populate and two notification recipients', async () => {
    expect((await pay()).status).toBe(200);
    const result = await book({ requestor: { requestorId: String(other) } });
    expect(result.status).toBe(201);
    const stored = await Booking.findById(result.body.bookingId);
    expect(String(stored.userId)).toBe(String(self));
    expect(String(stored.listingId)).toBe(String(listing._id));
    expect(stored.startDate).toEqual(start);
    expect(stored.endDate).toEqual(end);
    expect(stored.totalPrice).toBe(60);
    expect(stored.status).toBe('confirmed');
    expect(stored.paypalOrderId).toBe('TEST-ORDER');
    expect(await Hold.countDocuments({})).toBe(0);
    expect(result.body.bookingDetails).toEqual({
      listing: 'Fixture cabin',
      dates: { startDate: start.toISOString(), endDate: end.toISOString() },
      totalAmount: 60,
      status: 'confirmed',
    });
    expect(sendMail.mock.calls.map(([mail]) => mail.to)).toEqual([
      'guest@example.test',
      'host@example.test',
    ]);
    expect(sendMail.mock.calls[1][0].html).toContain('Fixture Guest');
    expect(client.execute).toHaveBeenCalledTimes(2);
    expect(client.execute.mock.calls[1][0]).toBeInstanceOf(paypal.orders.OrdersGetRequest);
  });

  it.each(['status', 'amount', 'session', 'listing', 'date'])(
    'rejects payment %s mismatch and preserves the hold',
    async (kind) => {
      await pay();
      if (kind === 'status') payment.result.status = 'APPROVED';
      if (kind === 'amount') payment.result.purchase_units[0].amount.value = '1.00';
      if (kind === 'session') payment.result.purchase_units[0].custom_id = 'unrelated';
      if (kind === 'listing')
        payment.result.purchase_units[0].custom_id = `dates|${start.toISOString().slice(0, 10)}|${end.toISOString().slice(0, 10)}|${other}`;
      if (kind === 'date')
        payment.result.purchase_units[0].custom_id = `dates|1999-01-01|${end.toISOString().slice(0, 10)}|${listing._id}`;
      const result = await book();
      expect(result.status).toBe(400);
      expect(await Hold.countDocuments({ paypalOrderId: 'TEST-ORDER' })).toBe(1);
      await expectNoBooking();
    },
  );

  it('rejects a booking that appears between payment creation and booking confirmation', async () => {
    await pay();
    await Booking.create(bookingFixture());
    const result = await book();
    expect(result.status).toBe(400);
    expect(await Booking.countDocuments({})).toBe(1);
    expect(await Hold.countDocuments({})).toBe(1);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('enforces the unique PayPal order index even for nonoverlapping dates', async () => {
    await Booking.create(
      bookingFixture({
        startDate: shift(start, -4),
        endDate: shift(start, -1),
        paypalOrderId: 'TEST-ORDER',
      }),
    );
    await pay();
    const result = await book();
    expect(result.status).toBe(400);
    expect(result.body.error).toBe('Duplicate booking detected');
    expect(await Booking.countDocuments({})).toBe(1);
    expect(await Hold.countDocuments({})).toBe(1);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('keeps a saved booking and releases the hold when SMTP fails', async () => {
    await pay();
    sendMail.mockRejectedValue(new Error('Fixture SMTP failure'));
    const result = await book();
    expect(result.status).toBe(201);
    expect(await Booking.countDocuments({ status: 'confirmed' })).toBe(1);
    expect(await Hold.countDocuments({})).toBe(0);
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it('still confirms without email configuration and sends no mail', async () => {
    delete process.env.EMAIL_PASS;
    const result = await book();
    expect(result.status).toBe(201);
    expect(await Booking.countDocuments({})).toBe(1);
    expect(nodemailer.createTransport).not.toHaveBeenCalled();
  });

  it('characterizes acceptance of a CREATED order without a capture request', async () => {
    payment.result.status = 'CREATED';
    const result = await book();
    expect(result.status).toBe(201);
    expect(await Booking.countDocuments({ status: 'confirmed' })).toBe(1);
    expect(client.execute).toHaveBeenCalledTimes(1);
    expect(client.execute.mock.calls[0][0]).toBeInstanceOf(paypal.orders.OrdersGetRequest);
  });

  it('characterizes that confirmation does not require or check an existing competing hold', async () => {
    const competing = await Hold.create(holdFixture());
    const result = await book();
    expect(result.status).toBe(201);
    expect(await Booking.countDocuments({})).toBe(1);
    expect(await Hold.findById(competing._id)).not.toBeNull();
  });

  it('characterizes that payment currency is not checked during confirmation', async () => {
    payment.result.purchase_units[0].amount.currency_code = 'EUR';
    const result = await book();
    expect(result.status).toBe(201);
    expect(await Booking.countDocuments({})).toBe(1);
  });
});
