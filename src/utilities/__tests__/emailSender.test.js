const crypto = require('crypto');

const mockSendMail = jest.fn();
const mockCreateTransport = jest.fn();
const mockGetAccessToken = jest.fn();
const mockSetCredentials = jest.fn();
const mockOAuth2 = jest.fn();
const mockHistoryUpdate = jest.fn();
const mockThreadUpdate = jest.fn();
const mockThreadFindOne = jest.fn();
const mockThreadLean = jest.fn();
const mockLogInfo = jest.fn();
const mockLogException = jest.fn();

jest.mock('nodemailer', () => ({
  createTransport: mockCreateTransport,
}));

jest.mock('googleapis', () => ({
  google: {
    auth: {
      OAuth2: mockOAuth2,
    },
  },
}));

jest.mock('../../models/emailHistory', () => ({
  findOneAndUpdate: mockHistoryUpdate,
}));

jest.mock('../../models/emailThread', () => ({
  findOneAndUpdate: mockThreadUpdate,
  findOne: mockThreadFindOne,
}));

jest.mock('../../startup/logger', () => ({
  logInfo: mockLogInfo,
  logException: mockLogException,
}));

const ORIGINAL_ENV = process.env;

const NOW = new Date('2026-12-19T12:00:00.000Z');
const RECIPIENT = 'recipient@example.com';
const SUBJECT = 'Test email';
const MESSAGE = '<p>Test message</p>';
const ROOT_ID = '<thread-root@example.com>';

const MAIL_RESULT = {
  messageId: '<sent@example.com>',
  response: '250 OK',
};

const BLUE_SQUARE_OPTIONS = {
  type: 'blue_square_assignment',
  recipientUserId: '507f1f77bcf86cd799439011',
  weekStart: '2026-12-14',
};

const EMAIL_ENV_KEYS = [
  'REACT_APP_EMAIL',
  'REACT_APP_EMAIL_FROM_NAME',
  'REACT_APP_EMAIL_CLIENT_ID',
  'REACT_APP_EMAIL_CLIENT_SECRET',
  'REACT_APP_EMAIL_CLIENT_REDIRECT_URI',
  'REACT_APP_EMAIL_REFRESH_TOKEN',
  'SMTPUser',
  'SMTPPass',
  'SMTPDomain',
  'SMTPPort',
  'sendEmail',
];

const OAUTH_ENV = {
  REACT_APP_EMAIL: 'sender@example.com',
  REACT_APP_EMAIL_CLIENT_ID: 'test-client-id',
  REACT_APP_EMAIL_CLIENT_SECRET: 'test-client-secret',
  REACT_APP_EMAIL_CLIENT_REDIRECT_URI: 'https://example.com/oauth',
  REACT_APP_EMAIL_REFRESH_TOKEN: 'test-refresh-token',
};

const SMTP_ENV = {
  SMTPUser: 'smtp@example.com',
  SMTPPass: 'test-password',
  SMTPDomain: 'smtp.example.com',
};

let emailSender;

const loadSender = (overrides = {}, transport = 'oauth') => {
  jest.resetModules();

  process.env = { ...ORIGINAL_ENV };

  EMAIL_ENV_KEYS.forEach((key) => {
    delete process.env[key];
  });

  process.env.NODE_ENV = 'production';
  process.env.sendEmail = 'true';

  if (transport === 'oauth' || transport === 'both') {
    Object.assign(process.env, OAUTH_ENV);
  }

  if (transport === 'smtp' || transport === 'both') {
    Object.assign(process.env, SMTP_ENV);
  }

  Object.entries(overrides).forEach(([key, value]) => {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  });

  emailSender = require('../emailSender');
  return emailSender;
};

const send = ({
  recipients = RECIPIENT,
  subject = SUBJECT,
  message = MESSAGE,
  attachments = null,
  cc = null,
  replyTo = null,
  bcc = null,
  opts = {},
} = {}) => emailSender(recipients, subject, message, attachments, cc, replyTo, bcc, opts);

const completeQueue = async (promise) => {
  // Attach rejection handling before advancing timers.
  const outcome = promise.then(
    (value) => ({ value }),
    (error) => ({ error }),
  );

  await jest.runAllTimersAsync();

  const result = await outcome;

  if (result.error) {
    throw result.error;
  }

  return result.value;
};

const lastMail = () => {
  const { calls } = mockSendMail.mock;
  return calls[calls.length - 1][0];
};

const makeRecipients = (count) =>
  Array.from({ length: count }, (_, index) => `user${index + 1}@example.com`);

