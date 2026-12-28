const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const Payments = require('../../../models/lbdashboard/payments');
const Users = require('../../../models/lbdashboard/users');
const controller = require('../paymentsController')(Payments);

const BID_ID = new mongoose.Types.ObjectId();
const USER_ID = new mongoose.Types.ObjectId();
const EMAIL = 'ann@example.com';
const CREATED = '2026-12-01T10:00:00.000Z';
const EXPIRES = '2026-12-30T10:00:00.000Z';
const bid = { _id: BID_ID, userId: USER_ID };

const seed = (fields = {}) =>
  Payments.create({
    paypalOrderId: 'ORDER-1',
    purchase_units: { payments: { amount: 100 } },
    userId: USER_ID,
    bidId: BID_ID,
    status: 'Payment.Order.Created',
    ...fields,
  });

const stored = (paypalOrderId = 'ORDER-1') => Payments.findOne({ paypalOrderId }).lean();
const amountOf = (payment) => String(payment.purchase_units.payments.amount);

const paypalError = () =>
  Object.assign(new Error('Request failed'), { response: { data: { error: 'PayPal said no' } } });

// Queries run against a private in-memory MongoDB, never a shared database.
describe('paymentsController', () => {
  let mongo;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create({ instance: { ip: '127.0.0.1' } });
    await mongoose.connect(mongo.getUri(), {
      useNewUrlParser: true,
      useUnifiedTopology: true,
      useFindAndModify: false,
    });
    await Users.create({ _id: USER_ID, name: 'Ann Lee', email: EMAIL, phone: '555-555-0100' });
  });

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await Payments.deleteMany({});
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
  });

  describe('postPayments', () => {
    const cardOrder = (fields = {}) => ({
      id: 'ORDER-1',
      purchase_units: [
        {
          payments: {
            authorizations: [
              { id: 'AUTH-1', amount: { value: '250.75' }, expiration_time: EXPIRES },
            ],
          },
        },
      ],
      payment_source: { card: { last_digits: '1234', expiry: '2030-01', brand: 'VISA' } },
      ...fields,
    });

    it('saves the order, card, amount, user and bid', async () => {
      const result = await controller.postPayments({}, cardOrder(), bid);

      const payment = await stored();
      expect(result.success).toBe(true);
      expect(result.data._id).toEqual(payment._id);
      expect(amountOf(payment)).toBe('250.75');
      expect(payment).toMatchObject({
        payment_source: { card: { lastDigits: '1234', expiry: '2030-01', brand: 'VISA' } },
        userId: [USER_ID],
        bidId: [BID_ID],
        isActive: true,
        status: 'Payment Authorizations Completed',
      });
    });

    // The controller writes authorizationsId and purchase_units.payments.expirationTime.
    // The schema has neither, so Mongoose drops both without an error.
    it('loses the authorization id and expiry because the field names are not in the schema', async () => {
      await controller.postPayments({}, cardOrder(), bid);

      const payment = await stored();
      expect(payment).not.toHaveProperty('authorizationsId');
      expect(payment).not.toHaveProperty('paypalAuthorizationsId');
      expect(payment).not.toHaveProperty('paypalExpirationTime');
      expect(Object.keys(payment.purchase_units.payments)).toEqual(['amount']);
    });

    it.each([
      ['there is no card', { payment_source: {} }],
      ['there are no purchase units', { purchase_units: undefined }],
      ['the order has no authorizations', { purchase_units: [{ payments: {} }] }],
      ['the order id is missing', { id: undefined }],
    ])('returns an error and saves nothing when %s', async (_label, fields) => {
      const result = await controller.postPayments({}, cardOrder(fields), bid);

      expect(result).toEqual({ success: false, error: expect.any(String) });
      expect(await Payments.countDocuments()).toBe(0);
    });

    it('never answers when it is called as the POST /payments route', async () => {
      const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

      const result = await controller.postPayments({ body: {} }, res, jest.fn());

      expect(result.success).toBe(false);
      expect(res.status).not.toHaveBeenCalled();
      expect(res.json).not.toHaveBeenCalled();
    });
  });

  describe('postPaymentsWithoutCard', () => {
    const req = { body: { biddingHistory: { bidPrice: 80 } } };
    const order = { id: 'ORDER-1', paypalCheckoutNowLink: 'https://paypal.test/checkout' };

    it('saves the bid price, user and bid', async () => {
      const result = await controller.postPaymentsWithoutCard(req, order, bid);

      const payment = await stored();
      expect(result.status).toBe(200);
      expect(result.data._id).toEqual(payment._id);
      expect(amountOf(payment)).toBe('80');
      expect(payment).toMatchObject({
        userId: [USER_ID],
        bidId: [BID_ID],
        status: 'Payment.Order.Created',
      });
    });

    it('loses the checkout link because it is not in the schema', async () => {
      await controller.postPaymentsWithoutCard(req, order, bid);

      expect(await stored()).not.toHaveProperty('paypalCheckoutNowLink');
    });

    it.each([
      ['the bidding history is missing', { body: {} }, order],
      ['the bid price is missing', { body: { biddingHistory: {} } }, order],
      ['the order id is missing', req, {}],
    ])('returns 500 and saves nothing when %s', async (_label, request, details) => {
      const result = await controller.postPaymentsWithoutCard(request, details, bid);

      expect(result).toEqual({ status: 500, error: expect.any(String) });
      expect(await Payments.countDocuments()).toBe(0);
    });
  });

  describe('postPaymentUpdateOrderWithoutCard', () => {
    const order = (fields = {}) => ({
      id: 'ORDER-1',
      create_time: CREATED,
      purchase_units: [{ amount: { value: '120.50' } }],
      ...fields,
    });

    it('updates the amount and status of the matching order only', async () => {
      await seed({ paypalOrderId: 'ORDER-2' });
      await seed();

      const result = await controller.postPaymentUpdateOrderWithoutCard(order());

      expect(result.status).toBe(200);
      expect(result.data.status).toBe('Payment Updated');
      expect(amountOf(result.data)).toBe('120.50');
      expect(amountOf(await stored())).toBe('120.50');

      const other = await stored('ORDER-2');
      expect(other.status).toBe('Payment.Order.Created');
      expect(amountOf(other)).toBe('100');
    });

    it('returns 500 and changes nothing when the order has no amount', async () => {
      await seed();

      const result = await controller.postPaymentUpdateOrderWithoutCard(
        order({ purchase_units: [{}] }),
      );

      expect(result).toEqual({ status: 500, error: expect.any(String) });
      expect((await stored()).status).toBe('Payment.Order.Created');
    });
  });

  describe('postPaymentAuthorizationsWithoutCard', () => {
    const order = (fields = {}) => ({
      id: 'ORDER-1',
      purchase_units: [
        {
          payments: {
            authorizations: [{ id: 'AUTH-1', create_time: CREATED, expiration_time: EXPIRES }],
          },
        },
      ],
      ...fields,
    });

    it('stores the authorization on the matching order only', async () => {
      await seed({ paypalOrderId: 'ORDER-2' });
      await seed();

      const result = await controller.postPaymentAuthorizationsWithoutCard(order());

      expect(result.status).toBe(200);
      expect(result.data.paypalAuthorizationsId).toBe('AUTH-1');
      expect(await stored()).toMatchObject({
        paypalAuthorizationsId: 'AUTH-1',
        paypalCreateTime: new Date(CREATED),
        paypalExpirationTime: new Date(EXPIRES),
        status: 'Payment.Authorization.Created',
      });
      expect(await stored('ORDER-2')).not.toHaveProperty('paypalAuthorizationsId');
    });

    it('returns 500 and changes nothing when the order has no authorizations', async () => {
      await seed();

      const result = await controller.postPaymentAuthorizationsWithoutCard(
        order({ purchase_units: [{ payments: {} }] }),
      );

      expect(result).toEqual({ status: 500, error: expect.any(String) });
      expect((await stored()).status).toBe('Payment.Order.Created');
    });
  });

  describe('postPaymentCheckoutNowWithoutCard', () => {
    it.each([
      ['the request itself', { paypalOrderId: 'ORDER-1', body: { paypalOrderId: 'ORDER-2' } }],
      ['the body', { body: { paypalOrderId: 'ORDER-1' } }],
    ])('marks the order waiting for approval using the id from %s', async (_label, req) => {
      await seed({ paypalOrderId: 'ORDER-2' });
      await seed();

      const result = await controller.postPaymentCheckoutNowWithoutCard(req);

      expect(result.status).toBe(200);
      expect(result.data.status).toBe('Buyer Approval Request');
      expect((await stored()).status).toBe('Buyer Approval Request');
      expect((await stored('ORDER-2')).status).toBe('Payment.Order.Created');
    });

    it.each([
      ['no request', undefined],
      ['no order id', { body: {} }],
    ])('returns 400 and changes nothing with %s', async (_label, req) => {
      await seed();

      const result = await controller.postPaymentCheckoutNowWithoutCard(req);

      expect(result).toEqual({ status: 400, error: 'Invalid Order Paument details' });
      expect((await stored()).status).toBe('Payment.Order.Created');
    });
  });

  describe('postPaymentStatusWithoutCard', () => {
    beforeEach(async () => {
      await seed({ paypalAuthorizationsId: 'AUTH-1' });
      // The same text as the other payment's ids, the other way round.
      await seed({ paypalOrderId: 'AUTH-1', paypalAuthorizationsId: 'ORDER-1' });
    });

    it.each([
      ['order id for type O', 'O', 'ORDER-1'],
      ['authorization id for type A', 'A', 'AUTH-1'],
    ])('finds the payment by %s', async (_label, type, id) => {
      const result = await controller.postPaymentStatusWithoutCard('NEW.STATUS', type, id);

      expect(result.status).toBe(200);
      expect(result.data.status).toBe('NEW.STATUS');
      expect((await stored('ORDER-1')).status).toBe('NEW.STATUS');
      expect((await stored('AUTH-1')).status).toBe('Payment.Order.Created');
    });

    // bidsController.orderCapture passes (status, req) and no id. The empty id matches
    // any payment that has no authorization yet, so the wrong payment is marked captured.
    it('marks an unrelated payment when it is called the way orderCapture calls it', async () => {
      await seed({ paypalOrderId: 'SOMEONE-ELSE' });

      const result = await controller.postPaymentStatusWithoutCard('PAYMENT.CAPTURE.COMPLETED', {
        body: { authorId: 'AUTH-1' },
      });

      expect(result.status).toBe(200);
      expect((await stored('SOMEONE-ELSE')).status).toBe('PAYMENT.CAPTURE.COMPLETED');
      expect((await stored('ORDER-1')).status).toBe('Payment.Order.Created');
    });
  });

  describe('orders that cannot be found', () => {
    const authorized = {
      id: 'ORDER-1',
      purchase_units: [{ amount: { value: '1' }, payments: { authorizations: [{}] } }],
    };
    const cases = [
      ['postPaymentUpdateOrderWithoutCard', [authorized], 'Invalid Payment details'],
      ['postPaymentAuthorizationsWithoutCard', [authorized], 'Invalid Payment details'],
      [
        'postPaymentCheckoutNowWithoutCard',
        [{ paypalOrderId: 'ORDER-1' }],
        'Invalid Order Payment details',
      ],
      ['postPaymentStatusWithoutCard', ['X', 'O', 'ORDER-1'], 'Invalid Payment details'],
      ['postPaymentStatusWithoutCard', ['X', 'A', 'AUTH-1'], 'Invalid Payment details'],
    ];

    it.each(cases)('%s returns 400 when nothing matches', async (name, args) => {
      const result = await controller[name](...args);

      expect(result).toEqual({ status: 400, error: expect.stringMatching(/^Invalid /) });
      expect(await Payments.countDocuments()).toBe(0);
    });

    it.each(cases)(
      '%s returns 400 when the payment disappears before the update',
      async (name, args, error) => {
        await seed({ paypalAuthorizationsId: 'AUTH-1' });
        jest.spyOn(Payments, 'findOneAndUpdate').mockResolvedValue(null);

        expect(await controller[name](...args)).toEqual({ status: 400, error });
      },
    );
  });

  describe('database errors', () => {
    const order = {
      id: 'ORDER-1',
      purchase_units: [{ amount: { value: '1' }, payments: { authorizations: [{}] } }],
    };
    const create = [{ body: { biddingHistory: { bidPrice: 1 } } }, { id: 'ORDER-1' }, bid];
    const sharedFallback = 'postPaymentAuthorizationsWithoutCard error';

    describe.each([
      ['postPaymentsWithoutCard', create, 'Unknown error in postPaymentsWithoutCard'],
      ['postPaymentUpdateOrderWithoutCard', [order], 'postPaymentUpdateOrderWithoutCard error'],
      ['postPaymentAuthorizationsWithoutCard', [order], sharedFallback],
      ['postPaymentCheckoutNowWithoutCard', [{ paypalOrderId: 'ORDER-1' }], sharedFallback],
      ['postPaymentStatusWithoutCard', ['X', 'O', 'ORDER-1'], sharedFallback],
    ])('%s', (name, args, fallback) => {
      it.each([
        ['the API error first', paypalError(), 'PayPal said no'],
        ['the error message next', new Error('db down'), 'db down'],
        ['its own text last', new Error(''), fallback],
      ])('returns 500 with %s', async (_label, error, expected) => {
        await seed();
        jest.spyOn(Payments, 'findOneAndUpdate').mockRejectedValue(error);
        jest.spyOn(Payments.prototype, 'save').mockRejectedValue(error);

        expect(await controller[name](...args)).toEqual({ status: 500, error: expected });
      });
    });

    it('postPayments returns the message when the save fails', async () => {
      jest.spyOn(Payments.prototype, 'save').mockRejectedValue(new Error('db down'));
      const cardOrder = {
        id: 'ORDER-1',
        purchase_units: [{ payments: { authorizations: [{ amount: { value: '1' } }] } }],
        payment_source: { card: {} },
      };

      expect(await controller.postPayments({}, cardOrder, bid)).toEqual({
        success: false,
        error: 'db down',
      });
    });
  });

  describe('getPayments', () => {
    // The handler does not wait for its own query, so wait for the response instead.
    const get = (email = EMAIL) =>
      new Promise((resolve, reject) => {
        const result = {};
        const res = {
          status: (code) => {
            result.status = code;
            return res;
          },
          json: (body) => resolve({ ...result, body: JSON.parse(JSON.stringify(body)) }),
        };
        controller.getPayments({ body: { email } }, res).catch(reject);
      });

    it('returns the active payment of that user without its _id', async () => {
      await seed({ paypalOrderId: 'OTHER-USER', userId: new mongoose.Types.ObjectId() });
      await seed({ paypalOrderId: 'INACTIVE', isActive: false });
      await seed();

      const { status, body } = await get();

      expect(status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.data.paypalOrderId).toBe('ORDER-1');
      expect(body.data).not.toHaveProperty('_id');
    });

    it('returns only one payment even when the user has more', async () => {
      await seed();
      await seed({ paypalOrderId: 'ORDER-2' });

      const { body } = await get();

      expect(Array.isArray(body.data)).toBe(false);
      expect(body.data.paypalOrderId).toBe('ORDER-1');
    });

    it('returns null when the user has no payments', async () => {
      expect(await get()).toEqual({ status: 200, body: { success: true, data: null } });
    });

    it('returns 500 for an unknown email', async () => {
      expect(await get('nobody@example.com')).toEqual({
        status: 500,
        body: { success: false, error: 'Invalid email' },
      });
    });

    it('rejects without answering when the user lookup fails', async () => {
      jest.spyOn(Users, 'findOne').mockRejectedValue(new Error('db down'));

      await expect(get()).rejects.toThrow('db down');
    });

    describe.each([
      ['the query fails', (error) => ({ select: () => Promise.reject(error) })],
      [
        'the query cannot be built',
        (error) => {
          throw error;
        },
      ],
    ])('when %s', (_when, findOne) => {
      it.each([
        ['the API error first', paypalError(), 'PayPal said no'],
        ['the error message next', new Error('db down'), 'db down'],
        ['its own text last', new Error(''), 'Unknown error in getPayments'],
      ])('returns 500 with %s', async (_label, error, expected) => {
        jest.spyOn(Payments, 'findOne').mockImplementation(() => findOne(error));

        expect(await get()).toEqual({ status: 500, body: { success: false, error: expected } });
      });
    });
  });
});
