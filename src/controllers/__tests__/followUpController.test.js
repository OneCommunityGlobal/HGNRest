const followUpController = require('../followUpController');

const mockRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.send = jest.fn().mockReturnValue(res);
  return res;
};

describe('followUpController.setFollowUp', () => {
  const params = { userId: 'u1', taskId: 't1' };

  it('saves markedComplete for a done (check mark) box', async () => {
    const saved = { followUpCheck: true, markedComplete: true };
    const model = { findOneAndUpdate: jest.fn().mockResolvedValue(saved) };
    const res = mockRes();
    const body = {
      followUpCheck: true,
      markedComplete: true,
      followUpPercentageDeadline: 80,
      acceptedPercentage: 80,
    };

    await followUpController(model).setFollowUp({ params, body }, res);

    expect(model.findOneAndUpdate).toHaveBeenCalledWith({ userId: 'u1', taskId: 't1' }, body, {
      new: true,
      upsert: true,
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith(saved);
  });

  it('still accepts a body without markedComplete', async () => {
    const model = { findOneAndUpdate: jest.fn().mockResolvedValue({}) };
    const res = mockRes();

    await followUpController(model).setFollowUp(
      { params, body: { followUpCheck: true, followUpPercentageDeadline: 0 } },
      res,
    );

    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('rejects a non-boolean markedComplete', async () => {
    const model = { findOneAndUpdate: jest.fn() };
    const res = mockRes();

    await followUpController(model).setFollowUp(
      {
        params,
        body: { followUpCheck: true, markedComplete: 'yes', followUpPercentageDeadline: 10 },
      },
      res,
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(model.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ['a number', 90, 200],
    ['null (cleared)', null, 200],
    ['a string', '90', 400],
  ])(
    'accepts or rejects acknowledgedPercentage as %s',
    async (_, acknowledgedPercentage, status) => {
      const model = { findOneAndUpdate: jest.fn().mockResolvedValue({}) };
      const res = mockRes();

      await followUpController(model).setFollowUp(
        {
          params,
          body: { followUpCheck: true, followUpPercentageDeadline: 90, acknowledgedPercentage },
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(status);
    },
  );
});

describe('followUpController.setFollowUp (more validation and errors)', () => {
  const params = { userId: 'u1', taskId: 't1' };

  it('rejects a non-boolean followUpCheck', async () => {
    const model = { findOneAndUpdate: jest.fn() };
    const res = mockRes();

    await followUpController(model).setFollowUp(
      { params, body: { followUpCheck: 'true', followUpPercentageDeadline: 50 } },
      res,
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.send).toHaveBeenCalledWith('bad request');
    expect(model.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('rejects a body without followUpPercentageDeadline', async () => {
    const model = { findOneAndUpdate: jest.fn() };
    const res = mockRes();

    await followUpController(model).setFollowUp({ params, body: { followUpCheck: true } }, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(model.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('returns 500 with the error when the update fails', async () => {
    const error = new Error('Database down');
    const model = { findOneAndUpdate: jest.fn().mockRejectedValue(error) };
    const res = mockRes();

    await followUpController(model).setFollowUp(
      { params, body: { followUpCheck: true, followUpPercentageDeadline: 50 } },
      res,
    );

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.send).toHaveBeenCalledWith(error);
  });
});

describe('followUpController.getFollowups', () => {
  it('groups follow-ups by userId and returns them keyed by user', async () => {
    const userA = { toString: () => 'userA' };
    const userB = { toString: () => 'userB' };
    const entriesA = [{ taskId: 't1' }, { taskId: 't2' }];
    const entriesB = [{ taskId: 't3' }];
    const model = {
      aggregate: jest.fn().mockResolvedValue([
        { userId: userA, entries: entriesA },
        { userId: userB, entries: entriesB },
      ]),
    };
    const res = mockRes();

    await followUpController(model).getFollowups({}, res);

    expect(model.aggregate).toHaveBeenCalledWith([
      { $group: { _id: '$userId', entries: { $push: '$$ROOT' } } },
      { $project: { _id: 0, userId: '$_id', entries: 1 } },
    ]);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith({ userA: entriesA, userB: entriesB });
  });

  it('returns an empty object when there are no follow-ups', async () => {
    const model = { aggregate: jest.fn().mockResolvedValue([]) };
    const res = mockRes();

    await followUpController(model).getFollowups({}, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith({});
  });

  it('returns 500 with the error when the aggregation fails', async () => {
    const error = new Error('Database down');
    const model = { aggregate: jest.fn().mockRejectedValue(error) };
    const res = mockRes();

    await followUpController(model).getFollowups({}, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.send).toHaveBeenCalledWith(error);
  });
});
