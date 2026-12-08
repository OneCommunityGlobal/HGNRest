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
