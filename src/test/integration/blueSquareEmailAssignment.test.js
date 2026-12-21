// Integration tests for BlueSquareEmailAssignmentRouter: real app, auth middleware, permission
// check, controller and Mongoose models, against an in-memory MongoDB. Error status codes are
// covered by the controller unit tests (BlueSquareEmailAssignmentController.spec.js).

// The resend routes reconnect to the database configured in .env and send real emails in the
// background. Replace only those two pieces so the tests stay on the in-memory database.
jest.mock('../../startup/db', () => jest.fn().mockResolvedValue(undefined));
jest.mock('../../helpers/userHelper', () => {
  const actualUserHelper = jest.requireActual('../../helpers/userHelper');
  const emailMocks = {
    emailWeeklySummariesForAllUsers: jest.fn().mockResolvedValue(undefined),
    resendBlueSquareEmailsOnlyForLastWeek: jest.fn().mockResolvedValue(undefined),
  };
  const mockedUserHelper = () => ({ ...actualUserHelper(), ...emailMocks });
  mockedUserHelper.emailMocks = emailMocks;
  return mockedUserHelper;
});

const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');
const jwtPayload = require('../auth/jwt');
const createUser = require('../db/createUser');
const createRole = require('../db/createRole');
const { app } = require('../../app');
const connectDB = require('../../startup/db');
const { emailMocks } = require('../../helpers/userHelper');
const UserProfile = require('../../models/userProfile');
const BlueSquareEmailAssignment = require('../../models/BlueSquareEmailAssignment');

const ADMIN_EMAIL = 'bluesquare.admin@example.com';
const CC_EMAIL = 'cc.person@example.com';

// Lets the work the resend routes queue with setImmediate run
const flushBackgroundWork = () => new Promise(setImmediate);

// createUser always uses the same email, so give each user its own before creating the next
const createUserWith = async (fields) => {
  const user = await createUser();
  await UserProfile.updateOne({ _id: user._id }, fields);
  return UserProfile.findById(user._id);
};

describe('BlueSquareEmailAssignment routes (integration)', () => {
  let mongoServer;
  let adminUser;
  let ccUser;
  let adminToken;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
    await mongoose.connect(mongoServer.getUri());

    await createRole('Administrator', ['resendBlueSquareAndSummaryEmails']);
    adminUser = await createUserWith({ email: ADMIN_EMAIL, role: 'Administrator' });
    ccUser = await createUserWith({
      email: CC_EMAIL,
      role: 'Volunteer',
      firstName: 'Cee',
      lastName: 'Person',
    });
    adminToken = jwtPayload(adminUser);
  });

  afterEach(async () => {
    jest.clearAllMocks();
    await BlueSquareEmailAssignment.deleteMany({});
    await UserProfile.updateMany({}, { $set: { infringementCCList: [] } });
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  describe('blue square email assignments', () => {
    it('POST /api/AssignBlueSquareEmail saves the assignment and returns it with the user', async () => {
      const res = await request(app)
        .post('/api/AssignBlueSquareEmail')
        .set('Authorization', adminToken)
        .send({ email: CC_EMAIL })
        .expect(200);

      expect(res.body.email).toBe(CC_EMAIL);
      expect(res.body.assignedTo._id).toBe(String(ccUser._id));
      expect(res.body.assignedTo.email).toBe(CC_EMAIL);

      const saved = await BlueSquareEmailAssignment.findOne({ email: CC_EMAIL }).lean();
      expect(String(saved.assignedTo)).toBe(String(ccUser._id));
    });

    it('GET /api/AssignBlueSquareEmail lists assignments with their users', async () => {
      await BlueSquareEmailAssignment.create({ email: CC_EMAIL, assignedTo: ccUser._id });

      const res = await request(app)
        .get('/api/AssignBlueSquareEmail')
        .set('Authorization', adminToken)
        .expect(200);

      expect(res.body).toHaveLength(1);
      expect(res.body[0].email).toBe(CC_EMAIL);
      expect(res.body[0].assignedTo.firstName).toBe('Cee');
    });

    it('DELETE /api/AssignBlueSquareEmail/:id removes the assignment', async () => {
      const assignment = await BlueSquareEmailAssignment.create({
        email: CC_EMAIL,
        assignedTo: ccUser._id,
      });

      const res = await request(app)
        .delete(`/api/AssignBlueSquareEmail/${assignment._id}`)
        .set('Authorization', adminToken)
        .expect(200);

      expect(res.body).toEqual({ id: String(assignment._id) });
      expect(await BlueSquareEmailAssignment.countDocuments()).toBe(0);
    });
  });

  describe('infringement CC list', () => {
    it('POST /api/assignCCEmail/:userId adds the CC to the user profile', async () => {
      const res = await request(app)
        .post(`/api/assignCCEmail/${adminUser._id}`)
        .set('Authorization', adminToken)
        .send({
          email: 'CC.Person@Example.com',
          firstName: 'Cee',
          lastName: 'Person',
          role: 'Manager',
        })
        .expect(200);

      expect(res.body.message).toBe('CC added');

      const { infringementCCList } = await UserProfile.findById(adminUser._id).lean();
      expect(infringementCCList).toHaveLength(1);
      expect(infringementCCList[0]).toMatchObject({
        email: CC_EMAIL, // stored email, not the casing that was sent
        firstName: 'Cee',
        lastName: 'Person',
        role: 'Manager',
      });
      expect(String(infringementCCList[0].assignedTo)).toBe(String(ccUser._id));
    });

    it('DELETE /api/removeCCEmail/:userId/:email removes the CC from the user profile', async () => {
      await UserProfile.updateOne(
        { _id: adminUser._id },
        {
          $push: {
            infringementCCList: {
              email: CC_EMAIL,
              firstName: 'Cee',
              lastName: 'Person',
              assignedTo: ccUser._id,
            },
          },
        },
      );

      const res = await request(app)
        .delete(
          `/api/removeCCEmail/${adminUser._id}/${encodeURIComponent('CC.Person@Example.com')}`,
        )
        .set('Authorization', adminToken)
        .expect(200);

      expect(res.body.message).toBe('CC email removed successfully');
      const { infringementCCList } = await UserProfile.findById(adminUser._id).lean();
      expect(infringementCCList).toEqual([]);
    });
  });

  describe('manual email resends (email sending mocked)', () => {
    it('POST /api/blueSquare/resend-weekly-summary-emails starts the weekly summary emails', async () => {
      const res = await request(app)
        .post('/api/blueSquare/resend-weekly-summary-emails')
        .set('Authorization', adminToken)
        .expect(202);

      expect(res.body.message).toMatch(/Weekly summaries resend started/);
      await flushBackgroundWork();
      expect(connectDB).toHaveBeenCalled();
      expect(emailMocks.emailWeeklySummariesForAllUsers).toHaveBeenCalledTimes(1);
    });

    it('POST /api/blueSquare/resend-infringement-emails-only starts the blue square emails', async () => {
      const res = await request(app)
        .post('/api/blueSquare/resend-infringement-emails-only')
        .set('Authorization', adminToken)
        .expect(202);

      expect(res.body.message).toBe('Blue square email resend started in background.');
      await flushBackgroundWork();
      expect(emailMocks.resendBlueSquareEmailsOnlyForLastWeek).toHaveBeenCalledTimes(1);
    });
  });
});
