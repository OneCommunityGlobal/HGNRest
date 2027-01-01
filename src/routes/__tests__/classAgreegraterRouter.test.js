const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');

const mockController = {
  getStudentsInGroup: jest.fn(),
  computeStudentScore: jest.fn(),
  performanceCategory: jest.fn(() => 'Good'),
  computeGroupPerformance: jest.fn(),
  listClassesForRequestor: jest.fn(),
};
jest.mock('../../controllers/ClassAggregation/classAggregationController', () => mockController);

const router = require('../classAgreegraterRouter');

const CLASS_ID = '69633b10e0c9a86e145b4ffc';

const buildApp = (requestor) => {
  const app = express();
  app.use((req, _res, next) => {
    req.body = requestor ? { requestor } : {};
    next();
  });
  app.use('/educator/reports', router);
  return app;
};

const setFakeDb = (group) => {
  const fakeDb = {
    collection: (name) => ({
      findOne: async () => (name === 'studentgroups' ? group : null),
    }),
  };
  Object.defineProperty(mongoose.connection, 'db', { value: fakeDb, configurable: true });
};

describe('classAgreegraterRouter', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    console.error.mockRestore();
  });

  it('GET /classes returns 401 without a logged-in user', async () => {
    const res = await request(buildApp(null)).get('/educator/reports/classes');

    expect(res.status).toBe(401);
    expect(mockController.listClassesForRequestor).not.toHaveBeenCalled();
  });

  it('GET /classes returns the classes for the requestor', async () => {
    const requestor = { requestorId: 'u1', role: 'Educator' };
    const classes = [{ classId: CLASS_ID, className: 'Math', totalStudents: 2 }];
    mockController.listClassesForRequestor.mockResolvedValue(classes);

    const res = await request(buildApp(requestor)).get('/educator/reports/classes');

    expect(res.status).toBe(200);
    expect(res.body).toEqual(classes);
    expect(mockController.listClassesForRequestor).toHaveBeenCalledWith(requestor);
  });

  it('GET /classes returns 500 when loading the classes fails', async () => {
    mockController.listClassesForRequestor.mockRejectedValue(new Error('db down'));

    const res = await request(buildApp({ requestorId: 'u1' })).get('/educator/reports/classes');

    expect(res.status).toBe(500);
  });

  it('GET /class/:classId reports "No data" when no student has a score yet', async () => {
    setFakeDb({ _id: CLASS_ID, name: 'Math' });
    mockController.getStudentsInGroup.mockResolvedValue([]);
    mockController.computeGroupPerformance.mockResolvedValue(null);

    const res = await request(buildApp({ requestorId: 'u1' })).get(
      `/educator/reports/class/${CLASS_ID}`,
    );

    expect(res.status).toBe(200);
    expect(res.body.classPerformance).toBeNull();
    expect(res.body.performanceCategory).toBe('No data');
    expect(mockController.performanceCategory).not.toHaveBeenCalled();
  });

  it('GET /class/:classId returns 404 for an unknown class', async () => {
    setFakeDb(null);

    const res = await request(buildApp({ requestorId: 'u1' })).get(
      `/educator/reports/class/${CLASS_ID}`,
    );

    expect(res.status).toBe(404);
  });
});
