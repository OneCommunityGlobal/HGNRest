jest.mock('../../models/userProfile', () => ({ find: jest.fn() }));
jest.mock('../../models/notification', () => ({ insertMany: jest.fn() }));
const User = require('../../models/userProfile');
const Notification = require('../../models/notification');
const notifyFailure = require('../pinterestFailure');

it('alerts each active Owner about uncertain publication without leaking credentials', async () => {
  User.find.mockResolvedValue([{ _id: 'first' }, { _id: 'second' }]);
  await notifyFailure('Garden', true);
  expect(User.find).toHaveBeenCalledWith({ role: 'Owner', isActive: true }, '_id');
  const [rows] = Notification.insertMany.mock.calls[0];
  expect(rows.map((row) => row.recipient)).toEqual(['first', 'second']);
  expect(rows[0].message).toContain('Check Pinterest before retrying');
});
