jest.mock('axios');
jest.mock('../../../utilities/emailSender', () => jest.fn());
jest.mock('../../../startup/logger', () => ({ logException: jest.fn(), logInfo: jest.fn() }));

const axios = require('axios');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const Bids = require('../../../models/lbdashboard/bids');
const Payments = require('../../../models/lbdashboard/payments');
const logger = require('../../../startup/logger');
const { orderCapture } = require('../bidsController')(Bids);
const { postPayments } = require('../paymentsController')(Payments);
const { webhookTest } = require('../webhookController')();

const CREATED = 'Payment.Authorization.Created';
const CAPTURED = 'PAYMENT.CAPTURE.COMPLETED';
const originalBaseUrl = process.env.BASE_URL;

const seed = (paypalOrderId, fields = {}) =>
  Payments.create({
    paypalOrderId,
    purchase_units: { payments: { amount: 100 } },
    status: CREATED,
    ...fields,
  });

const statusOf = async (paypalOrderId) => (await Payments.findOne({ paypalOrderId }).lean()).status;

const call = async (handler, body) => {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  await handler({ body }, res);
  return { status: res.status.mock.calls[0][0], body: res.json.mock.calls[0][0] };
};

// PayPal is mocked. Queries run against a private in-memory MongoDB, never a shared database.
describe('marking a payment as captured', () => {
  let mongo;

  beforeAll(async () => {
    process.env.BASE_URL = 'https://paypal.test';
    mongo = await MongoMemoryServer.create({ instance: { ip: '127.0.0.1' } });
    await mongoose.connect(mongo.getUri(), {
      useNewUrlParser: true,
      useUnifiedTopology: true,
      useFindAndModify: false,
    });
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    axios.post.mockImplementation(async (url) =>
      url.endsWith('/oauth2/token')
        ? { data: { access_token: 'token' } }
        : { data: { id: 'CAPTURE-1', status: 'COMPLETED' } },
    );
    // First in the collection and with no authorization yet, so an empty id would match it.
    await seed('SOMEONE-ELSE');
  });

  afterEach(async () => {
    console.log.mockRestore();
    await Payments.deleteMany({});
  });

  afterAll(async () => {
    if (originalBaseUrl === undefined) delete process.env.BASE_URL;
    else process.env.BASE_URL = originalBaseUrl;
    await mongoose.disconnect();
    await mongo.stop();
  });

  describe('orderCapture', () => {
    it('marks the payment that was captured and no other', async () => {
      await seed('ORDER-1', { paypalAuthorizationsId: 'AUTH-1' });

      const res = await call(orderCapture, { authorId: 'AUTH-1' });

      expect(axios.post.mock.calls[1][0]).toBe(
        'https://paypal.test/v2/payments/authorizations/AUTH-1/capture',
      );
      expect(res).toEqual({
        status: 200,
        body: { success: true, data: { id: 'CAPTURE-1', status: 'COMPLETED' } },
      });
      expect(await statusOf('ORDER-1')).toBe(CAPTURED);
      expect(await statusOf('SOMEONE-ELSE')).toBe(CREATED);
      expect(logger.logException).not.toHaveBeenCalled();
    });

    it('finds a payment that was saved by the card flow', async () => {
      const saved = await postPayments(
        {},
        {
          id: 'CARD-ORDER',
          purchase_units: [
            { payments: { authorizations: [{ id: 'CARD-AUTH', amount: { value: '50' } }] } },
          ],
          payment_source: { card: { last_digits: '1234', expiry: '2030-01', brand: 'VISA' } },
        },
        {},
      );
      expect(saved.success).toBe(true);

      await call(orderCapture, { authorId: 'CARD-AUTH' });

      expect(await statusOf('CARD-ORDER')).toBe(CAPTURED);
      expect(await statusOf('SOMEONE-ELSE')).toBe(CREATED);
    });

    it('still answers 200 but logs it when no payment has that authorization', async () => {
      const res = await call(orderCapture, { authorId: 'UNKNOWN' });

      expect(res.status).toBe(200);
      expect(await statusOf('SOMEONE-ELSE')).toBe(CREATED);
      expect(logger.logException).toHaveBeenCalledTimes(1);
      expect(logger.logException).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Payment captured but its record was not updated: Invalid Payment details',
        }),
        'bidsController.orderCapture',
        { authorizationId: 'UNKNOWN' },
      );
    });

    it('changes nothing when PayPal refuses the capture', async () => {
      await seed('ORDER-1', { paypalAuthorizationsId: 'AUTH-1' });
      axios.post.mockImplementation(async (url) => {
        if (url.endsWith('/oauth2/token')) return { data: { access_token: 'token' } };
        throw new Error('PayPal said no');
      });

      const res = await call(orderCapture, { authorId: 'AUTH-1' });

      expect(res).toEqual({ status: 500, body: { success: false, error: 'PayPal said no' } });
      expect(await Payments.countDocuments({ status: CAPTURED })).toBe(0);
    });
  });

  describe('PayPal webhook', () => {
    const event = (relatedIds) => ({
      event_type: CAPTURED,
      resource: { supplementary_data: { related_ids: relatedIds } },
    });

    it('marks the payment with the authorization id in the event', async () => {
      await seed('ORDER-1', { paypalAuthorizationsId: 'AUTH-1' });

      const res = await call(webhookTest, event({ authorization_id: 'AUTH-1' }));

      expect(res.status).toBe(200);
      expect(await statusOf('ORDER-1')).toBe(CAPTURED);
      expect(await statusOf('SOMEONE-ELSE')).toBe(CREATED);
    });

    it('changes no payment when the event has no authorization id', async () => {
      const res = await call(webhookTest, event({}));

      expect(res).toEqual({
        status: 500,
        body: { success: false, error: 'Invalid Payment details' },
      });
      expect(await statusOf('SOMEONE-ELSE')).toBe(CREATED);
    });
  });
});
