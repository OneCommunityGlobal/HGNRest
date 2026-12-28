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

const paypal = require('@paypal/checkout-server-sdk');
const nodemailer = require('nodemailer');
const { Types } = require('mongoose');
const createController = require('./bookingsController');

// Real controller and SDK request objects; external payment/email and database access are isolated.
// The companion integration suite exercises real routes, authentication and MongoDB models.
describe('bookingsController — payment orders and initial booking validation', () => {
  const now = new Date('2030-01-10T12:00:00.000Z');
  const listingId = '507f1f77bcf86cd799439011';
  const userId = '507f191e810c19729de860ea';
  const startDate = '2030-01-12T00:00:00.000Z';
  const endDate = '2030-01-15T00:00:00.000Z';
  const client = paypal.core.PayPalHttpClient.mock.results[0].value;
  const originalNodeEnv = process.env.NODE_ENV;
  let Booking;
  let Listing;
  let BookingHold;
  let controller;
  let res;

  const paymentBody = (overrides = {}) => ({
    listingId,
    startDate,
    endDate,
    requestor: { requestorId: userId },
    ...overrides,
  });
  const bookingBody = (overrides = {}) =>
    paymentBody({ paypalOrderId: 'TEST-ORDER', ...overrides });
  const pay = async (overrides = {}) => {
    await controller.createPaymentIntent({ body: paymentBody(overrides) }, res);
  };
  const book = async (overrides = {}) => {
    await controller.createBooking({ body: bookingBody(overrides) }, res);
  };
  const expectNoPaymentOrHold = () => {
    expect(client.execute).not.toHaveBeenCalled();
    expect(BookingHold.findOneAndUpdate).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(now);
    jest.spyOn(console, 'error').mockImplementation(() => {});
    process.env.NODE_ENV = 'test';
    client.execute.mockReset().mockResolvedValue({ result: { id: 'TEST-ORDER' } });
    Booking = { findOne: jest.fn().mockResolvedValue(null) };
    Listing = { findById: jest.fn().mockResolvedValue({ title: 'Test cabin', price: 19.99 }) };
    BookingHold = {
      findOne: jest.fn().mockResolvedValue(null),
      findOneAndUpdate: jest.fn().mockResolvedValue({}),
    };
    controller = createController(Booking, Listing, {}, BookingHold);
    res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  });

  afterEach(() => {
    expect(nodemailer.createTransport).not.toHaveBeenCalled();
    jest.useRealTimers();
    jest.restoreAllMocks();
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  });

  describe('createPaymentIntent', () => {
    it('creates an exact priced SDK request and a ten-minute hold before returning success', async () => {
      await pay();
      const request = client.execute.mock.calls[0][0];
      expect(request).toBeInstanceOf(paypal.orders.OrdersCreateRequest);
      expect(request.headers.Prefer).toBe('return=representation');
      expect(request.body).toEqual({
        intent: 'CAPTURE',
        purchase_units: [
          {
            amount: { currency_code: 'USD', value: '59.97' },
            description: `Booking for Test cabin (${new Date(startDate)} to ${new Date(endDate)})`,
            custom_id: `dates|2030-01-12|2030-01-15|${listingId}`,
          },
        ],
      });
      const expiry = new Date('2030-01-10T12:10:00.000Z');
      expect(BookingHold.findOneAndUpdate).toHaveBeenCalledWith(
        { listingId: new Types.ObjectId(listingId), userId: new Types.ObjectId(userId) },
        {
          listingId: new Types.ObjectId(listingId),
          userId: new Types.ObjectId(userId),
          startDate: new Date(startDate),
          endDate: new Date(endDate),
          paypalOrderId: 'TEST-ORDER',
          expiresAt: expiry,
        },
        { upsert: true, new: true },
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        orderId: 'TEST-ORDER',
        totalAmount: 59.97,
        listingId,
        currency: 'USD',
        holdExpiresAt: expiry,
      });
      expect(BookingHold.findOneAndUpdate.mock.invocationCallOrder[0]).toBeLessThan(
        res.json.mock.invocationCallOrder[0],
      );
    });

    it.each(['USD', 'EUR', 'GBP'])(
      'passes supported %s currency to PayPal and response',
      async (currency) => {
        await pay({ currency });
        expect(client.execute.mock.calls[0][0].body.purchase_units[0].amount.currency_code).toBe(
          currency,
        );
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ currency }));
      },
    );

    it('rounds a partial day up and derives session dates from UTC', async () => {
      Listing.findById.mockResolvedValue({ title: 'Test cabin', price: 10.01 });
      await pay({ startDate: '2030-01-12T20:00:00-08:00', endDate: '2030-01-14T21:00:00-08:00' });
      expect(client.execute.mock.calls[0][0].body.purchase_units[0]).toEqual(
        expect.objectContaining({
          amount: { currency_code: 'USD', value: '30.03' },
          custom_id: `dates|2030-01-13|2030-01-15|${listingId}`,
        }),
      );
    });

    it('queries only overlapping pending or confirmed bookings', async () => {
      await pay();
      expect(Booking.findOne).toHaveBeenCalledWith({
        listingId,
        startDate: { $lt: new Date(endDate) },
        endDate: { $gt: new Date(startDate) },
        status: { $in: ['pending', 'confirmed'] },
      });
    });

    it('excludes the requesting user and expired holds from the competing-hold query', async () => {
      await pay();
      expect(BookingHold.findOne).toHaveBeenCalledWith({
        listingId: new Types.ObjectId(listingId),
        startDate: { $lt: new Date(endDate) },
        endDate: { $gt: new Date(startDate) },
        userId: { $ne: new Types.ObjectId(userId) },
        expiresAt: { $gt: now },
      });
    });

    it.each([
      ['missing listing', { listingId: undefined }],
      ['nonhex listing', { listingId: 'z'.repeat(24) }],
      ['short listing', { listingId: 'abc' }],
      ['missing start', { startDate: undefined }],
      ['invalid start', { startDate: 'not-a-date' }],
      ['start at now', { startDate: now.toISOString() }],
      ['past start', { startDate: '2030-01-09' }],
      ['missing end', { endDate: undefined }],
      ['invalid end', { endDate: 'not-a-date' }],
      ['equal dates', { endDate: startDate }],
      ['reversed dates', { endDate: '2030-01-11' }],
      ['unsupported currency', { currency: 'INR' }],
    ])('rejects %s before accessing storage or PayPal', async (_label, overrides) => {
      await pay(overrides);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Validation failed',
        details: [expect.any(String)],
      });
      expect(Listing.findById).not.toHaveBeenCalled();
      expect(Booking.findOne).not.toHaveBeenCalled();
      expect(BookingHold.findOne).not.toHaveBeenCalled();
      expectNoPaymentOrHold();
    });

    it.each([undefined, {}, { requestorId: '' }])(
      'rejects missing authentication (%j)',
      async (requestor) => {
        await pay({ requestor });
        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.json).toHaveBeenCalledWith({
          error: 'Unauthorized - User authentication required',
        });
        expect(Listing.findById).not.toHaveBeenCalled();
        expectNoPaymentOrHold();
      },
    );

    it('returns 404 for a missing listing without contacting PayPal', async () => {
      Listing.findById.mockResolvedValue(null);
      await pay();
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Listing not found' });
      expect(Booking.findOne).not.toHaveBeenCalled();
      expectNoPaymentOrHold();
    });

    it('blocks an existing booking before checking holds or creating payment', async () => {
      Booking.findOne.mockResolvedValue({ _id: 'existing-booking' });
      await pay();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Selected dates are unavailable. Please choose different dates.',
      });
      expect(BookingHold.findOne).not.toHaveBeenCalled();
      expectNoPaymentOrHold();
    });

    it('returns 409 and the expiry for a competing hold without creating payment', async () => {
      const expiresAt = new Date('2030-01-10T12:05:00Z');
      BookingHold.findOne.mockResolvedValue({ expiresAt });
      await pay();
      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith({
        error: 'unavailable_hold',
        message:
          'Someone is currently in the booking process for this unit. Choose another one or check back in 15 minutes to see if it becomes available.',
        retryAfter: expiresAt,
      });
      expectNoPaymentOrHold();
    });

    it('rejects a malformed requestor ID before querying holds or PayPal', async () => {
      await pay({ requestor: { requestorId: 'bad-user' } });
      expect(res.status).toHaveBeenCalledWith(500);
      expect(BookingHold.findOne).not.toHaveBeenCalled();
      expectNoPaymentOrHold();
    });

    it.each([undefined, {}, { result: {} }, { result: { id: 7 } }, { result: { id: '' } }])(
      'does not save a hold for a malformed PayPal result (%j)',
      async (response) => {
        client.execute.mockResolvedValue(response);
        await pay();
        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.json).toHaveBeenCalledWith({
          error: 'Failed to create payment order',
          details: 'Internal server error',
        });
        expect(BookingHold.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    it.each([400, 401, 422, 499])(
      'maps PayPal client failure %s to 400 without a hold',
      async (statusCode) => {
        client.execute.mockRejectedValue(
          Object.assign(new Error('Synthetic provider rejection'), { statusCode }),
        );
        await pay();
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({
          error: 'Payment processing failed',
          details: 'Synthetic provider rejection',
        });
        expect(BookingHold.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    it.each(['listing', 'booking', 'hold', 'payment', 'hold write'])(
      'returns 500 on %s failure without reporting success',
      async (step) => {
        const error = new Error('Synthetic backend failure');
        if (step === 'listing') Listing.findById.mockRejectedValue(error);
        if (step === 'booking') Booking.findOne.mockRejectedValue(error);
        if (step === 'hold') BookingHold.findOne.mockRejectedValue(error);
        if (step === 'payment')
          client.execute.mockRejectedValue(Object.assign(error, { statusCode: 503 }));
        if (step === 'hold write') BookingHold.findOneAndUpdate.mockRejectedValue(error);
        await pay();
        expect(res.status).toHaveBeenCalledTimes(1);
        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.json).toHaveBeenCalledWith({
          error: 'Failed to create payment order',
          details: 'Internal server error',
        });
        if (step !== 'hold write') expect(BookingHold.findOneAndUpdate).not.toHaveBeenCalled();
        if (!['payment', 'hold write'].includes(step))
          expect(client.execute).not.toHaveBeenCalled();
      },
    );

    it('includes diagnostic error details only in development for server failures', async () => {
      process.env.NODE_ENV = 'development';
      Listing.findById.mockRejectedValue(new Error('Synthetic diagnostic detail'));
      await pay();
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Failed to create payment order',
        details: 'Synthetic diagnostic detail',
      });
    });
  });

  describe('createBooking — early rejection only', () => {
    it.each([
      ['missing payment ID', { paypalOrderId: undefined }],
      ['missing listing', { listingId: undefined }],
      ['invalid listing', { listingId: 'not-an-id' }],
      ['invalid start', { startDate: 'invalid' }],
      ['invalid end', { endDate: 'invalid' }],
    ])('rejects %s before payment lookup', async (_label, overrides) => {
      await book(overrides);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Validation failed',
        details: [expect.any(String)],
      });
      expectNoPaymentOrHold();
      expect(Listing.findById).not.toHaveBeenCalled();
    });

    it('requires an authenticated requestor before looking up payment', async () => {
      await book({ requestor: undefined });
      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Unauthorized - User authentication required',
      });
      expectNoPaymentOrHold();
    });

    it('rejects a past start date before looking up payment', async () => {
      await book({ startDate: '2030-01-09', endDate: '2030-01-15' });
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'Start date must be in the future' });
      expectNoPaymentOrHold();
    });

    it.each([startDate, '2030-01-11T00:00:00.000Z'])(
      'rejects end %s at or before the start',
      async (end) => {
        await book({ endDate: end });
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({ error: 'End date must be after start date' });
        expectNoPaymentOrHold();
      },
    );
  });
});