beforeEach(() => {
  jest.resetAllMocks();
  jest.useFakeTimers({ now: NOW });

  jest.spyOn(console, 'error').mockImplementation(() => {});

  mockSendMail.mockResolvedValue(MAIL_RESULT);

  mockCreateTransport.mockReturnValue({
    sendMail: mockSendMail,
  });

  mockOAuth2.mockImplementation(() => ({
    getAccessToken: mockGetAccessToken,
    setCredentials: mockSetCredentials,
  }));

  mockGetAccessToken.mockResolvedValue({
    token: 'test-access-token',
  });

  mockHistoryUpdate.mockResolvedValue({});

  mockThreadUpdate.mockImplementation(async (query, update) => ({
    value: {
      threadRootMessageId: update.$setOnInsert.threadRootMessageId,
    },
    lastErrorObject: {
      updatedExisting: false,
      upserted: 'new-thread-id',
    },
  }));

  mockThreadFindOne.mockReturnValue({
    lean: mockThreadLean,
  });

  mockThreadLean.mockResolvedValue(null);

  loadSender();
});

afterEach(async () => {
  try {
    await jest.runAllTimersAsync();
  } finally {
    jest.useRealTimers();
    jest.restoreAllMocks();
    process.env = ORIGINAL_ENV;
  }
});

