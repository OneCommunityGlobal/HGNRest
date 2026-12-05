jest.mock('../startup/db', () => jest.fn());
jest.mock('../helpers/userHelper', () => {
  const helper = {
    emailWeeklySummariesForAllUsers: jest.fn(),
    resendBlueSquareEmailsOnlyForLastWeek: jest.fn(),
  };
  return () => helper;
});
jest.mock('../utilities/permissions', () => ({ hasPermission: jest.fn() }));

const connectDB = require('../startup/db');
const userHelper = require('../helpers/userHelper')();
const { hasPermission } = require('../utilities/permissions');
const BlueSquareEmailAssignmentController = require('./BlueSquareEmailAssignmentController');

const USER_ID = '5a7e21f00317bc1538def4b7';
const CC_USER_ID = '65cf6c3706d8ac105827bb2e';
const PERMISSION = 'resendBlueSquareAndSummaryEmails';
const requestor = { requestorId: CC_USER_ID, role: 'Administrator' };

const makeRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.send = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

// Mongoose-style query chains
const populateExec = (result, reject = false) => ({
  populate: jest.fn().mockReturnValue({
    exec: reject ? jest.fn().mockRejectedValue(result) : jest.fn().mockResolvedValue(result),
  }),
});
const selectResolving = (result) => ({ select: jest.fn().mockResolvedValue(result) });

// Lets the work queued with setImmediate run
const flushBackgroundWork = () => new Promise(setImmediate);

const makeModels = () => {
  const save = jest.fn().mockResolvedValue(undefined);
  const BlueSquareEmailAssignment = jest.fn().mockImplementation((doc) => ({ ...doc, save }));
  BlueSquareEmailAssignment.find = jest.fn();
  BlueSquareEmailAssignment.findOneAndDelete = jest.fn();

  const userProfile = {
    findOne: jest.fn(),
    exists: jest.fn(),
    findById: jest.fn(),
    findByIdAndUpdate: jest.fn(),
  };
  return { BlueSquareEmailAssignment, userProfile, save };
};

