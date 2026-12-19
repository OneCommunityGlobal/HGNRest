// Real router/controller/permission helper/services/models; only disposable MongoDB is used.
jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../startup/logger', () => ({ logInfo: jest.fn(), logException: jest.fn() }));
jest.mock('nodemailer', () => ({
  createTransport: jest.fn(() => ({
    sendMail: jest.fn(() => {
      throw new Error('Email sending is outside this test');
    }),
  })),
}));

const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const nodemailer = require('nodemailer');
const Email = require('../../models/email');
const EmailBatch = require('../../models/emailBatch');
const Role = require('../../models/role');
const UserProfile = require('../../models/userProfile');
const router = require('../../routes/emailOutboxRouter');

const app = express();
app.use(express.json());
// Requestor fixtures simulate the body populated upstream; global token authentication is not mounted.
app.use(router);
const requestorId = new mongoose.Types.ObjectId();
const emailId = new mongoose.Types.ObjectId();
const listPath = '/email-outbox';
const detailPath = `/email-outbox/${emailId}`;
const actor = (extra = {}) => ({ requestorId: String(requestorId), role: 'Test Sender', ...extra });
const read = (url, requestor = actor()) => request(app).get(url).send({ requestor });
let mongo;

const makeEmail = (extra = {}) =>
  Email.create({
    subject: 'Team update',
    htmlContent: '<p>Fixture only</p>',
    createdBy: requestorId,
    createdAt: new Date('2026-12-01T12:00:00Z'),
    ...extra,
  });
const makeBatch = (parentId, extra = {}) =>
  EmailBatch.create({
    emailId: parentId,
    recipients: [{ email: 'fixture@example.test' }],
    ...extra,
  });
async function setPermissions(frontPermissions = [], removedDefaultPermissions = []) {
  await UserProfile.collection.updateOne(
    { _id: requestorId },
    { $set: { permissions: { frontPermissions, removedDefaultPermissions } } },
  );
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri('email_outbox_controller_tests'), {
    useNewUrlParser: true,
    useUnifiedTopology: true,
  });
});
beforeEach(async () => {
  await Promise.all([
    Email.deleteMany({}),
    EmailBatch.deleteMany({}),
    Role.deleteMany({}),
    UserProfile.collection.deleteMany({}),
  ]);
  await Role.collection.insertOne({ roleName: 'Test Sender', permissions: ['sendEmails'] });
  await UserProfile.collection.insertOne({
    _id: requestorId,
    role: 'Test Sender',
    firstName: 'Test',
    lastName: 'Sender',
    email: 'sender@example.test',
    password: 'fixture-secret',
    permissions: { frontPermissions: [], removedDefaultPermissions: [] },
  });
  await makeEmail({ _id: emailId });
});
afterEach(() => {
  nodemailer.createTransport.mock.results.forEach(({ value }) => {
    if (value) expect(value.sendMail).not.toHaveBeenCalled();
  });
  jest.restoreAllMocks();
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

describe.each([listPath, detailPath])('Email outbox permission checks: %s', (url) => {
  test('rejects a missing requestor', async () => {
    const response = await request(app).get(url);
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ success: false, message: 'Missing requestor' });
  });
  test('allows a default sendEmails permission', async () => {
    const response = await read(url);
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
  });
  test('resolves an omitted role from the stored user profile', async () => {
    const response = await read(url, { requestorId: String(requestorId) });
    expect(response.status).toBe(200);
  });
  test('denies a role without sendEmails permission', async () => {
    await Role.updateOne({ roleName: 'Test Sender' }, { $set: { permissions: ['editProfile'] } });
    const response = await read(url);
    expect(response.status).toBe(403);
    expect(response.body.success).toBe(false);
    expect(response.body).not.toHaveProperty('data');
  });
  test('honors removal of the role default permission', async () => {
    await setPermissions([], ['sendEmails']);
    expect((await read(url)).status).toBe(403);
  });
  test('allows an individually granted permission without a role grant', async () => {
    await Role.updateOne({ roleName: 'Test Sender' }, { $set: { permissions: [] } });
    await setPermissions(['sendEmails']);
    expect((await read(url)).status).toBe(200);
  });
  test('allows an individual grant even when the role default is removed', async () => {
    await setPermissions(['sendEmails'], ['sendEmails']);
    expect((await read(url)).status).toBe(200);
  });
  test('denies an unknown requestor without a supplied role', async () => {
    expect((await read(url, { requestorId: String(new mongoose.Types.ObjectId()) })).status).toBe(
      403,
    );
  });
  test('fails closed when the role query rejects', async () => {
    // Inject only this database boundary failure; real permission helper handles it.
    jest
      .spyOn(Role, 'findOne')
      .mockReturnValueOnce({ exec: () => Promise.reject(new Error('Role DB unavailable')) });
    expect((await read(url)).status).toBe(403);
  });
  test('does not alter email or batch records when read', async () => {
    await makeBatch(emailId, { status: 'PENDING', attempts: 2 });
    const before = JSON.stringify(
      await Promise.all([Email.find().lean(), EmailBatch.find().lean()]),
    );
    expect((await read(url)).status).toBe(200);
    const after = JSON.stringify(
      await Promise.all([Email.find().lean(), EmailBatch.find().lean()]),
    );
    expect(after).toBe(before);
  });
});

