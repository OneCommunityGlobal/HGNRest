/* eslint-disable import/order, import/newline-after-import */
const express = require('express');
const mongoose = require('mongoose');
const request = require('supertest');
jest.mock('../controllers/educatorController', () => () => ({
  assignTasks: jest.fn(),
  assignAtoms: jest.fn(),
  publishEvaluationResults: jest.fn(),
}));
jest.mock('../models/lessonPlan', () => {
  const Model = jest.fn();
  Model.find = jest.fn();
  Model.findById = jest.fn();
  Model.findOneAndUpdate = jest.fn();
  return Model;
});
jest.mock('../models/activity', () => ({}));
jest.mock('../models/educationTask', () => ({ bulkWrite: jest.fn() }));
jest.mock('../models/userProfile', () => ({}));
jest.mock('../models/lessonPlanLog', () => ({ create: jest.fn() }));

const LessonPlan = require('../models/lessonPlan');
const EducationTask = require('../models/educationTask');
const LessonPlanLog = require('../models/lessonPlanLog');
const router = require('./educatorRouter');

const creator = '507f1f77bcf86cd799439011';
const baseUrl = '/api/educator/lesson-plans';
const records = [
  { _id: '507f1f77bcf86cd799439021', title: 'Math' },
  { _id: '507f1f77bcf86cd799439022', title: 'Science' },
  { _id: '507f1f77bcf86cd799439023', title: 'History' },
];
// Mirror the global JWT middleware's replacement of untrusted request identity.
const appFor = (role = 'Educator', requestorId = creator) => {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.body.requestor = role ? { role, requestorId } : undefined;
    next();
  });
  app.use('/api/educator', router);
  return app;
};
let query;
beforeEach(() => {
  jest.resetAllMocks();
  query = {
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    hint: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(records),
  };
  LessonPlan.find.mockReturnValue(query);
});
afterEach(() => {
  jest.restoreAllMocks();
  expect(EducationTask.bulkWrite).not.toHaveBeenCalled();
  expect(LessonPlanLog.create).not.toHaveBeenCalled();
  expect(LessonPlan.findOneAndUpdate).not.toHaveBeenCalled();
});