describe('BlueSquareEmailAssignmentController', () => {
  let models;
  let controller;
  let res;
  let consoleError;

  beforeEach(() => {
    jest.clearAllMocks();
    models = makeModels();
    controller = BlueSquareEmailAssignmentController(
      models.BlueSquareEmailAssignment,
      models.userProfile,
    );
    res = makeRes();
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('getBlueSquareEmailAssignment', () => {
    it('returns 200 with all assignments and their assigned users', async () => {
      const assignments = [{ email: 'a@x.com', assignedTo: { _id: USER_ID } }];
      const query = populateExec(assignments);
      models.BlueSquareEmailAssignment.find.mockReturnValue(query);

      await controller.getBlueSquareEmailAssignment({}, res);

      expect(query.populate).toHaveBeenCalledWith('assignedTo');
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(assignments);
    });

    it('returns 500 when the query fails', async () => {
      const error = new Error('db down');
      models.BlueSquareEmailAssignment.find.mockReturnValue(populateExec(error, true));

      await controller.getBlueSquareEmailAssignment({}, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith(error);
    });
  });

  describe('setBlueSquareEmailAssignment', () => {
    it('returns 400 when email is missing', async () => {
      await controller.setBlueSquareEmailAssignment({ body: {} }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('bad request');
      expect(models.userProfile.findOne).not.toHaveBeenCalled();
    });

    it('returns 400 when no user has that email', async () => {
      models.userProfile.findOne.mockResolvedValue(null);

      await controller.setBlueSquareEmailAssignment({ body: { email: 'none@x.com' } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('User profile not found');
      expect(models.BlueSquareEmailAssignment).not.toHaveBeenCalled();
    });

    it('saves the assignment and returns it with the assigned user', async () => {
      const email = 'a@x.com';
      const saved = { email, assignedTo: { _id: USER_ID, firstName: 'Ann' } };
      models.userProfile.findOne.mockResolvedValue({ _id: USER_ID, email });
      models.BlueSquareEmailAssignment.find.mockReturnValue(populateExec([saved]));

      await controller.setBlueSquareEmailAssignment({ body: { email } }, res);

      expect(models.userProfile.findOne).toHaveBeenCalledWith({ email });
      expect(models.BlueSquareEmailAssignment).toHaveBeenCalledWith({ email, assignedTo: USER_ID });
      expect(models.save).toHaveBeenCalled();
      expect(models.BlueSquareEmailAssignment.find).toHaveBeenCalledWith({ email });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(saved);
    });

    it('returns 500 when saving fails', async () => {
      const error = new Error('save failed');
      models.userProfile.findOne.mockResolvedValue({ _id: USER_ID });
      models.save.mockRejectedValue(error);

      await controller.setBlueSquareEmailAssignment({ body: { email: 'a@x.com' } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith(error);
    });
  });

  describe('deleteBlueSquareEmailAssignment', () => {
    it('returns 400 when id is missing', async () => {
      await controller.deleteBlueSquareEmailAssignment({ params: {} }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('bad request');
      expect(models.BlueSquareEmailAssignment.findOneAndDelete).not.toHaveBeenCalled();
    });

    it('returns 404 when the assignment does not exist', async () => {
      models.BlueSquareEmailAssignment.findOneAndDelete.mockResolvedValue(null);

      await controller.deleteBlueSquareEmailAssignment({ params: { id: USER_ID } }, res);

      expect(models.BlueSquareEmailAssignment.findOneAndDelete).toHaveBeenCalledWith({
        _id: USER_ID,
      });
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.send).toHaveBeenCalledWith('Assignment not found');
    });

    it('returns 200 with the deleted id', async () => {
      models.BlueSquareEmailAssignment.findOneAndDelete.mockResolvedValue({ _id: USER_ID });

      await controller.deleteBlueSquareEmailAssignment({ params: { id: USER_ID } }, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith({ id: USER_ID });
    });

    it('returns 500 when the delete fails', async () => {
      const error = new Error('db down');
      models.BlueSquareEmailAssignment.findOneAndDelete.mockRejectedValue(error);

      await controller.deleteBlueSquareEmailAssignment({ params: { id: USER_ID } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith(error);
    });
  });

  describe('runManuallyResendWeeklySummaries', () => {
    const req = { body: { requestor } };

    it('returns 403 and sends nothing without permission', async () => {
      hasPermission.mockResolvedValue(false);

      await controller.runManuallyResendWeeklySummaries(req, res);
      await flushBackgroundWork();

      expect(hasPermission).toHaveBeenCalledWith(requestor, PERMISSION);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.send).toHaveBeenCalledWith('You are not authorized to perform this action');
      expect(userHelper.emailWeeklySummariesForAllUsers).not.toHaveBeenCalled();
    });

    it('responds 202, then connects and emails the weekly summaries in the background', async () => {
      hasPermission.mockResolvedValue(true);
      connectDB.mockResolvedValue(undefined);
      userHelper.emailWeeklySummariesForAllUsers.mockResolvedValue(undefined);

      await controller.runManuallyResendWeeklySummaries(req, res);

      expect(res.status).toHaveBeenCalledWith(202);
      expect(res.json).toHaveBeenCalledWith({
        message: '🔄 Weekly summaries resend started in background.',
      });
      expect(userHelper.emailWeeklySummariesForAllUsers).not.toHaveBeenCalled();

      await flushBackgroundWork();

      expect(connectDB).toHaveBeenCalled();
      expect(userHelper.emailWeeklySummariesForAllUsers).toHaveBeenCalled();
    });

    it('logs a background failure without changing the 202 response', async () => {
      const error = new Error('smtp down');
      hasPermission.mockResolvedValue(true);
      connectDB.mockResolvedValue(undefined);
      userHelper.emailWeeklySummariesForAllUsers.mockRejectedValue(error);

      await controller.runManuallyResendWeeklySummaries(req, res);
      await flushBackgroundWork();

      expect(res.status).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(202);
      expect(consoleError).toHaveBeenCalledWith(
        '[Background] ❌ Error sending weekly summaries:',
        error,
      );
    });

    it('returns 500 when the permission check fails', async () => {
      hasPermission.mockRejectedValue(new Error('permission lookup failed'));

      await controller.runManuallyResendWeeklySummaries(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        error: '❌ Failed to initiate weekly summary resend.',
      });
    });
  });

  describe('runManualBlueSquareEmailResend', () => {
    const req = { body: { requestor } };

    it('returns 403 and sends nothing without permission', async () => {
      hasPermission.mockResolvedValue(false);

      await controller.runManualBlueSquareEmailResend(req, res);
      await flushBackgroundWork();

      expect(hasPermission).toHaveBeenCalledWith(requestor, PERMISSION);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.send).toHaveBeenCalledWith('You are not authorized to perform this action');
      expect(userHelper.resendBlueSquareEmailsOnlyForLastWeek).not.toHaveBeenCalled();
    });

    it("responds 202, then resends last week's blue square emails in the background", async () => {
      hasPermission.mockResolvedValue(true);
      userHelper.resendBlueSquareEmailsOnlyForLastWeek.mockResolvedValue(undefined);

      await controller.runManualBlueSquareEmailResend(req, res);

      expect(res.status).toHaveBeenCalledWith(202);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Blue square email resend started in background.',
      });

      await flushBackgroundWork();

      expect(userHelper.resendBlueSquareEmailsOnlyForLastWeek).toHaveBeenCalled();
    });

    it('logs a background failure without changing the 202 response', async () => {
      const error = new Error('smtp down');
      hasPermission.mockResolvedValue(true);
      userHelper.resendBlueSquareEmailsOnlyForLastWeek.mockRejectedValue(error);

      await controller.runManualBlueSquareEmailResend(req, res);
      await flushBackgroundWork();

      expect(res.status).toHaveBeenCalledTimes(1);
      expect(consoleError).toHaveBeenCalledWith(
        '[Background] ❌ Error during blue square email resend:',
        error,
      );
    });

    it('returns 500 when the permission check fails', async () => {
      hasPermission.mockRejectedValue(new Error('permission lookup failed'));

      await controller.runManualBlueSquareEmailResend(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        error: '❌ Failed to initiate blue square email resend.',
      });
    });
  });

  describe('assignCCEmail', () => {
    const body = { email: 'CC.User+1@X.com', firstName: 'Cee', lastName: 'Cee', role: 'Manager' };
    const ccUser = { _id: CC_USER_ID, email: 'cc.user+1@x.com' };
    const escapedEmailRegex = { $regex: '^CC\\.User\\+1@X\\.com$', $options: 'i' };

    it('returns 400 when the target userId is missing', async () => {
      await controller.assignCCEmail({ params: {}, body }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'Missing target userId' });
    });

    it.each([
      ['email', { firstName: 'Cee', lastName: 'Cee' }],
      ['firstName', { email: 'a@x.com', lastName: 'Cee' }],
      ['lastName', { email: 'a@x.com', firstName: 'Cee' }],
    ])('returns 400 when %s is missing', async (_field, partialBody) => {
      await controller.assignCCEmail({ params: { userId: USER_ID }, body: partialBody }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'ccEmail, firstName and lastName are required',
      });
      expect(models.userProfile.findOne).not.toHaveBeenCalled();
    });

    it('returns 400 when there is no body', async () => {
      await controller.assignCCEmail({ params: { userId: USER_ID } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('returns 404 when no user has the CC email', async () => {
      models.userProfile.findOne.mockResolvedValue(null);

      await controller.assignCCEmail({ params: { userId: USER_ID }, body }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'No user found with that CC email' });
    });

    it('looks the CC user up by exact, case-insensitive email with regex characters escaped', async () => {
      models.userProfile.findOne.mockResolvedValue(null);

      await controller.assignCCEmail({ params: { userId: USER_ID }, body }, res);

      expect(models.userProfile.findOne).toHaveBeenCalledWith(
        { email: escapedEmailRegex },
        { _id: 1, email: 1, firstName: 1, lastName: 1, role: 1 },
      );
    });

    it('returns 200 with the current list when the CC is already present', async () => {
      const list = [{ email: ccUser.email }];
      models.userProfile.findOne.mockResolvedValue(ccUser);
      models.userProfile.exists.mockResolvedValue({ _id: USER_ID });
      models.userProfile.findById.mockReturnValue(selectResolving({ infringementCCList: list }));

      await controller.assignCCEmail({ params: { userId: USER_ID }, body }, res);

      expect(models.userProfile.exists).toHaveBeenCalledWith({
        _id: USER_ID,
        'infringementCCList.email': escapedEmailRegex,
      });
      expect(models.userProfile.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        message: 'CC already present',
        infringementCCList: list,
      });
    });

    it('returns an empty list when the CC is present but the profile has no list', async () => {
      models.userProfile.findOne.mockResolvedValue(ccUser);
      models.userProfile.exists.mockResolvedValue({ _id: USER_ID });
      models.userProfile.findById.mockReturnValue(selectResolving(null));

      await controller.assignCCEmail({ params: { userId: USER_ID }, body }, res);

      expect(res.json).toHaveBeenCalledWith({
        message: 'CC already present',
        infringementCCList: [],
      });
    });

    it('adds the CC with the stored email and the names and role from the request', async () => {
      const list = [{ email: ccUser.email }];
      models.userProfile.findOne.mockResolvedValue(ccUser);
      models.userProfile.exists.mockResolvedValue(null);
      models.userProfile.findByIdAndUpdate.mockReturnValue(
        selectResolving({ infringementCCList: list }),
      );

      await controller.assignCCEmail({ params: { userId: USER_ID }, body }, res);

      expect(models.userProfile.findByIdAndUpdate).toHaveBeenCalledWith(
        USER_ID,
        {
          $push: {
            infringementCCList: {
              email: ccUser.email,
              firstName: body.firstName,
              lastName: body.lastName,
              role: body.role,
              assignedTo: CC_USER_ID,
            },
          },
        },
        { new: true, runValidators: true },
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ message: 'CC added', infringementCCList: list });
    });

    it('returns an empty list when the updated profile has no list', async () => {
      models.userProfile.findOne.mockResolvedValue(ccUser);
      models.userProfile.exists.mockResolvedValue(null);
      models.userProfile.findByIdAndUpdate.mockReturnValue(selectResolving({}));

      await controller.assignCCEmail({ params: { userId: USER_ID }, body }, res);

      expect(res.json).toHaveBeenCalledWith({ message: 'CC added', infringementCCList: [] });
    });

    it('returns 404 when the target user does not exist', async () => {
      models.userProfile.findOne.mockResolvedValue(ccUser);
      models.userProfile.exists.mockResolvedValue(null);
      models.userProfile.findByIdAndUpdate.mockReturnValue(selectResolving(null));

      await controller.assignCCEmail({ params: { userId: USER_ID }, body }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Target user not found' });
    });

    it('returns 500 with details when a query fails', async () => {
      models.userProfile.findOne.mockRejectedValue(new Error('db down'));

      await controller.assignCCEmail({ params: { userId: USER_ID }, body }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Failed to assign CC email',
        details: 'db down',
      });
    });
  });

  describe('removeCCEmail', () => {
    const email = 'CC.User+1@X.com';
    const escapedEmailRegex = { $regex: '^CC\\.User\\+1@X\\.com$', $options: 'i' };

    it('returns 400 when the target userId is missing', async () => {
      await controller.removeCCEmail({ params: { email } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'Missing target userId' });
    });

    it('returns 400 when the email is missing', async () => {
      await controller.removeCCEmail({ params: { userId: USER_ID } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'ccEmail is required' });
    });

    it('returns 404 when the user has no matching CC email', async () => {
      models.userProfile.findOne.mockReturnValue(selectResolving(null));

      await controller.removeCCEmail({ params: { userId: USER_ID, email } }, res);

      expect(models.userProfile.findOne).toHaveBeenCalledWith({
        _id: USER_ID,
        'infringementCCList.email': escapedEmailRegex,
      });
      expect(models.userProfile.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'No matching CC email found for this user' });
    });

    it('removes the CC by exact, case-insensitive email and returns the new list', async () => {
      const list = [{ email: 'other@x.com' }];
      models.userProfile.findOne.mockReturnValue(selectResolving({ infringementCCList: [] }));
      models.userProfile.findByIdAndUpdate.mockReturnValue(
        selectResolving({ infringementCCList: list }),
      );

      await controller.removeCCEmail({ params: { userId: USER_ID, email } }, res);

      expect(models.userProfile.findByIdAndUpdate).toHaveBeenCalledWith(
        USER_ID,
        { $pull: { infringementCCList: { email: escapedEmailRegex } } },
        { new: true },
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        message: 'CC email removed successfully',
        infringementCCList: list,
      });
    });

    it('returns an empty list when the updated profile has no list', async () => {
      models.userProfile.findOne.mockReturnValue(selectResolving({}));
      models.userProfile.findByIdAndUpdate.mockReturnValue(selectResolving({}));

      await controller.removeCCEmail({ params: { userId: USER_ID, email } }, res);

      expect(res.json).toHaveBeenCalledWith({
        message: 'CC email removed successfully',
        infringementCCList: [],
      });
    });

    it('returns 404 when the user disappears before the update', async () => {
      models.userProfile.findOne.mockReturnValue(selectResolving({}));
      models.userProfile.findByIdAndUpdate.mockReturnValue(selectResolving(null));

      await controller.removeCCEmail({ params: { userId: USER_ID, email } }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Target user not found after update' });
    });

    it('returns 500 with details when a query fails', async () => {
      models.userProfile.findOne.mockReturnValue({
        select: jest.fn().mockRejectedValue(new Error('db down')),
      });

      await controller.removeCCEmail({ params: { userId: USER_ID, email } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Failed to remove CC email',
        details: 'db down',
      });
    });
  });
});
