jest.mock('../models/intermediateTask', () => {
  const Model = jest.fn();
  Model.find = jest.fn();
  Model.findById = jest.fn();
  Model.findByIdAndUpdate = jest.fn();
  Model.findByIdAndDelete = jest.fn();
  return Model;
});
jest.mock('../models/educationTask', () => ({
  findById: jest.fn(),
  findByIdAndUpdate: jest.fn(),
}));

const IntermediateTask = require('../models/intermediateTask');
const EducationTask = require('../models/educationTask');
const controller = require('./intermediateTaskController')();

const parentTaskId = '507f1f77bcf86cd799439011';
const savedTask = { _id: '507f1f77bcf86cd799439099', title: 'Read chapter' };
let res;

beforeEach(() => {
  jest.resetAllMocks();
  res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
});

const expectNoQueries = () => {
  [EducationTask, IntermediateTask].forEach((model) =>
    Object.values(model)
      .filter(jest.isMockFunction)
      .forEach((query) => expect(query).not.toHaveBeenCalled()),
  );
};

describe('invalid IDs', () => {
  test.each([1, '1', 'twelve-chars', { $ne: null }])(
    'createIntermediateTask rejects parent ID %p',
    async (id) => {
      await controller.createIntermediateTask({ body: { parentTaskId: id, title: 'Test' } }, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'Invalid parent task ID' });
      expectNoQueries();
    },
  );

  test('getIntermediateTasksByParent rejects a demo ID', async () => {
    await controller.getIntermediateTasksByParent({ params: { taskId: '1' } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Invalid parent task ID' });
    expectNoQueries();
  });

  test.each(['getIntermediateTaskById', 'updateIntermediateTask', 'deleteIntermediateTask'])(
    '%s rejects a malformed ID',
    async (method) => {
      await controller[method]({ params: { id: '1' }, body: {} }, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'Invalid intermediate task ID' });
      expectNoQueries();
    },
  );
});

describe('valid parent IDs', () => {
  test('creates a sub-task linked to the parent', async () => {
    EducationTask.findById.mockResolvedValue({ _id: parentTaskId });
    IntermediateTask.mockImplementation(() => ({ save: jest.fn().mockResolvedValue(savedTask) }));
    IntermediateTask.findById.mockReturnValue({ populate: jest.fn().mockResolvedValue(savedTask) });

    await controller.createIntermediateTask({ body: { parentTaskId, title: 'Read chapter' } }, res);

    expect(IntermediateTask).toHaveBeenCalledWith(
      expect.objectContaining({ parent_task_id: parentTaskId, title: 'Read chapter' }),
    );
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith(savedTask);
  });

  test('returns the sub-tasks of the parent', async () => {
    EducationTask.findById.mockResolvedValue({ _id: parentTaskId });
    IntermediateTask.find.mockReturnValue({
      populate: jest.fn().mockReturnThis(),
      sort: jest.fn().mockResolvedValue([savedTask]),
    });

    await controller.getIntermediateTasksByParent({ params: { taskId: parentTaskId } }, res);

    expect(IntermediateTask.find).toHaveBeenCalledWith({ parent_task_id: parentTaskId });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith([savedTask]);
  });

  test('returns 404 when the parent does not exist', async () => {
    EducationTask.findById.mockResolvedValue(null);
    await controller.getIntermediateTasksByParent({ params: { taskId: parentTaskId } }, res);
    expect(res.status).toHaveBeenCalledWith(404);
  });
});
