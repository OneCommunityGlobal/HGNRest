const express = require('express');
const request = require('supertest');

jest.mock('../../utilities/permissions', () => ({ hasPermission: jest.fn() }));
jest.mock('../../models/pinterestGuidance', () => ({ findById: jest.fn(), updateOne: jest.fn() }));
jest.mock('../../models/pinterestSchedule', () => ({ find: jest.fn() }));
jest.mock('../../utilities/pinterestFailure', () => jest.fn());
const { hasPermission } = require('../../utilities/permissions');
const Guidance = require('../../models/pinterestGuidance');
const Schedule = require('../../models/pinterestSchedule');
const router = require('../socialMediaRouter');

const app = express();
app.use(express.json());
app.use((req, res, next) => {
  req.user = { role: req.header('role') };
  next();
});
app.use(router);
beforeEach(() => {
  jest.clearAllMocks();
  hasPermission.mockResolvedValue(true);
});
it('allows only Owners to edit shared guidance', async () => {
  await request(app)
    .put('/pinterest/guidance')
    .set('role', 'Volunteer')
    .send({ text: 'Tips' })
    .expect(403);
  expect(Guidance.updateOne).not.toHaveBeenCalled();
  await request(app)
    .put('/pinterest/guidance')
    .set('role', 'Owner')
    .send({ text: ' Tips ' })
    .expect(200, { text: 'Tips' });
  expect(Guidance.updateOne).toHaveBeenCalledWith(
    { _id: 'pinterest' },
    { $set: { text: 'Tips' } },
    expect.objectContaining({ upsert: true }),
  );
});
it('rejects empty tips and denies unauthorized reads', async () => {
  await request(app)
    .put('/pinterest/guidance')
    .set('role', 'Owner')
    .send({ text: ' ' })
    .expect(400);
  hasPermission.mockResolvedValue(false);
  await request(app).get('/pinterest/guidance').expect(403);
});
it('polls for failed entries without fetching image data', async () => {
  Schedule.find.mockResolvedValue([]);
  await request(app).get('/pinterest/failures').expect(200, []);
  expect(Schedule.find).toHaveBeenCalledWith({ status: 'failed' }, '_id lastError');
});