describe('bookingsController — booking confirmation and notifications', () => {
  const listingId = '507f1f77bcf86cd799439011';
  const userId = '507f191e810c19729de860ea';
  const hostId = '507f191e810c19729de860eb';
  const bookingId = '507f191e810c19729de860ec';
  const startDate = '2030-01-12T00:00:00.000Z';
  const endDate = '2030-01-15T00:00:00.000Z';
  const client = paypal.core.PayPalHttpClient.mock.results[0].value;
  const savedEnv = Object.fromEntries(
    ['NODE_ENV', 'EMAIL_USER', 'EMAIL_PASS'].map((key) => [key, process.env[key]]),
  );
  const queryFor = (value) => {
    const query = {
      populate: jest.fn().mockReturnThis(),
      then: (yes, no) => Promise.resolve(value).then(yes, no),
    };
    return query;
  };
  let Booking;
  let Listing;
  let User;
  let Hold;
  let save;
  let sendMail;
  let notification;
  let payment;
  let res;
  let controller;
  const book = async (overrides = {}) =>
    controller.createBooking(
      {
        body: {
          listingId,
          startDate,
          endDate,
          paypalOrderId: 'TEST-ORDER',
          requestor: { requestorId: userId },
          ...overrides,
        },
      },
      res,
    );
  const expectNoWrite = () => {
    expect(Booking).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(Hold.deleteOne).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
  };
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(new Date('2030-01-10T12:00:00Z'));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    process.env.NODE_ENV = 'test';
    process.env.EMAIL_USER = 'sender@example.test';
    process.env.EMAIL_PASS = 'synthetic-test-only';
    payment = {
      result: {
        status: 'COMPLETED',
        purchase_units: [
          {
            amount: { value: '60.00', currency_code: 'USD' },
            custom_id: `dates|2030-01-12|2030-01-15|${listingId}`,
          },
        ],
      },
    };
    client.execute.mockReset().mockResolvedValue(payment);
    save = jest.fn().mockResolvedValue(undefined);
    Booking = jest.fn().mockImplementation((data) => ({ _id: bookingId, ...data, save }));
    Booking.findOne = jest.fn().mockResolvedValue(null);
    notification = {
      _id: bookingId,
      userId: { email: 'guest@example.test', firstName: 'Test', lastName: 'Guest' },
      listingId: { title: 'Test cabin', createdBy: hostId },
      startDate,
      endDate,
      totalPrice: 60,
    };
    Booking.findById = jest.fn().mockImplementation(() => queryFor(notification));
    Listing = { findById: jest.fn().mockResolvedValue({ title: 'Test cabin', price: 20 }) };
    User = { findById: jest.fn().mockResolvedValue({ email: 'host@example.test' }) };
    Hold = { deleteOne: jest.fn().mockResolvedValue({ deletedCount: 1 }) };
    sendMail = jest.fn().mockResolvedValue({});
    nodemailer.createTransport.mockReset().mockReturnValue({ sendMail });
    controller = createController(Booking, Listing, User, Hold);
    res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    Object.entries(savedEnv).forEach(([key, value]) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
  });

  it.each(['CREATED', 'COMPLETED'])(
    'currently accepts %s and persists the exact confirmed booking',
    async (status) => {
      payment.result.status = status;
      await book();
      expect(client.execute).toHaveBeenCalledTimes(1);
      expect(client.execute.mock.calls[0][0]).toBeInstanceOf(paypal.orders.OrdersGetRequest);
      expect(client.execute.mock.calls[0][0].path).toContain('TEST-ORDER');
      expect(Booking).toHaveBeenCalledWith({
        userId,
        listingId,
        startDate: new Date(startDate),
        endDate: new Date(endDate),
        totalPrice: 60,
        paypalOrderId: 'TEST-ORDER',
        status: 'confirmed',
      });
      expect(save).toHaveBeenCalledTimes(1);
      expect(Hold.deleteOne).toHaveBeenCalledWith({ paypalOrderId: 'TEST-ORDER' });
      expect(save.mock.invocationCallOrder[0]).toBeLessThan(
        Hold.deleteOne.mock.invocationCallOrder[0],
      );
      expect(Hold.deleteOne.mock.invocationCallOrder[0]).toBeLessThan(
        sendMail.mock.invocationCallOrder[0],
      );
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        message: 'Booking created successfully',
        bookingId,
        bookingDetails: {
          listing: 'Test cabin',
          dates: { startDate: new Date(startDate), endDate: new Date(endDate) },
          totalAmount: 60,
          status: 'confirmed',
        },
      });
    },
  );

  it('sends separate guest and host notifications with booking details', async () => {
    await book();
    expect(User.findById).toHaveBeenCalledWith(hostId);
    expect(nodemailer.createTransport).toHaveBeenCalledWith({
      service: 'Gmail',
      auth: { user: 'sender@example.test', pass: 'synthetic-test-only' },
    });
    expect(sendMail).toHaveBeenCalledTimes(2);
    expect(sendMail.mock.calls[0][0]).toEqual({
      from: 'sender@example.test',
      to: 'guest@example.test',
      subject: 'Booking Confirmed: Test cabin',
      html: expect.any(String),
    });
    expect(sendMail.mock.calls[1][0]).toEqual({
      from: 'sender@example.test',
      to: 'host@example.test',
      subject: 'New Booking: Test cabin',
      html: expect.any(String),
    });
    const guestHtml = sendMail.mock.calls[0][0].html;
    const hostHtml = sendMail.mock.calls[1][0].html;
    [guestHtml, hostHtml].forEach((html) => {
      expect(html).toContain(bookingId);
      expect(html).toContain('$60');
      expect(html).toContain(new Date(startDate).toLocaleDateString());
      expect(html).toContain(new Date(endDate).toLocaleDateString());
    });
    expect(hostHtml).toContain('Test Guest');
    expect(hostHtml).toContain('guest@example.test');
  });

  it.each(['APPROVED', 'PAYER_ACTION_REQUIRED', 'VOIDED', undefined])(
    'rejects unsupported PayPal status %s before writing',
    async (status) => {
      payment.result.status = status;
      await book();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: `Payment not completed. Status: ${status}` });
      expect(Listing.findById).not.toHaveBeenCalled();
      expectNoWrite();
    },
  );

  it('rejects a missing listing after payment lookup', async () => {
    Listing.findById.mockResolvedValue(null);
    await book();
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ error: 'Listing not found' });
    expectNoWrite();
  });

  it.each(['59.98', '60.02'])('rejects a mismatched payment amount %s', async (value) => {
    payment.result.purchase_units[0].amount.value = value;
    await book();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      error: 'Payment amount does not match booking amount',
      details: `Paid: $${parseFloat(value)}, Expected: $60`,
    });
    expectNoWrite();
  });

  it('currently accepts a one-cent payment tolerance', async () => {
    payment.result.purchase_units[0].amount.value = '60.01';
    await book();
    expect(res.status).toHaveBeenCalledWith(201);
    expect(Booking).toHaveBeenCalledWith(expect.objectContaining({ totalPrice: 60 }));
  });

  it.each([undefined, '', 'unrelated-session'])(
    'rejects missing or unrelated payment session %s',
    async (customId) => {
      payment.result.purchase_units[0].custom_id = customId;
      await book();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'Invalid payment session' }),
      );
      expectNoWrite();
    },
  );

  it.each(['dates|2030-01-12|2030-01-15', `dates|2030-01-12|2030-01-15|${listingId}|extra`])(
    'rejects corrupted payment metadata %s',
    async (customId) => {
      payment.result.purchase_units[0].custom_id = customId;
      await book();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'Payment session format mismatch' }),
      );
      expectNoWrite();
    },
  );

  it.each([
    ['listing', `dates|2030-01-12|2030-01-15|${hostId}`, 'Listing mismatch'],
    [
      'start',
      `dates|2030-01-13|2030-01-15|${listingId}`,
      'Booking dates do not match payment dates',
    ],
    ['end', `dates|2030-01-12|2030-01-16|${listingId}`, 'Booking dates do not match payment dates'],
  ])('rejects paid %s mismatch without persisting', async (_label, customId, error) => {
    payment.result.purchase_units[0].custom_id = customId;
    await book();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error }));
    expect(Booking.findOne).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it('normalizes offset request dates to UTC before comparing payment dates', async () => {
    await book({ startDate: '2030-01-11T16:00:00-08:00', endDate: '2030-01-14T16:00:00-08:00' });
    expect(res.status).toHaveBeenCalledWith(201);
    expect(Booking).toHaveBeenCalledWith(
      expect.objectContaining({ startDate: new Date(startDate), endDate: new Date(endDate) }),
    );
  });

  it('rejects a booking conflict after validating the payment', async () => {
    Booking.findOne.mockResolvedValue({ _id: 'existing' });
    await book();
    expect(Booking.findOne).toHaveBeenCalledWith({
      listingId,
      startDate: { $lt: new Date(endDate) },
      endDate: { $gt: new Date(startDate) },
      status: { $in: ['pending', 'confirmed'] },
    });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      error: 'Selected dates are unavailable. Please choose different dates.',
    });
    expectNoWrite();
  });

  it('formats Mongoose validation errors and retains the hold on failed save', async () => {
    save.mockRejectedValue(
      Object.assign(new Error('invalid'), {
        name: 'ValidationError',
        errors: {
          price: { message: 'Price cannot be negative' },
          user: { message: 'User is required' },
        },
      }),
    );
    await book();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      error: 'Validation failed',
      details: ['Price cannot be negative', 'User is required'],
    });
    expect(Hold.deleteOne).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('formats a legacy MongoError duplicate key response without releasing the hold', async () => {
    save.mockRejectedValue(
      Object.assign(new Error('duplicate'), { name: 'MongoError', code: 11000 }),
    );
    await book();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Duplicate booking detected' });
    expect(Hold.deleteOne).not.toHaveBeenCalled();
  });

  it.each(['lookup', 'listing', 'conflict', 'save', 'release', 'response population'])(
    'returns a server failure when %s fails',
    async (stage) => {
      const error = new Error('Synthetic booking failure');
      if (stage === 'lookup') client.execute.mockRejectedValue(error);
      if (stage === 'listing') Listing.findById.mockRejectedValue(error);
      if (stage === 'conflict') Booking.findOne.mockRejectedValue(error);
      if (stage === 'save') save.mockRejectedValue(error);
      if (stage === 'release') Hold.deleteOne.mockRejectedValue(error);
      if (stage === 'response population')
        Booking.findById
          .mockImplementationOnce(() => queryFor(notification))
          .mockImplementationOnce(() => {
            throw error;
          });
      await book();
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Failed to create booking',
        details: undefined,
      });
      if (['lookup', 'listing', 'conflict'].includes(stage)) expectNoWrite();
      if (stage === 'save') expect(Hold.deleteOne).not.toHaveBeenCalled();
      if (stage === 'release') {
        expect(save).toHaveBeenCalled();
        expect(sendMail).not.toHaveBeenCalled();
      }
    },
  );

  it('returns booking server diagnostics in development only', async () => {
    process.env.NODE_ENV = 'development';
    client.execute.mockRejectedValue(new Error('Synthetic diagnostic'));
    await book();
    expect(res.json).toHaveBeenCalledWith({
      error: 'Failed to create booking',
      details: 'Synthetic diagnostic',
    });
  });

  it.each([
    'missing booking',
    'missing guest',
    'missing host',
    'missing user config',
    'missing pass config',
  ])('keeps booking success and skips mail for %s', async (caseName) => {
    if (caseName === 'missing booking')
      Booking.findById.mockImplementationOnce(() => queryFor(null));
    if (caseName === 'missing guest') notification.userId = null;
    if (caseName === 'missing host') User.findById.mockResolvedValue(null);
    if (caseName === 'missing user config') delete process.env.EMAIL_USER;
    if (caseName === 'missing pass config') delete process.env.EMAIL_PASS;
    await book();
    expect(res.status).toHaveBeenCalledWith(201);
    expect(save).toHaveBeenCalledTimes(1);
    expect(nodemailer.createTransport).not.toHaveBeenCalled();
  });

  it.each(['host lookup', 'transport creation', 'guest send', 'host send'])(
    'does not undo a booking after notification failure at %s',
    async (stage) => {
      const error = new Error('Synthetic SMTP failure');
      if (stage === 'host lookup') User.findById.mockRejectedValue(error);
      if (stage === 'transport creation')
        nodemailer.createTransport.mockImplementation(() => {
          throw error;
        });
      if (stage === 'guest send') sendMail.mockRejectedValueOnce(error);
      if (stage === 'host send') sendMail.mockResolvedValueOnce({}).mockRejectedValueOnce(error);
      await book();
      expect(res.status).toHaveBeenCalledWith(201);
      expect(save).toHaveBeenCalledTimes(1);
      expect(Hold.deleteOne).toHaveBeenCalledTimes(1);
      expect(console.error).toHaveBeenCalledWith(
        'Email notification error:',
        'Synthetic SMTP failure',
      );
      if (stage === 'guest send') expect(sendMail).toHaveBeenCalledTimes(1);
      if (stage === 'host send') expect(sendMail).toHaveBeenCalledTimes(2);
    },
  );
});
