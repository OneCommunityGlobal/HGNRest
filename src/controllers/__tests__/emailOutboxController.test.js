jest.mock('../../services/announcements/emails/emailService', () => ({ getAllEmails: jest.fn() }));
jest.mock('../../services/announcements/emails/emailBatchService', () => ({
  getEmailWithBatches: jest.fn(),
}));
jest.mock('../../utilities/permissions', () => ({ hasPermission: jest.fn() }));

const EmailService = require('../../services/announcements/emails/emailService');
const EmailBatchService = require('../../services/announcements/emails/emailBatchService');
const { hasPermission } = require('../../utilities/permissions');
const controller = require('../emailOutboxController');

const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn() });
const requestor = { requestorId: 'user-1', role: 'Manager' };
const request = () => ({ body: { requestor }, params: { emailId: 'email-1' } });
const cases = [
  [
    'getEmails',
    EmailService.getAllEmails,
    'You are not authorized to view emails.',
    'Error getting emails',
  ],
  [
    'getEmailDetails',
    EmailBatchService.getEmailWithBatches,
    'You are not authorized to view email details.',
    'Error getting email details',
  ],
];

beforeEach(() => {
  jest.resetAllMocks();
  hasPermission.mockResolvedValue(true);
  EmailService.getAllEmails.mockResolvedValue([]);
  EmailBatchService.getEmailWithBatches.mockResolvedValue({
    email: { _id: 'email-1' },
    batches: [],
  });
});

describe.each(cases)('%s controller', (method, service, deniedMessage, fallbackMessage) => {
  test.each([
    undefined,
    {},
    { body: {} },
    { body: { requestor: {} } },
    { body: { requestor: { requestorId: '' } } },
  ])('rejects missing requestor identity before permission or service access (%j)', async (req) => {
    const res = response();
    await controller[method](req, res);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({ success: false, message: 'Missing requestor' });
    expect(hasPermission).not.toHaveBeenCalled();
    expect(EmailService.getAllEmails).not.toHaveBeenCalled();
    expect(EmailBatchService.getEmailWithBatches).not.toHaveBeenCalled();
  });

  test('checks sendEmails permission with the original requestor and blocks denied access', async () => {
    hasPermission.mockResolvedValue(false);
    const res = response();
    await controller[method](request(), res);
    expect(hasPermission).toHaveBeenCalledTimes(1);
    expect(hasPermission).toHaveBeenCalledWith(requestor, 'sendEmails');
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ success: false, message: deniedMessage });
    expect(service).not.toHaveBeenCalled();
  });

  test('waits for permission resolution before starting the service', async () => {
    let resolvePermission;
    hasPermission.mockReturnValue(
      new Promise((resolve) => {
        resolvePermission = resolve;
      }),
    );
    const res = response();
    const result = controller[method](request(), res);
    expect(service).not.toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
    resolvePermission(true);
    await result;
    expect(service).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test('allows a requestor without a role to be resolved by the permission helper', async () => {
    const req = request();
    req.body.requestor = { requestorId: 'user-1' };
    const res = response();
    await controller[method](req, res);
    expect(hasPermission).toHaveBeenCalledWith(req.body.requestor, 'sendEmails');
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test('maps a rejected permission lookup to an error response and does not read email data', async () => {
    hasPermission.mockRejectedValue(new Error('Permission lookup failed'));
    const res = response();
    await controller[method](request(), res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ success: false, message: 'Permission lookup failed' });
    expect(service).not.toHaveBeenCalled();
  });

  test.each([400, 404, 503])('preserves service status %i and message', async (statusCode) => {
    service.mockRejectedValue(Object.assign(new Error('Read failed'), { statusCode }));
    const res = response();
    await controller[method](request(), res);
    expect(res.status).toHaveBeenCalledWith(statusCode);
    expect(res.json).toHaveBeenCalledWith({ success: false, message: 'Read failed' });
    expect(res.json).toHaveBeenCalledTimes(1);
  });

  test('returns 500 for a service error without an explicit status', async () => {
    service.mockRejectedValue(new Error('Database unavailable'));
    const res = response();
    await controller[method](request(), res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ success: false, message: 'Database unavailable' });
  });

  test('uses its endpoint-specific fallback when an error has no message', async () => {
    service.mockRejectedValue({});
    const res = response();
    await controller[method](request(), res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ success: false, message: fallbackMessage });
  });
});

describe('Outbox response contracts and service arguments', () => {
  test.each(
    [
      [],
      [{ _id: 'email-1', subject: 'Update', totalEmails: 4, sentEmails: 1, failedEmails: 1 }],
    ].map((value) => [value]),
  )('returns the service list without changing records (%j)', async (emails) => {
    EmailService.getAllEmails.mockResolvedValue(emails);
    const req = request();
    req.query = { limit: '1', status: 'SENT', createdBy: 'another-user' };
    const res = response();
    await controller.getEmails(req, res);
    expect(EmailService.getAllEmails).toHaveBeenCalledTimes(1);
    expect(EmailService.getAllEmails).toHaveBeenCalledWith();
    expect(EmailBatchService.getEmailWithBatches).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: emails });
  });

  test.each(
    [
      [],
      [{ _id: 'batch-1', status: 'FAILED', recipients: [{ email: 'fixture@example.test' }] }],
    ].map((value) => [value]),
  )('returns email and batch details using the route emailId (%j)', async (batches) => {
    const data = { email: { _id: 'email-1', subject: 'Announcement' }, batches };
    EmailBatchService.getEmailWithBatches.mockResolvedValue(data);
    const req = request();
    req.body.emailId = 'untrusted-body-id';
    req.query = { emailId: 'untrusted-query-id' };
    const res = response();
    await controller.getEmailDetails(req, res);
    expect(EmailBatchService.getEmailWithBatches).toHaveBeenCalledTimes(1);
    expect(EmailBatchService.getEmailWithBatches).toHaveBeenCalledWith('email-1');
    expect(EmailService.getAllEmails).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, data });
  });
});
