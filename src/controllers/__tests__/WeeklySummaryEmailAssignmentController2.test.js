const WeeklySummaryEmailAssignmentController = require('../WeeklySummaryEmailAssignmentController 2');

const makeRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.send = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

const makeQuery = (result) => {
  const exec = jest.fn();
  if (result instanceof Error) exec.mockRejectedValue(result);
  else exec.mockResolvedValue(result);
  const populate = jest.fn().mockReturnValue({ exec });
  return { populate, exec };
};

const makeModels = () => {
  const save = jest.fn().mockResolvedValue(undefined);
  const WeeklySummaryEmailAssignment = jest.fn().mockImplementation(function (doc) {
    Object.assign(this, doc);
    this.save = save;
  });
  WeeklySummaryEmailAssignment.find = jest.fn();
  WeeklySummaryEmailAssignment.findOneAndDelete = jest.fn();
  WeeklySummaryEmailAssignment.findOneAndUpdate = jest.fn();
  const userProfile = { findOne: jest.fn() };
  return { WeeklySummaryEmailAssignment, userProfile, save };
};

describe('WeeklySummaryEmailAssignmentController 2', () => {
  let models;
  let controller;
  let res;

  beforeEach(() => {
    models = makeModels();
    controller = WeeklySummaryEmailAssignmentController(
      models.WeeklySummaryEmailAssignment,
      models.userProfile,
    );
    res = makeRes();
  });

  it('returns all four handlers', () => {
    expect(Object.keys(controller).sort()).toEqual([
      'deleteWeeklySummaryEmailAssignment',
      'getWeeklySummaryEmailAssignment',
      'setWeeklySummaryEmailAssignment',
      'updateWeeklySummaryEmailAssignment',
    ]);
  });

  describe('getWeeklySummaryEmailAssignment', () => {
    it('sends 200 with the populated assignments', async () => {
      const assignments = [{ email: 'a@example.com' }];
      const query = makeQuery(assignments);
      models.WeeklySummaryEmailAssignment.find.mockReturnValue(query);

      await controller.getWeeklySummaryEmailAssignment({}, res);

      expect(models.WeeklySummaryEmailAssignment.find).toHaveBeenCalledWith();
      expect(query.populate).toHaveBeenCalledWith('assignedTo');
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(assignments);
    });

    it('sends 500 with the error when the query fails', async () => {
      const error = new Error('db down');
      models.WeeklySummaryEmailAssignment.find.mockReturnValue(makeQuery(error));

      await controller.getWeeklySummaryEmailAssignment({}, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith(error);
    });
  });

  describe('setWeeklySummaryEmailAssignment', () => {
    it('sends 400 when email is missing', async () => {
      await controller.setWeeklySummaryEmailAssignment({ body: {} }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('bad request');
      expect(models.userProfile.findOne).not.toHaveBeenCalled();
    });

    it('sends 400 when no user profile matches the email', async () => {
      models.userProfile.findOne.mockResolvedValue(null);

      await controller.setWeeklySummaryEmailAssignment({ body: { email: 'x@example.com' } }, res);

      expect(models.userProfile.findOne).toHaveBeenCalledWith({ email: 'x@example.com' });
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('User profile not found');
      expect(models.WeeklySummaryEmailAssignment).not.toHaveBeenCalled();
    });

    it('saves a new assignment and sends 200 with the first match', async () => {
      models.userProfile.findOne.mockResolvedValue({ _id: 'user1' });
      const saved = { email: 'x@example.com', assignedTo: { _id: 'user1' } };
      const query = makeQuery([saved, { email: 'other' }]);
      models.WeeklySummaryEmailAssignment.find.mockReturnValue(query);

      await controller.setWeeklySummaryEmailAssignment({ body: { email: 'x@example.com' } }, res);

      expect(models.WeeklySummaryEmailAssignment).toHaveBeenCalledWith({
        email: 'x@example.com',
        assignedTo: 'user1',
      });
      expect(models.save).toHaveBeenCalledTimes(1);
      expect(models.WeeklySummaryEmailAssignment.find).toHaveBeenCalledWith({
        email: 'x@example.com',
      });
      expect(query.populate).toHaveBeenCalledWith('assignedTo');
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(saved);
    });

    it('sends 500 with the error when saving fails', async () => {
      const error = new Error('save failed');
      models.userProfile.findOne.mockResolvedValue({ _id: 'user1' });
      models.save.mockRejectedValue(error);

      await controller.setWeeklySummaryEmailAssignment({ body: { email: 'x@example.com' } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith(error);
      expect(models.WeeklySummaryEmailAssignment.find).not.toHaveBeenCalled();
    });
  });

  describe('deleteWeeklySummaryEmailAssignment', () => {
    it('sends 400 when id is missing', async () => {
      await controller.deleteWeeklySummaryEmailAssignment({ params: {} }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('bad request');
      expect(models.WeeklySummaryEmailAssignment.findOneAndDelete).not.toHaveBeenCalled();
    });

    it('sends 404 when the assignment does not exist', async () => {
      models.WeeklySummaryEmailAssignment.findOneAndDelete.mockResolvedValue(null);

      await controller.deleteWeeklySummaryEmailAssignment({ params: { id: 'a1' } }, res);

      expect(models.WeeklySummaryEmailAssignment.findOneAndDelete).toHaveBeenCalledWith({
        _id: 'a1',
      });
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.send).toHaveBeenCalledWith('Assignment not found');
    });

    it('sends 200 with the deleted id', async () => {
      models.WeeklySummaryEmailAssignment.findOneAndDelete.mockResolvedValue({ _id: 'a1' });

      await controller.deleteWeeklySummaryEmailAssignment({ params: { id: 'a1' } }, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith({ id: 'a1' });
    });

    it('sends 500 with the error when the delete fails', async () => {
      const error = new Error('delete failed');
      models.WeeklySummaryEmailAssignment.findOneAndDelete.mockRejectedValue(error);

      await controller.deleteWeeklySummaryEmailAssignment({ params: { id: 'a1' } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith(error);
    });
  });

  describe('updateWeeklySummaryEmailAssignment', () => {
    it('sends 400 when id is missing', async () => {
      await controller.updateWeeklySummaryEmailAssignment(
        { params: {}, body: { email: 'x@example.com' } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('bad request');
      expect(models.WeeklySummaryEmailAssignment.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('sends 400 when email is missing', async () => {
      await controller.updateWeeklySummaryEmailAssignment({ params: { id: 'a1' }, body: {} }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('bad request');
      expect(models.WeeklySummaryEmailAssignment.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it.each(['not-an-email', 'a b@example.com', 'x@example', '@example.com'])(
      'sends 400 json error for invalid email "%s"',
      async (email) => {
        await controller.updateWeeklySummaryEmailAssignment(
          { params: { id: 'a1' }, body: { email } },
          res,
        );

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({ error: 'Invalid email format' });
        expect(models.WeeklySummaryEmailAssignment.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    it('sends 404 when the assignment does not exist', async () => {
      models.WeeklySummaryEmailAssignment.findOneAndUpdate.mockResolvedValue(null);

      await controller.updateWeeklySummaryEmailAssignment(
        { params: { id: 'a1' }, body: { email: 'x@example.com' } },
        res,
      );

      expect(models.WeeklySummaryEmailAssignment.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'a1' },
        { email: 'x@example.com' },
        { new: true },
      );
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.send).toHaveBeenCalledWith('Assignment not found');
    });

    it('sends 200 with the updated assignment', async () => {
      const updated = { _id: 'a1', email: 'x@example.com' };
      models.WeeklySummaryEmailAssignment.findOneAndUpdate.mockResolvedValue(updated);

      await controller.updateWeeklySummaryEmailAssignment(
        { params: { id: 'a1' }, body: { email: 'x@example.com' } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(updated);
    });

    it('sends 500 with the error when the update fails', async () => {
      const error = new Error('update failed');
      models.WeeklySummaryEmailAssignment.findOneAndUpdate.mockRejectedValue(error);

      await controller.updateWeeklySummaryEmailAssignment(
        { params: { id: 'a1' }, body: { email: 'x@example.com' } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith(error);
    });
  });
});