describe('emailSender', () => {
  describe('environment configuration', () => {
    test.each(['development', 'test', 'local'])(
      'disables email sending in %s without explicit opt-in',
      async (environment) => {
        loadSender({
          NODE_ENV: environment,
          sendEmail: undefined,
        });

        await expect(send()).resolves.toBe('EMAIL_SENDING_DISABLED_NON_PROD');

        expect(mockSendMail).not.toHaveBeenCalled();
        expect(mockGetAccessToken).not.toHaveBeenCalled();
      },
    );

    test('disables non-production sending when the flag is false', async () => {
      loadSender({
        NODE_ENV: 'development',
        sendEmail: 'false',
      });

      await expect(send()).resolves.toBe('EMAIL_SENDING_DISABLED_NON_PROD');

      expect(mockSendMail).not.toHaveBeenCalled();
    });

    test('allows explicit non-production email sending', async () => {
      loadSender({
        NODE_ENV: 'development',
        sendEmail: 'true',
      });

      await expect(completeQueue(send())).resolves.toBe('Emails processed successfully');

      expect(mockSendMail).toHaveBeenCalledTimes(1);
    });

    test('handles the sending flag case-insensitively', async () => {
      loadSender({
        NODE_ENV: 'development',
        sendEmail: 'TRUE',
      });

      await completeQueue(send());

      expect(mockSendMail).toHaveBeenCalledTimes(1);
    });

    test.each([undefined, '', 'false', 'FALSE'])(
      'disables production sending with flag %s',
      async (flag) => {
        loadSender({ sendEmail: flag });

        await expect(send()).resolves.toBe('EMAIL_SENDING_DISABLED');

        expect(mockSendMail).not.toHaveBeenCalled();
      },
    );

    test('allows password reset emails with a false sending flag', async () => {
      loadSender({
        NODE_ENV: 'development',
        sendEmail: 'false',
      });

      await expect(completeQueue(send({ opts: { type: 'password_reset' } }))).resolves.toBe(
        'Emails processed successfully',
      );

      expect(mockSendMail).toHaveBeenCalledTimes(1);
    });

    test('disables password reset emails when the sending flag is missing', async () => {
      loadSender({
        NODE_ENV: 'development',
        sendEmail: undefined,
      });

      await expect(send({ opts: { type: 'password_reset' } })).resolves.toBe(
        'EMAIL_SENDING_DISABLED',
      );

      expect(mockSendMail).not.toHaveBeenCalled();
    });
  });

  describe('OAuth and SMTP transport', () => {
    test('initializes Gmail OAuth transport and refresh credentials', () => {
      expect(mockOAuth2).toHaveBeenCalledWith(
        'test-client-id',
        'test-client-secret',
        'https://example.com/oauth',
      );

      expect(mockSetCredentials).toHaveBeenCalledWith({
        refresh_token: 'test-refresh-token',
      });

      expect(mockCreateTransport).toHaveBeenCalledWith({
        service: 'gmail',
        auth: {
          type: 'OAuth2',
          user: 'sender@example.com',
          clientId: 'test-client-id',
          clientSecret: 'test-client-secret',
        },
      });
    });

    test.each([{ token: 'object-access-token' }, 'string-access-token'])(
      'applies OAuth access token %j',
      async (tokenResponse) => {
        mockGetAccessToken.mockResolvedValue(tokenResponse);

        await send({ opts: { priority: 'high' } });

        const token = typeof tokenResponse === 'object' ? tokenResponse.token : tokenResponse;

        expect(lastMail().auth).toEqual({
          type: 'OAuth2',
          user: 'sender@example.com',
          clientId: 'test-client-id',
          clientSecret: 'test-client-secret',
          refreshToken: 'test-refresh-token',
          accessToken: token,
        });
      },
    );

    test.each([null, undefined, {}, { token: '' }, ''])(
      'rejects missing OAuth access token %j',
      async (tokenResponse) => {
        mockGetAccessToken.mockResolvedValue(tokenResponse);

        await expect(send({ opts: { priority: 'high' } })).rejects.toThrow('NO_OAUTH_ACCESS_TOKEN');

        expect(mockSendMail).not.toHaveBeenCalled();
      },
    );

    test('propagates OAuth token retrieval failures', async () => {
      const error = new Error('OAuth unavailable');

      mockGetAccessToken.mockRejectedValue(error);

      await expect(send({ opts: { priority: 'high' } })).rejects.toBe(error);

      expect(mockSendMail).not.toHaveBeenCalled();

      expect(mockLogException).toHaveBeenCalledWith(error, `Error sending email: ${RECIPIENT}`);
    });

    test('uses secure SMTP fallback with the default port', async () => {
      loadSender({}, 'smtp');

      await send({ opts: { priority: 'high' } });

      expect(mockCreateTransport).toHaveBeenLastCalledWith({
        host: 'smtp.example.com',
        port: 465,
        secure: true,
        auth: {
          user: 'smtp@example.com',
          pass: 'test-password',
        },
      });

      expect(mockGetAccessToken).not.toHaveBeenCalled();

      expect(lastMail().from).toEqual({
        name: 'One Community',
        address: 'smtp@example.com',
      });

      expect(lastMail()).not.toHaveProperty('auth');
    });

    test('uses a configured SMTP port and sender name', async () => {
      loadSender(
        {
          SMTPPort: '2465',
          REACT_APP_EMAIL_FROM_NAME: 'Custom Sender',
        },
        'smtp',
      );

      await send({ opts: { priority: 'high' } });

      expect(mockCreateTransport).toHaveBeenLastCalledWith(
        expect.objectContaining({
          port: 2465,
          secure: true,
        }),
      );

      expect(lastMail().from.name).toBe('Custom Sender');
    });

    test('prefers OAuth when both transports are configured', async () => {
      loadSender({}, 'both');
      mockCreateTransport.mockClear();

      await send({ opts: { priority: 'high' } });

      expect(mockGetAccessToken).toHaveBeenCalledTimes(1);
      expect(mockCreateTransport).not.toHaveBeenCalled();
      expect(lastMail().auth.type).toBe('OAuth2');
    });

    test('rejects when no email transport is configured', async () => {
      loadSender({}, 'none');

      await expect(send({ opts: { priority: 'high' } })).rejects.toThrow(
        'NO_EMAIL_TRANSPORT_CONFIGURED',
      );

      expect(mockSendMail).not.toHaveBeenCalled();
    });

    test('falls back to SMTP when OAuth configuration is incomplete', async () => {
      loadSender({ REACT_APP_EMAIL_REFRESH_TOKEN: undefined }, 'both');

      await send({ opts: { priority: 'high' } });

      expect(mockGetAccessToken).not.toHaveBeenCalled();

      expect(mockCreateTransport).toHaveBeenLastCalledWith(
        expect.objectContaining({
          host: 'smtp.example.com',
        }),
      );
    });

    test('rejects incomplete SMTP configuration', async () => {
      loadSender({ SMTPPass: undefined }, 'smtp');

      await expect(send({ opts: { priority: 'high' } })).rejects.toThrow(
        'NO_EMAIL_TRANSPORT_CONFIGURED',
      );

      expect(mockSendMail).not.toHaveBeenCalled();
    });
  });

  describe('high-priority emails', () => {
    test('sends a high-priority email immediately', async () => {
      await expect(send({ opts: { priority: 'high' } })).resolves.toEqual(MAIL_RESULT);

      expect(mockSendMail).toHaveBeenCalledTimes(1);

      expect(lastMail()).toEqual(
        expect.objectContaining({
          to: RECIPIENT,
          subject: SUBJECT,
          html: MESSAGE,
          bcc: '',
          headers: {
            'X-Email-Priority': 'high',
          },
        }),
      );

      expect(mockHistoryUpdate).not.toHaveBeenCalled();
      expect(mockThreadUpdate).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);
    });

    test('preserves recipients, attachments and custom headers', async () => {
      const recipients = makeRecipients(3);
      const attachments = [{ filename: 'report.txt', content: 'Report' }];
      const cc = ['cc@example.com'];
      const bcc = ['bcc1@example.com', 'bcc2@example.com'];

      await send({
        recipients,
        attachments,
        cc,
        bcc,
        replyTo: 'reply@example.com',
        opts: {
          priority: 'high',
          headers: {
            'X-Custom-Header': 'custom-value',
          },
        },
      });

      expect(lastMail()).toEqual(
        expect.objectContaining({
          to: recipients.join(','),
          attachments,
          cc,
          bcc: bcc.join(','),
          replyTo: 'reply@example.com',
          headers: {
            'X-Email-Priority': 'high',
            'X-Custom-Header': 'custom-value',
          },
        }),
      );
    });

    test('bypasses batching for high-priority emails', async () => {
      const recipients = makeRecipients(101);

      await send({
        recipients,
        opts: { priority: 'high' },
      });

      expect(mockSendMail).toHaveBeenCalledTimes(1);
      expect(lastMail().to).toBe(recipients.join(','));
    });

    test('propagates delivery failures without retrying', async () => {
      const error = new Error('Delivery failed');

      mockSendMail.mockRejectedValue(error);

      await expect(send({ opts: { priority: 'high' } })).rejects.toBe(error);

      expect(mockSendMail).toHaveBeenCalledTimes(1);
    });

    test('handles an undefined transport response', async () => {
      mockSendMail.mockResolvedValue(undefined);

      await expect(send({ opts: { priority: 'high' } })).resolves.toBeUndefined();

      expect(mockLogInfo).toHaveBeenCalledWith(
        '[sendEmail] sent messageId=undefined response=undefined',
      );
    });
  });

  describe('batching and queue processing', () => {
    test('queues a single recipient and preserves email fields', async () => {
      const attachments = [{ filename: 'report.csv' }];
      const cc = ['cc@example.com'];
      const bcc = ['bcc@example.com'];

      const promise = send({
        attachments,
        cc,
        bcc,
        replyTo: 'reply@example.com',
      });

      expect(mockSendMail).not.toHaveBeenCalled();

      await expect(completeQueue(promise)).resolves.toBe('Emails processed successfully');

      expect(lastMail()).toEqual(
        expect.objectContaining({
          to: RECIPIENT,
          subject: SUBJECT,
          html: MESSAGE,
          attachments,
          cc,
          bcc: 'bcc@example.com',
          replyTo: 'reply@example.com',
          inReplyTo: null,
          references: '',
          meta: {
            type: 'general',
            threadKey: null,
            recipientUserId: null,
            weekStart: null,
            threadRootMessageId: null,
          },
        }),
      );

      expect(lastMail().headers['Message-ID']).toBe(lastMail().messageId);

      expect(mockHistoryUpdate).not.toHaveBeenCalled();
    });

    test.each([
      [1, [1]],
      [49, [49]],
      [50, [50]],
      [51, [50, 1]],
      [100, [50, 50]],
      [101, [50, 50, 1]],
      [151, [50, 50, 50, 1]],
    ])('splits %i recipients into the expected batches', async (count, sizes) => {
      const recipients = makeRecipients(count);

      await completeQueue(send({ recipients }));

      const batches = mockSendMail.mock.calls.map(([mail]) => mail.to.split(','));

      expect(batches.map((batch) => batch.length)).toEqual(sizes);

      expect(batches.flat()).toEqual(recipients);

      const messageIds = mockSendMail.mock.calls.map(([mail]) => mail.messageId);

      expect(new Set(messageIds).size).toBe(sizes.length);
    });

    test('handles an empty recipient array without sending', async () => {
      await expect(completeQueue(send({ recipients: [] }))).resolves.toBe(
        'Emails processed successfully',
      );

      expect(mockSendMail).not.toHaveBeenCalled();
    });

    test('processes concurrent emailSender calls', async () => {
      const first = send({ subject: 'First email' });
      const second = send({ subject: 'Second email' });

      await expect(completeQueue(Promise.all([first, second]))).resolves.toEqual([
        'Emails processed successfully',
        'Emails processed successfully',
      ]);

      expect(mockSendMail).toHaveBeenCalledTimes(2);

      expect(mockSendMail.mock.calls.map(([mail]) => mail.subject)).toEqual([
        'First email',
        'Second email',
      ]);
    });

    test('limits concurrent workers to three and applies rate limiting', async () => {
      const pending = [];

      mockSendMail.mockImplementation(
        () =>
          new Promise((resolve) => {
            pending.push(resolve);
          }),
      );

      const promise = send({
        recipients: makeRecipients(151),
      });

      await jest.advanceTimersByTimeAsync(0);

      expect(mockSendMail).toHaveBeenCalledTimes(3);

      pending.slice(0, 3).forEach((resolve) => {
        resolve(MAIL_RESULT);
      });

      await jest.advanceTimersByTimeAsync(999);

      expect(mockSendMail).toHaveBeenCalledTimes(3);

      await jest.advanceTimersByTimeAsync(1);

      expect(mockSendMail).toHaveBeenCalledTimes(4);

      pending[3](MAIL_RESULT);

      await expect(completeQueue(promise)).resolves.toBe('Emails processed successfully');
    });

    test('processes new emails after the previous queue drains', async () => {
      await completeQueue(send({ subject: 'First queue' }));
      await completeQueue(send({ subject: 'Second queue' }));

      expect(mockSendMail).toHaveBeenCalledTimes(2);
      expect(lastMail().subject).toBe('Second queue');
    });
  });

  describe('message ID generation', () => {
    test('generates a UUID message ID using the sender domain', async () => {
      await completeQueue(send());

      expect(lastMail().messageId).toMatch(/^<[0-9a-f-]{36}@example\.com>$/i);
    });

    test('uses the default domain when the sender has no domain', async () => {
      loadSender({
        REACT_APP_EMAIL: 'sender-without-domain',
      });

      await completeQueue(send());

      expect(lastMail().messageId).toMatch(/@onecommunityglobal\.org>$/);
    });

    test('uses random bytes when randomUUID is unavailable', async () => {
      const originalUUID = crypto.randomUUID;

      try {
        crypto.randomUUID = undefined;

        await completeQueue(send());

        expect(lastMail().messageId).toMatch(/^<\d+-[0-9a-f]{16}@example\.com>$/);
      } finally {
        crypto.randomUUID = originalUUID;
      }
    });
  });

  describe('retry handling', () => {
    test('retries a failed delivery after one second', async () => {
      mockSendMail.mockRejectedValueOnce(new Error('Temporary failure'));

      const promise = send();

      await jest.advanceTimersByTimeAsync(0);
      expect(mockSendMail).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(999);
      expect(mockSendMail).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(1);
      expect(mockSendMail).toHaveBeenCalledTimes(2);

      await expect(completeQueue(promise)).resolves.toBe('Emails processed successfully');
    });

    test('uses incremental backoff before the third attempt', async () => {
      mockSendMail
        .mockRejectedValueOnce(new Error('First failure'))
        .mockRejectedValueOnce(new Error('Second failure'));

      const promise = send();

      await jest.advanceTimersByTimeAsync(0);
      expect(mockSendMail).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(1000);
      expect(mockSendMail).toHaveBeenCalledTimes(2);

      await jest.advanceTimersByTimeAsync(1999);
      expect(mockSendMail).toHaveBeenCalledTimes(2);

      await jest.advanceTimersByTimeAsync(1);
      expect(mockSendMail).toHaveBeenCalledTimes(3);

      await expect(completeQueue(promise)).resolves.toBe('Emails processed successfully');
    });

    test('rejects after exactly three failed attempts', async () => {
      mockSendMail.mockRejectedValue(new Error('Persistent delivery failure'));

      await expect(completeQueue(send())).rejects.toThrow('Email failed to send after retries');

      expect(mockSendMail).toHaveBeenCalledTimes(3);
      expect(mockHistoryUpdate).not.toHaveBeenCalled();

      expect(mockLogException).toHaveBeenCalledWith(
        expect.any(Error),
        `Batch to ${RECIPIENT} attempt 3`,
      );
    });

    test('preserves the message ID across delivery retries', async () => {
      mockSendMail
        .mockRejectedValueOnce(new Error('First failure'))
        .mockRejectedValueOnce(new Error('Second failure'));

      await completeQueue(send());

      const ids = mockSendMail.mock.calls.map(([mail]) => mail.messageId);

      expect(ids).toHaveLength(3);
      expect(new Set(ids).size).toBe(1);
    });

    test('continues processing after an exhausted retry sequence', async () => {
      mockSendMail.mockRejectedValue(new Error('Failure'));

      await expect(completeQueue(send())).rejects.toThrow('Email failed to send after retries');

      mockSendMail.mockResolvedValue(MAIL_RESULT);

      await expect(completeQueue(send())).resolves.toBe('Emails processed successfully');

      expect(mockSendMail).toHaveBeenCalledTimes(4);
    });
  });

  describe('email threading', () => {
    test('creates an explicitly specified thread root', async () => {
      await completeQueue(
        send({
          opts: {
            threadKey: 'custom-thread-key',
          },
        }),
      );

      const mail = lastMail();

      expect(mockThreadUpdate).toHaveBeenCalledWith(
        { threadKey: 'custom-thread-key' },
        {
          $setOnInsert: {
            threadRootMessageId: mail.messageId,
            weekStart: '',
            emailType: 'general',
            recipientUserId: null,
            createdAt: expect.any(Date),
            createdBy: 'system',
          },
        },
        { upsert: true, new: true, rawResult: true },
      );

      expect(mail.meta.threadRootMessageId).toBe(mail.messageId);
      expect(mail.inReplyTo).toBeNull();
      expect(mail.references).toBe('');
      expect(mail.headers).not.toHaveProperty('In-Reply-To');
    });

    test('computes a thread key from recipient and week metadata', async () => {
      await completeQueue(send({ opts: BLUE_SQUARE_OPTIONS }));

      const expectedKey = `blue_square_assignment:${BLUE_SQUARE_OPTIONS.recipientUserId}:${BLUE_SQUARE_OPTIONS.weekStart}`;

      expect(mockThreadUpdate).toHaveBeenCalledWith(
        { threadKey: expectedKey },
        {
          $setOnInsert: expect.objectContaining({
            recipientUserId: BLUE_SQUARE_OPTIONS.recipientUserId,
            weekStart: BLUE_SQUARE_OPTIONS.weekStart,
            emailType: 'blue_square_assignment',
          }),
        },
        { upsert: true, new: true, rawResult: true },
      );

      expect(lastMail().meta.threadKey).toBe(expectedKey);
    });

    test('does not compute a thread key from incomplete metadata', async () => {
      await completeQueue(
        send({
          opts: {
            recipientUserId: BLUE_SQUARE_OPTIONS.recipientUserId,
          },
        }),
      );

      expect(mockThreadUpdate).not.toHaveBeenCalled();
      expect(lastMail().meta.threadKey).toBeNull();
    });

    test('recognizes an inserted thread using updatedExisting false', async () => {
      mockThreadUpdate.mockImplementation(async (query, update) => ({
        value: {
          threadRootMessageId: update.$setOnInsert.threadRootMessageId,
        },
        lastErrorObject: {
          updatedExisting: false,
        },
      }));

      await completeQueue(send({ opts: { threadKey: 'new-thread' } }));

      expect(lastMail().inReplyTo).toBeNull();
      expect(lastMail().meta.threadRootMessageId).toBe(lastMail().messageId);
    });

    test('attaches reply headers to an existing thread', async () => {
      mockThreadUpdate.mockResolvedValue({
        value: {
          threadRootMessageId: ROOT_ID,
        },
        lastErrorObject: {
          updatedExisting: true,
        },
      });

      await completeQueue(send({ opts: { threadKey: 'existing-thread' } }));

      const mail = lastMail();

      expect(mail.messageId).not.toBe(ROOT_ID);
      expect(mail.inReplyTo).toBe(ROOT_ID);
      expect(mail.references).toBe(ROOT_ID);

      expect(mail.headers).toEqual({
        'Message-ID': mail.messageId,
        'In-Reply-To': ROOT_ID,
        References: ROOT_ID,
      });

      expect(mail.meta.threadRootMessageId).toBe(ROOT_ID);
    });

    test('handles a thread response without lastErrorObject', async () => {
      mockThreadUpdate.mockResolvedValue({
        value: {
          threadRootMessageId: ROOT_ID,
        },
      });

      await completeQueue(send({ opts: { threadKey: 'existing-thread' } }));

      expect(lastMail().inReplyTo).toBe(ROOT_ID);
    });

    test('recovers from an upsert failure using the existing thread', async () => {
      const error = new Error('Duplicate thread key');

      mockThreadUpdate.mockRejectedValue(error);

      mockThreadLean.mockResolvedValue({
        threadRootMessageId: ROOT_ID,
      });

      await completeQueue(send({ opts: { threadKey: 'duplicate-thread' } }));

      expect(mockThreadFindOne).toHaveBeenCalledWith({
        threadKey: 'duplicate-thread',
      });

      expect(mockThreadLean).toHaveBeenCalledTimes(1);
      expect(lastMail().inReplyTo).toBe(ROOT_ID);
      expect(lastMail().references).toBe(ROOT_ID);

      expect(mockLogException).toHaveBeenCalledWith(
        error,
        'EmailThread upsert failed for threadKey=duplicate-thread',
      );
    });

    test('falls back to a non-threaded email when no thread exists', async () => {
      mockThreadUpdate.mockRejectedValue(new Error('Thread upsert failed'));

      mockThreadLean.mockResolvedValue(null);

      await completeQueue(send({ opts: { threadKey: 'missing-thread' } }));

      expect(lastMail().inReplyTo).toBeNull();
      expect(lastMail().references).toBe('');
      expect(lastMail().meta.threadRootMessageId).toBeNull();
    });

    test('rejects when thread upsert and fallback lookup both fail', async () => {
      const lookupError = new Error('Thread lookup failed');

      mockThreadUpdate.mockRejectedValue(new Error('Thread upsert failed'));

      mockThreadLean.mockRejectedValue(lookupError);

      await expect(completeQueue(send({ opts: { threadKey: 'failed-thread' } }))).rejects.toBe(
        lookupError,
      );

      expect(mockSendMail).not.toHaveBeenCalled();
    });
  });

  describe('Blue Square email history', () => {
    test('records successful delivery and threading metadata', async () => {
      const recipients = makeRecipients(2);
      const cc = ['cc1@example.com', 'cc2@example.com'];
      const bcc = ['bcc1@example.com', 'bcc2@example.com'];

      await completeQueue(
        send({
          recipients,
          cc,
          bcc,
          opts: BLUE_SQUARE_OPTIONS,
        }),
      );

      const mail = lastMail();

      expect(mockHistoryUpdate).toHaveBeenCalledWith(
        { uniqueKey: mail.messageId },
        {
          $set: {
            to: recipients,
            cc,
            bcc,
            subject: SUBJECT,
            message: MESSAGE,
            status: 'SENT',
            messageId: mail.messageId,
            threadRootMessageId: mail.messageId,
            references: [],
            recipientUserId: BLUE_SQUARE_OPTIONS.recipientUserId,
            weekStart: BLUE_SQUARE_OPTIONS.weekStart,
            emailType: 'blue_square_assignment',
            sentAt: expect.any(Date),
            updatedAt: expect.any(Date),
          },
          $inc: { attempts: 1 },
        },
        { upsert: true, new: true },
      );
    });

    test('normalizes comma-separated CC values and missing BCC', async () => {
      await completeQueue(
        send({
          cc: 'cc1@example.com,cc2@example.com',
          opts: { type: 'blue_square_assignment' },
        }),
      );

      expect(mockHistoryUpdate).toHaveBeenCalledWith(
        expect.any(Object),
        {
          $set: expect.objectContaining({
            cc: ['cc1@example.com', 'cc2@example.com'],
            bcc: [],
            recipientUserId: null,
            weekStart: null,
            threadRootMessageId: null,
            references: [],
          }),
          $inc: { attempts: 1 },
        },
        expect.any(Object),
      );
    });

    test('records references for a reply to an existing thread', async () => {
      mockThreadUpdate.mockResolvedValue({
        value: {
          threadRootMessageId: ROOT_ID,
        },
        lastErrorObject: {
          updatedExisting: true,
        },
      });

      await completeQueue(send({ opts: BLUE_SQUARE_OPTIONS }));

      expect(mockHistoryUpdate).toHaveBeenCalledWith(
        expect.any(Object),
        {
          $set: expect.objectContaining({
            status: 'SENT',
            threadRootMessageId: ROOT_ID,
            references: [ROOT_ID],
          }),
          $inc: { attempts: 1 },
        },
        expect.any(Object),
      );
    });

    test('records failed delivery after retry exhaustion', async () => {
      mockSendMail.mockRejectedValue(new Error('Delivery unavailable'));

      await expect(
        completeQueue(
          send({
            opts: BLUE_SQUARE_OPTIONS,
            cc: ['cc@example.com'],
            bcc: ['bcc@example.com'],
          }),
        ),
      ).rejects.toThrow('Email failed to send after retries');

      expect(mockSendMail).toHaveBeenCalledTimes(3);
      expect(mockHistoryUpdate).toHaveBeenCalledTimes(1);

      expect(mockHistoryUpdate).toHaveBeenCalledWith(
        { uniqueKey: lastMail().messageId },
        {
          $set: {
            to: [RECIPIENT],
            cc: ['cc@example.com'],
            bcc: ['bcc@example.com'],
            subject: SUBJECT,
            message: MESSAGE,
            status: 'FAILED',
            messageId: lastMail().messageId,
            threadRootMessageId: lastMail().messageId,
            references: [],
            recipientUserId: BLUE_SQUARE_OPTIONS.recipientUserId,
            weekStart: BLUE_SQUARE_OPTIONS.weekStart,
            emailType: 'blue_square_assignment',
            updatedAt: expect.any(Date),
          },
          $inc: { attempts: 1 },
        },
        { upsert: true, new: true },
      );
    });

    test('records missing optional metadata on failed delivery', async () => {
      mockSendMail.mockRejectedValue(new Error('Failure'));

      await expect(
        completeQueue(
          send({
            opts: { type: 'blue_square_assignment' },
          }),
        ),
      ).rejects.toThrow('Email failed to send after retries');

      expect(mockHistoryUpdate).toHaveBeenCalledWith(
        expect.any(Object),
        {
          $set: expect.objectContaining({
            status: 'FAILED',
            cc: [],
            bcc: [],
            threadRootMessageId: null,
            recipientUserId: null,
            weekStart: null,
          }),
          $inc: { attempts: 1 },
        },
        expect.any(Object),
      );
    });

    test('propagates a failed history database write after retry exhaustion', async () => {
      const historyError = new Error('History database unavailable');

      mockSendMail.mockRejectedValue(new Error('Delivery failed'));

      mockHistoryUpdate.mockRejectedValue(historyError);

      await expect(completeQueue(send({ opts: BLUE_SQUARE_OPTIONS }))).rejects.toBe(historyError);

      expect(mockSendMail).toHaveBeenCalledTimes(3);
    });

    test('retries when successful delivery history cannot be saved', async () => {
      mockHistoryUpdate.mockRejectedValueOnce(new Error('History write failed'));

      await expect(completeQueue(send({ opts: BLUE_SQUARE_OPTIONS }))).resolves.toBe(
        'Emails processed successfully',
      );

      expect(mockSendMail).toHaveBeenCalledTimes(2);
      expect(mockHistoryUpdate).toHaveBeenCalledTimes(2);
    });

    test.each(['general', 'weekly_summary', 'password_reset'])(
      'does not create Blue Square history for %s emails',
      async (type) => {
        await completeQueue(send({ opts: { type } }));

        expect(mockSendMail).toHaveBeenCalledTimes(1);
        expect(mockHistoryUpdate).not.toHaveBeenCalled();
      },
    );

    test('uses different history keys for different batches', async () => {
      await completeQueue(
        send({
          recipients: makeRecipients(51),
          opts: { type: 'blue_square_assignment' },
        }),
      );

      expect(mockHistoryUpdate).toHaveBeenCalledTimes(2);

      const keys = mockHistoryUpdate.mock.calls.map(([query]) => query.uniqueKey);

      expect(new Set(keys).size).toBe(2);
    });
  });

  describe('sendSummaryNotification', () => {
    test('sends the unread messages summary with the expected HTML', async () => {
      const summary = '<li>Three unread messages</li>';

      await expect(
        emailSender.sendSummaryNotification(RECIPIENT, summary),
      ).resolves.toBeUndefined();

      expect(mockSendMail).toHaveBeenCalledTimes(1);

      expect(lastMail()).toEqual(
        expect.objectContaining({
          from: {
            name: 'One Community',
            address: 'sender@example.com',
          },
          to: RECIPIENT,
          subject: 'Unread Messages Summary',
          html: expect.stringContaining(summary),
        }),
      );

      expect(lastMail().html).toContain('You have unread messages today');

      expect(lastMail().html).toContain('Built for the Highest Good of All');

      expect(mockHistoryUpdate).not.toHaveBeenCalled();
    });

    test('supports SMTP summary delivery', async () => {
      loadSender({}, 'smtp');

      await emailSender.sendSummaryNotification(RECIPIENT, '<li>New message</li>');

      expect(mockSendMail).toHaveBeenCalledTimes(1);
      expect(mockGetAccessToken).not.toHaveBeenCalled();
      expect(lastMail().from.address).toBe('smtp@example.com');
    });

    test('logs delivery errors without rejecting the caller', async () => {
      const error = new Error('Summary delivery failed');

      mockSendMail.mockRejectedValue(error);

      await expect(
        emailSender.sendSummaryNotification(RECIPIENT, '<li>Unread message</li>'),
      ).resolves.toBeUndefined();

      expect(console.error).toHaveBeenCalledWith(
        `❌ Failed to send summary email to ${RECIPIENT}:`,
        error,
      );

      expect(mockSendMail).toHaveBeenCalledTimes(1);
    });

    test('logs missing transport configuration without throwing', async () => {
      loadSender({}, 'none');

      await expect(
        emailSender.sendSummaryNotification(RECIPIENT, '<li>Unread message</li>'),
      ).resolves.toBeUndefined();

      expect(mockSendMail).not.toHaveBeenCalled();

      expect(console.error).toHaveBeenCalledWith(
        `❌ Failed to send summary email to ${RECIPIENT}:`,
        expect.objectContaining({
          message: 'NO_EMAIL_TRANSPORT_CONFIGURED',
        }),
      );
    });
  });
});
