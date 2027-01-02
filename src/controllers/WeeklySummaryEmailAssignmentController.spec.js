const WeeklySummaryEmailAssignmentController = require('./WeeklySummaryEmailAssignmentController');

const makeMockRes = () => ({
  status: jest.fn().mockReturnThis(),
  send: jest.fn(),
  json: jest.fn(),
});

describe('WeeklySummaryEmailAssignmentController', () => {
  const makeUserProfileQueryMock = (resolvedValue) => ({
    findOne: jest.fn().mockReturnValue({
      where: jest.fn().mockReturnValue({
        equals: jest.fn().mockResolvedValue(resolvedValue),
      }),
    }),
  });

  // The value passed to userProfile.findOne().where('email').equals(...)
  const equalsMockOf = (userProfile) =>
    userProfile.findOne.mock.results[0].value.where.mock.results[0].value.equals;

  // Model mock: callable with `new` (instances get save), plus the statics the controller uses.
  const makeAssignmentModel = ({ saveImpl, findResult, findError } = {}) => {
    const save = jest.fn(saveImpl || (() => Promise.resolve()));
    const Model = jest.fn(function WeeklySummaryEmailAssignment(doc) {
      Object.assign(this, doc);
      this.save = save;
    });
    const exec = findError
      ? jest.fn().mockRejectedValue(findError)
      : jest.fn().mockResolvedValue(findResult);
    const populate = jest.fn().mockReturnValue({ exec });
    Model.find = jest.fn().mockReturnValue({ populate });
    Model.findOneAndDelete = jest.fn();
    Model.findOneAndUpdate = jest.fn();
    Model.save = save;
    Model.populate = populate;
    Model.exec = exec;
    return Model;
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('getWeeklySummaryEmailAssignment', () => {
    it('sends 200 with all assignments populated with assignedTo', async () => {
      const assignments = [{ _id: 'a1', email: 'one@example.com' }];
      const Model = makeAssignmentModel({ findResult: assignments });
      const controller = WeeklySummaryEmailAssignmentController(Model, makeUserProfileQueryMock());
      const res = makeMockRes();

      await controller.getWeeklySummaryEmailAssignment({}, res);

      expect(Model.find).toHaveBeenCalledWith();
      expect(Model.populate).toHaveBeenCalledWith('assignedTo');
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(assignments);
    });

    it('sends 500 with the error when the query fails', async () => {
      const error = new Error('db down');
      const Model = makeAssignmentModel({ findError: error });
      const controller = WeeklySummaryEmailAssignmentController(Model, makeUserProfileQueryMock());
      const res = makeMockRes();

      await controller.getWeeklySummaryEmailAssignment({}, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith(error);
    });
  });

  describe('setWeeklySummaryEmailAssignment', () => {
    it('sends 400 when the email is missing and does not look up a user', async () => {
      const Model = makeAssignmentModel();
      const userProfile = makeUserProfileQueryMock({ _id: 'user-id' });
      const controller = WeeklySummaryEmailAssignmentController(Model, userProfile);
      const res = makeMockRes();

      await controller.setWeeklySummaryEmailAssignment({ body: {} }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('bad request');
      expect(userProfile.findOne).not.toHaveBeenCalled();
      expect(Model).not.toHaveBeenCalled();
    });

    it('sends 400 when no user profile has the email and creates nothing', async () => {
      const Model = makeAssignmentModel();
      const controller = WeeklySummaryEmailAssignmentController(
        Model,
        makeUserProfileQueryMock(null),
      );
      const res = makeMockRes();

      await controller.setWeeklySummaryEmailAssignment(
        { body: { email: 'nobody@example.com' } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('User profile not found');
      expect(Model).not.toHaveBeenCalled();
    });

    it('lowercases and trims the email before looking up, saving and re-reading it', async () => {
      const saved = { _id: 'a1', email: 'user@example.com', assignedTo: { _id: 'user-id' } };
      const Model = makeAssignmentModel({ findResult: [saved] });
      const userProfile = makeUserProfileQueryMock({ _id: 'user-id' });
      const controller = WeeklySummaryEmailAssignmentController(Model, userProfile);
      const res = makeMockRes();

      await controller.setWeeklySummaryEmailAssignment(
        { body: { email: '  User@Example.COM  ' } },
        res,
      );

      expect(userProfile.findOne).toHaveBeenCalledWith();
      expect(userProfile.findOne.mock.results[0].value.where).toHaveBeenCalledWith('email');
      expect(equalsMockOf(userProfile)).toHaveBeenCalledWith('user@example.com');
      expect(Model).toHaveBeenCalledWith({ email: 'user@example.com', assignedTo: 'user-id' });
      expect(Model.save).toHaveBeenCalledTimes(1);
      expect(Model.find).toHaveBeenCalledWith({ email: 'user@example.com' });
      expect(Model.populate).toHaveBeenCalledWith('assignedTo');
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(saved);
    });

    it('sends only the first matching assignment', async () => {
      const first = { _id: 'a1' };
      const Model = makeAssignmentModel({ findResult: [first, { _id: 'a2' }] });
      const controller = WeeklySummaryEmailAssignmentController(
        Model,
        makeUserProfileQueryMock({ _id: 'user-id' }),
      );
      const res = makeMockRes();

      await controller.setWeeklySummaryEmailAssignment({ body: { email: 'a@example.com' } }, res);

      expect(res.send).toHaveBeenCalledWith(first);
    });

    it('sends 500 with the error when saving fails', async () => {
      const error = { code: 11000, message: 'duplicate key' };
      const Model = makeAssignmentModel({ saveImpl: () => Promise.reject(error) });
      const controller = WeeklySummaryEmailAssignmentController(
        Model,
        makeUserProfileQueryMock({ _id: 'user-id' }),
      );
      const res = makeMockRes();

      await controller.setWeeklySummaryEmailAssignment({ body: { email: 'a@example.com' } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith(error);
      expect(Model.find).not.toHaveBeenCalled();
    });
  });

  describe('deleteWeeklySummaryEmailAssignment', () => {
    it('sends 400 when the id is missing and deletes nothing', async () => {
      const Model = makeAssignmentModel();
      const controller = WeeklySummaryEmailAssignmentController(Model, makeUserProfileQueryMock());
      const res = makeMockRes();

      await controller.deleteWeeklySummaryEmailAssignment({ params: {} }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('bad request');
      expect(Model.findOneAndDelete).not.toHaveBeenCalled();
    });

    it('sends 404 when no assignment has the id', async () => {
      const Model = makeAssignmentModel();
      Model.findOneAndDelete.mockResolvedValue(null);
      const controller = WeeklySummaryEmailAssignmentController(Model, makeUserProfileQueryMock());
      const res = makeMockRes();

      await controller.deleteWeeklySummaryEmailAssignment({ params: { id: 'missing-id' } }, res);

      expect(Model.findOneAndDelete).toHaveBeenCalledWith({ _id: 'missing-id' });
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.send).toHaveBeenCalledWith('Assignment not found');
    });

    it('sends 200 with the deleted id', async () => {
      const Model = makeAssignmentModel();
      Model.findOneAndDelete.mockResolvedValue({ _id: 'assignment-id' });
      const controller = WeeklySummaryEmailAssignmentController(Model, makeUserProfileQueryMock());
      const res = makeMockRes();

      await controller.deleteWeeklySummaryEmailAssignment({ params: { id: 'assignment-id' } }, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith({ id: 'assignment-id' });
    });

    it('sends 500 with the error when the delete fails', async () => {
      const error = new Error('db down');
      const Model = makeAssignmentModel();
      Model.findOneAndDelete.mockRejectedValue(error);
      const controller = WeeklySummaryEmailAssignmentController(Model, makeUserProfileQueryMock());
      const res = makeMockRes();

      await controller.deleteWeeklySummaryEmailAssignment({ params: { id: 'assignment-id' } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith(error);
    });
  });

  describe('updateWeeklySummaryEmailAssignment', () => {
    it('updates only email when no matching user profile is found for the edited email', async () => {
      const updatedAssignment = {
        _id: 'assignment-id',
        email: 'new@example.com',
        assignedTo: { _id: 'existing-user-id', firstName: 'Existing', lastName: 'User' },
      };
      const populate = jest.fn().mockResolvedValue(updatedAssignment);
      const WeeklySummaryEmailAssignment = {
        findOneAndUpdate: jest.fn().mockReturnValue({ populate }),
      };
      const userProfile = makeUserProfileQueryMock(null);

      const controller = WeeklySummaryEmailAssignmentController(
        WeeklySummaryEmailAssignment,
        userProfile,
      );
      const req = { params: { id: 'assignment-id' }, body: { email: 'new@example.com' } };
      const res = makeMockRes();

      await controller.updateWeeklySummaryEmailAssignment(req, res);

      expect(userProfile.findOne).toHaveBeenCalledWith();
      expect(WeeklySummaryEmailAssignment.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'assignment-id' },
        { email: 'new@example.com' },
        { new: true },
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith({ assignment: updatedAssignment });
    });

    it('updates both email and assignedTo and returns populated assignment payload', async () => {
      const updatedAssignment = {
        _id: 'assignment-id',
        email: 'updated@example.com',
        assignedTo: { _id: 'user-id', firstName: 'Updated', lastName: 'User' },
      };
      const populate = jest.fn().mockResolvedValue(updatedAssignment);
      const WeeklySummaryEmailAssignment = {
        findOneAndUpdate: jest.fn().mockReturnValue({ populate }),
      };
      const userProfile = makeUserProfileQueryMock({ _id: 'user-id' });

      const controller = WeeklySummaryEmailAssignmentController(
        WeeklySummaryEmailAssignment,
        userProfile,
      );
      const req = { params: { id: 'assignment-id' }, body: { email: 'updated@example.com' } };
      const res = makeMockRes();

      await controller.updateWeeklySummaryEmailAssignment(req, res);

      expect(WeeklySummaryEmailAssignment.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'assignment-id' },
        { email: 'updated@example.com', assignedTo: 'user-id' },
        { new: true },
      );
      expect(populate).toHaveBeenCalledWith('assignedTo');
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith({ assignment: updatedAssignment });
    });

    it('returns 409 when the edited email already exists', async () => {
      const populate = jest.fn().mockRejectedValue({ code: 11000 });
      const WeeklySummaryEmailAssignment = {
        findOneAndUpdate: jest.fn().mockReturnValue({ populate }),
      };
      const userProfile = makeUserProfileQueryMock({ _id: 'user-id' });

      const controller = WeeklySummaryEmailAssignmentController(
        WeeklySummaryEmailAssignment,
        userProfile,
      );
      const req = { params: { id: 'assignment-id' }, body: { email: 'existing@example.com' } };
      const res = makeMockRes();

      await controller.updateWeeklySummaryEmailAssignment(req, res);

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.send).toHaveBeenCalledWith('Email already assigned');
    });

    it.each([
      ['the id', { params: {}, body: { email: 'a@example.com' } }],
      ['the email', { params: { id: 'assignment-id' }, body: {} }],
    ])('sends 400 when %s is missing and updates nothing', async (_label, req) => {
      const Model = makeAssignmentModel();
      const userProfile = makeUserProfileQueryMock({ _id: 'user-id' });
      const controller = WeeklySummaryEmailAssignmentController(Model, userProfile);
      const res = makeMockRes();

      await controller.updateWeeklySummaryEmailAssignment(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('bad request');
      expect(userProfile.findOne).not.toHaveBeenCalled();
      expect(Model.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it.each(['not-an-email', 'a b@example.com', 'x@example', '@example.com'])(
      'sends 400 json error for invalid email "%s"',
      async (email) => {
        const Model = makeAssignmentModel();
        const controller = WeeklySummaryEmailAssignmentController(
          Model,
          makeUserProfileQueryMock({ _id: 'user-id' }),
        );
        const res = makeMockRes();

        await controller.updateWeeklySummaryEmailAssignment(
          { params: { id: 'assignment-id' }, body: { email } },
          res,
        );

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({ error: 'Invalid email format' });
        expect(Model.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    it('lowercases the email before looking up the user and updating', async () => {
      const populate = jest.fn().mockResolvedValue({ _id: 'assignment-id' });
      const Model = makeAssignmentModel();
      Model.findOneAndUpdate.mockReturnValue({ populate });
      const userProfile = makeUserProfileQueryMock({ _id: 'user-id' });
      const controller = WeeklySummaryEmailAssignmentController(Model, userProfile);
      const res = makeMockRes();

      await controller.updateWeeklySummaryEmailAssignment(
        { params: { id: 'assignment-id' }, body: { email: 'New.User@Example.COM' } },
        res,
      );

      expect(equalsMockOf(userProfile)).toHaveBeenCalledWith('new.user@example.com');
      expect(Model.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'assignment-id' },
        { email: 'new.user@example.com', assignedTo: 'user-id' },
        { new: true },
      );
    });

    it('sends 404 when no assignment has the id', async () => {
      const populate = jest.fn().mockResolvedValue(null);
      const Model = makeAssignmentModel();
      Model.findOneAndUpdate.mockReturnValue({ populate });
      const controller = WeeklySummaryEmailAssignmentController(
        Model,
        makeUserProfileQueryMock(null),
      );
      const res = makeMockRes();

      await controller.updateWeeklySummaryEmailAssignment(
        { params: { id: 'missing-id' }, body: { email: 'a@example.com' } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.send).toHaveBeenCalledWith('Assignment not found');
    });

    it.each([
      ['an error that is not a duplicate key', new Error('db down')],
      ['a rejection with no error object', undefined],
    ])('sends 500 for %s', async (_label, error) => {
      const populate = jest.fn().mockRejectedValue(error);
      const Model = makeAssignmentModel();
      Model.findOneAndUpdate.mockReturnValue({ populate });
      const controller = WeeklySummaryEmailAssignmentController(
        Model,
        makeUserProfileQueryMock({ _id: 'user-id' }),
      );
      const res = makeMockRes();

      await controller.updateWeeklySummaryEmailAssignment(
        { params: { id: 'assignment-id' }, body: { email: 'a@example.com' } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.status).not.toHaveBeenCalledWith(409);
      expect(res.send).toHaveBeenCalledWith(error);
    });
  });
});