describe('Outbox list through real services and MongoDB aggregation', () => {
  test('returns all emails newest first, populates only creator summary and counts recipients/batch statuses', async () => {
    const newest = await makeEmail({
      subject: 'Newest',
      createdAt: new Date('2026-12-03T12:00:00Z'),
    });
    const middle = await makeEmail({
      subject: 'Middle',
      createdAt: new Date('2026-12-02T12:00:00Z'),
    });
    await makeBatch(newest._id, {
      status: 'SENT',
      recipients: [{ email: 'one@example.test' }, { email: 'two@example.test' }],
    });
    await makeBatch(newest._id, { status: 'FAILED' });
    await makeBatch(newest._id, {
      status: 'PENDING',
      recipients: [
        { email: 'a@example.test' },
        { email: 'b@example.test' },
        { email: 'c@example.test' },
      ],
    });
    await makeBatch(middle._id, { status: 'SENT' });
    const response = await read(listPath);
    expect(response.status).toBe(200);
    expect(response.body.data.map((email) => email.subject)).toEqual([
      'Newest',
      'Middle',
      'Team update',
    ]);
    expect(response.body.data[0]).toMatchObject({
      _id: String(newest._id),
      totalEmails: 6,
      sentEmails: 1,
      failedEmails: 1,
    });
    expect(response.body.data[1]).toMatchObject({ totalEmails: 1, sentEmails: 1, failedEmails: 0 });
    expect(response.body.data[2]).toMatchObject({ totalEmails: 0, sentEmails: 0, failedEmails: 0 });
    expect(response.body.data[0].createdBy).toEqual({
      _id: String(requestorId),
      firstName: 'Test',
      lastName: 'Sender',
      email: 'sender@example.test',
    });
  });
  test('returns an empty array when no email records exist', async () => {
    await Email.deleteMany({});
    const response = await read(listPath);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, data: [] });
  });
  test.each(['PENDING', 'SENDING', 'SENT', 'PROCESSED', 'FAILED'])(
    'includes an email with status %s',
    async (status) => {
      await Email.updateOne({ _id: emailId }, { $set: { status } });
      const response = await read(listPath);
      expect(response.status).toBe(200);
      expect(response.body.data).toHaveLength(1);
      expect(response.body.data[0].status).toBe(status);
    },
  );
  test('returns null creator summary for a deleted creator', async () => {
    await Email.updateOne({ _id: emailId }, { $set: { createdBy: new mongoose.Types.ObjectId() } });
    const response = await read(listPath);
    expect(response.status).toBe(200);
    expect(response.body.data[0].createdBy).toBeNull();
  });
  test('maps an email-list database failure to 500', async () => {
    jest.spyOn(Email, 'find').mockImplementationOnce(() => {
      throw new Error('Email query failed');
    });
    const response = await read(listPath);
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ success: false, message: 'Email query failed' });
  });
});

describe('Outbox details through real services and MongoDB', () => {
  test('returns only the selected email batches oldest first with delivery metadata', async () => {
    const other = await makeEmail({ subject: 'Unrelated' });
    await makeBatch(other._id);
    const later = await makeBatch(emailId, {
      status: 'FAILED',
      createdAt: new Date('2026-12-03'),
      attempts: 3,
      lastError: 'Fixture failure',
      errorCode: 'E_TEST',
    });
    const earlier = await makeBatch(emailId, {
      status: 'SENT',
      createdAt: new Date('2026-12-02'),
      attempts: 1,
      sendResponse: { messageId: 'fixture-message' },
      emailType: 'TO',
    });
    const response = await read(detailPath);
    expect(response.status).toBe(200);
    expect(response.body.data.email).toMatchObject({
      _id: String(emailId),
      subject: 'Team update',
    });
    expect(response.body.data.batches.map((batch) => batch._id)).toEqual([
      String(earlier._id),
      String(later._id),
    ]);
    expect(response.body.data.batches[0]).toMatchObject({
      emailId: String(emailId),
      status: 'SENT',
      attempts: 1,
      emailType: 'TO',
      sendResponse: { messageId: 'fixture-message' },
      recipients: [{ email: 'fixture@example.test' }],
    });
    expect(response.body.data.batches[0].sentAt).toBe(earlier.sentAt.toISOString());
    expect(response.body.data.batches[1]).toMatchObject({
      status: 'FAILED',
      attempts: 3,
      lastError: 'Fixture failure',
      errorCode: 'E_TEST',
      sendResponse: null,
    });
    expect(response.body.data.batches[1].failedAt).toBe(later.failedAt.toISOString());
    expect(response.body.data.email.createdBy).not.toHaveProperty('password');
  });
  test('returns an empty batch list for an email without batches', async () => {
    const response = await read(detailPath);
    expect(response.status).toBe(200);
    expect(response.body.data.batches).toEqual([]);
  });
  test.each(['not-an-id', '123', 'zzzzzzzzzzzzzzzzzzzzzzzz'])(
    'returns 400 for invalid email ID %s',
    async (id) => {
      const response = await read(`/email-outbox/${id}`);
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ success: false, message: 'Valid email ID is required' });
    },
  );
  test('returns 404 for a valid nonexistent email ID', async () => {
    const missingId = String(new mongoose.Types.ObjectId());
    const response = await read(`/email-outbox/${missingId}`);
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ success: false, message: `Email ${missingId} not found` });
  });
  test('checks authorization before disclosing invalid or missing email IDs', async () => {
    await setPermissions([], ['sendEmails']);
    expect((await read('/email-outbox/not-an-id')).status).toBe(403);
    expect((await read(`/email-outbox/${new mongoose.Types.ObjectId()}`)).status).toBe(403);
  });
  test('maps a detail database query failure to 500', async () => {
    jest.spyOn(Email, 'findById').mockImplementationOnce(() => {
      throw new Error('Detail query failed');
    });
    const response = await read(detailPath);
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ success: false, message: 'Detail query failed' });
  });
});
