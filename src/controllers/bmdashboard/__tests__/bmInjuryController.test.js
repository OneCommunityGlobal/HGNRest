const mongoose = require('mongoose');
// The model must be mocked before the controller loads it
jest.mock('../../../models/bmdashboard/buildingProject', () => ({ findById: jest.fn() }));
const buildingProject = require('../../../models/bmdashboard/buildingProject');
const injuryController = require('../bmInjuryController');

const makeRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.send = jest.fn().mockReturnValue(res);
  return res;
};

const projectId = new mongoose.Types.ObjectId().toString();
const validBody = {
  projectId,
  date: '2026-11-20',
  injuryType: 'Cut',
  department: 'Welding',
  severity: 'Minor',
  count: 2,
};

const mockProject = (project) => {
  buildingProject.findById.mockReturnValue({ select: jest.fn().mockResolvedValue(project) });
};

describe('bmInjuryController.postInjury', () => {
  let model;
  let controller;

  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    model = { create: jest.fn() };
    controller = injuryController(model);
    buildingProject.findById.mockReset();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('saves a valid injury with the project name', async () => {
    mockProject({ name: 'Building 1' });
    model.create.mockResolvedValue({ _id: 'injury1', ...validBody });
    const res = makeRes();

    await controller.postInjury({ body: validBody }, res);

    expect(model.create).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId,
        projectName: 'Building 1',
        injuryType: 'Cut',
        department: 'Welding',
        severity: 'Minor',
        count: 2,
      }),
    );
    expect(res.status).toHaveBeenCalledWith(201);
  });

  it('defaults the count to 1 when it is not sent', async () => {
    mockProject({ name: 'Building 1' });
    model.create.mockResolvedValue({});
    const res = makeRes();
    const bodyWithoutCount = { ...validBody };
    delete bodyWithoutCount.count;

    await controller.postInjury({ body: bodyWithoutCount }, res);

    expect(model.create).toHaveBeenCalledWith(expect.objectContaining({ count: 1 }));
    expect(res.status).toHaveBeenCalledWith(201);
  });

  it.each([
    [{ projectId: 'not-an-id' }, 'Invalid projectId'],
    [{ date: 'not-a-date' }, 'A valid injury date is required'],
    [{ date: '2999-01-01' }, 'Injury date cannot be in the future'],
    [{ injuryType: 'Sprain' }, 'Injury type must be one of'],
    [{ department: 'Painting' }, 'Work category must be one of'],
    [{ severity: 'Severe' }, 'Severity must be one of'],
    [{ count: 0 }, 'Count must be a whole number'],
    [{ count: 1.5 }, 'Count must be a whole number'],
  ])('rejects an invalid injury (%o)', async (override, message) => {
    const res = makeRes();

    await controller.postInjury({ body: { ...validBody, ...override } }, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.send).toHaveBeenCalledWith({ error: expect.stringContaining(message) });
    expect(model.create).not.toHaveBeenCalled();
  });

  it('returns 404 when the project does not exist', async () => {
    mockProject(null);
    const res = makeRes();

    await controller.postInjury({ body: validBody }, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(model.create).not.toHaveBeenCalled();
  });

  it('returns 500 when saving fails', async () => {
    mockProject({ name: 'Building 1' });
    model.create.mockRejectedValue(new Error('db down'));
    const res = makeRes();

    await controller.postInjury({ body: validBody }, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.send).toHaveBeenCalledWith({ error: 'Failed to log the injury' });
  });
});
