const userProfileController = require('../userProfileController');

// user = the signed-in person, body = what the request sends
const run = async (user, body = {}) => {
  const model = { updateMany: jest.fn().mockResolvedValue({ nModified: 3 }) };
  const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
  await userProfileController(model).postClearProjectHistory({ user, body }, res);
  return { model, status: res.status.mock.calls };
};

describe('postClearProjectHistory', () => {
  it.each([
    ['a Volunteer', { role: 'Volunteer' }],
    ['a Manager', { role: 'Manager' }],
    ['an Administrator', { role: 'Administrator' }],
    ['a person who is not signed in', undefined],
  ])('refuses %s, whatever role the request sends', async (_name, user) => {
    const { model, status } = await run(user, { requestor: { role: 'Owner' } });

    expect(status).toEqual([[403]]);
    expect(model.updateMany).not.toHaveBeenCalled();
  });

  it('clears the project history of all users for an Owner', async () => {
    const { model, status } = await run({ role: 'Owner' });

    expect(status).toEqual([[200]]);
    expect(model.updateMany).toHaveBeenCalledWith({}, { $set: { projectHistory: [] } });
  });
});