describe('GET lesson-plan export options', () => {
  test('returns only IDs and titles with default bounded indexed ordering', async () => {
    query.lean.mockResolvedValue([{ ...records[0], createdBy: creator, description: 'private' }]);
    const response = await request(appFor()).get(baseUrl).expect(200);
    expect(response.body).toEqual({ items: [records[0]], nextCursor: null });
    expect(LessonPlan.find).toHaveBeenCalledWith({
      createdBy: new mongoose.Types.ObjectId(creator),
    });
    expect(query.select).toHaveBeenCalledWith('_id title');
    expect(query.sort).toHaveBeenCalledWith({ _id: 1 });
    expect(query.hint).toHaveBeenCalledWith({ _id: 1 });
    expect(query.limit).toHaveBeenCalledWith(51);
  });

  test.each(['Administrator', 'Owner'])('%s can list all plans', async (role) => {
    await request(appFor(role)).get(baseUrl).expect(200);
    expect(LessonPlan.find).toHaveBeenCalledWith({});
  });

  test('does not accept an educator ownership override', async () => {
    await request(appFor())
      .get(baseUrl)
      .query({ createdBy: records[0]._id, role: 'Owner' })
      .expect(200);
    expect(LessonPlan.find).toHaveBeenCalledWith({
      createdBy: new mongoose.Types.ObjectId(creator),
    });
  });

  test.each(['Student', 'Volunteer', 'Manager'])('rejects %s', async (role) => {
    await request(appFor(role)).get(baseUrl).expect(403);
    expect(LessonPlan.find).not.toHaveBeenCalled();
  });

  test('rejects a missing trusted identity', async () => {
    await request(appFor(null)).get(baseUrl).expect(401);
    expect(LessonPlan.find).not.toHaveBeenCalled();
  });

  test('rejects an invalid trusted user ID', async () => {
    await request(appFor('Educator', 'invalid')).get(baseUrl).expect(401);
    expect(LessonPlan.find).not.toHaveBeenCalled();
  });

  test.each([{ $ne: null }, { $gt: '' }, [creator], null, 123])(
    'rejects non-string identity %j before querying',
    async (requestorId) => {
      await request(appFor('Educator', requestorId)).get(baseUrl).expect(401);
      expect(LessonPlan.find).not.toHaveBeenCalled();
    },
  );

  test('ignores query operators attempting to override ownership', async () => {
    await request(appFor()).get(`${baseUrl}?createdBy[$ne]=null&$where=true`).expect(200);
    expect(LessonPlan.find).toHaveBeenCalledWith({
      createdBy: new mongoose.Types.ObjectId(creator),
    });
  });

  test('uses the last returned ID as an exclusive cursor and ends with null', async () => {
    const first = await request(appFor()).get(baseUrl).query({ limit: '2' }).expect(200);
    expect(first.body).toEqual({ items: records.slice(0, 2), nextCursor: records[1]._id });
    expect(query.limit).toHaveBeenCalledWith(3);
    query.lean.mockResolvedValue([records[2]]);
    const last = await request(appFor())
      .get(baseUrl)
      .query({ limit: '2', cursor: first.body.nextCursor })
      .expect(200);
    expect(last.body).toEqual({ items: [records[2]], nextCursor: null });
    const filter = LessonPlan.find.mock.calls[1][0];
    expect(String(filter._id.$gt)).toBe(records[1]._id);
    expect(filter.createdBy).toBeInstanceOf(mongoose.Types.ObjectId);
    expect(String(filter.createdBy)).toBe(creator);
    expect(filter._id.$gt).toBeInstanceOf(mongoose.Types.ObjectId);
  });

  test('returns an empty final page', async () => {
    query.lean.mockResolvedValue([]);
    const response = await request(appFor()).get(baseUrl).expect(200);
    expect(response.body).toEqual({ items: [], nextCursor: null });
  });

  test.each(['0', '-1', '101', '1.5', 'abc', '', '1e2', ' 2', '9007199254740993'])(
    'rejects invalid limit %j',
    async (limit) => {
      await request(appFor()).get(baseUrl).query({ limit }).expect(400);
      expect(LessonPlan.find).not.toHaveBeenCalled();
    },
  );

  test.each(['', 'invalid', '507f1f77bcf86cd79943902z'])(
    'rejects invalid cursor %j',
    async (cursor) => {
      await request(appFor()).get(baseUrl).query({ cursor }).expect(400);
      expect(LessonPlan.find).not.toHaveBeenCalled();
    },
  );

  test.each([
    'limit=1&limit=2',
    'limit[x]=2',
    'cursor[x]=a',
    'cursor[$gt]=507f1f77bcf86cd799439021',
    'cursor[$ne]=null',
    'limit[$gt]=0',
    'cursor=507f1f77bcf86cd799439021&cursor=507f1f77bcf86cd799439022',
  ])('rejects non-scalar pagination: %s', async (suffix) => {
    await request(appFor()).get(`${baseUrl}?${suffix}`).expect(400);
    expect(LessonPlan.find).not.toHaveBeenCalled();
  });

  test.each([1, 100])('accepts page-size boundary %i', async (limit) => {
    await request(appFor()).get(baseUrl).query({ limit }).expect(200);
    expect(query.limit).toHaveBeenCalledWith(limit + 1);
  });

  test('returns a safe error on database failure and logs diagnostics', async () => {
    const error = new Error('internal database details');
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    query.lean.mockRejectedValue(error);
    const response = await request(appFor()).get(baseUrl).expect(500);
    expect(response.body).toEqual({ error: 'Unable to load lesson plans' });
    expect(log).toHaveBeenCalledWith('Unable to load lesson plans:', error);
  });
});
