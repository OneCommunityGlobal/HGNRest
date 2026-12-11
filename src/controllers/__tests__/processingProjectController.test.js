const processingProjectController = require('../processingProjectController');

const createRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.send = jest.fn().mockReturnValue(res);
  return res;
};

const validBody = {
  item_name: 'Tomatoes',
  process_name: 'Canning',
  quantity: 20,
  unit: 'kg',
  batches: 4,
  supplies_quantity: 40,
  supplies_type: 'Jars',
  scheduled_date: '2026-12-20',
  priority: 'High',
};

describe('processingProjectController', () => {
  let ProcessingProject;
  let saveMock;
  let controller;
  let consoleErrorSpy;

  beforeEach(() => {
    saveMock = jest.fn().mockResolvedValue();
    // Mock model: works with `new ProcessingProject(data)` and static `find`
    ProcessingProject = jest.fn().mockImplementation(function (data) {
      Object.assign(this, data);
      this.save = saveMock;
    });
    ProcessingProject.find = jest.fn();
    controller = processingProjectController(ProcessingProject);
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.clearAllMocks();
    consoleErrorSpy.mockRestore();
  });

  describe('postProject', () => {
    it('creates the project and returns 201 with it', async () => {
      const res = createRes();

      await controller.postProject({ body: validBody }, res);

      expect(ProcessingProject).toHaveBeenCalledWith(validBody);
      expect(saveMock).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.send).toHaveBeenCalledWith(expect.objectContaining(validBody));
    });

    it('only passes the known fields to the model', async () => {
      const res = createRes();

      await controller.postProject({ body: { ...validBody, extra: 'ignored' } }, res);

      expect(ProcessingProject.mock.calls[0][0]).not.toHaveProperty('extra');
      expect(res.status).toHaveBeenCalledWith(201);
    });

    it.each(['item_name', 'process_name', 'quantity'])(
      'returns 400 when %s is missing',
      async (field) => {
        const res = createRes();
        const body = { ...validBody };
        delete body[field];

        await controller.postProject({ body }, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.send).toHaveBeenCalledWith({
          error: 'Item name, process name, and quantity are required.',
        });
        expect(ProcessingProject).not.toHaveBeenCalled();
      },
    );

    it('returns 400 when quantity is 0', async () => {
      const res = createRes();

      await controller.postProject({ body: { ...validBody, quantity: 0 } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(saveMock).not.toHaveBeenCalled();
    });

    it('returns 500 when saving fails', async () => {
      const error = new Error('Database down');
      saveMock.mockRejectedValue(error);
      const res = createRes();

      await controller.postProject({ body: validBody }, res);

      expect(consoleErrorSpy).toHaveBeenCalledWith(error);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith({ error: 'Internal Server Error' });
    });
  });

  describe('getProjects', () => {
    it('returns 200 with all projects sorted by scheduled_date ascending', async () => {
      const projects = [{ item_name: 'Beans' }, { item_name: 'Corn' }];
      const sortMock = jest.fn().mockResolvedValue(projects);
      ProcessingProject.find.mockReturnValue({ sort: sortMock });
      const res = createRes();

      await controller.getProjects({}, res);

      expect(ProcessingProject.find).toHaveBeenCalledWith();
      expect(sortMock).toHaveBeenCalledWith({ scheduled_date: 1 });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(projects);
    });

    it('returns 200 with an empty list when there are no projects', async () => {
      ProcessingProject.find.mockReturnValue({ sort: jest.fn().mockResolvedValue([]) });
      const res = createRes();

      await controller.getProjects({}, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith([]);
    });

    it('returns 500 when the query fails', async () => {
      const error = new Error('Database down');
      ProcessingProject.find.mockReturnValue({ sort: jest.fn().mockRejectedValue(error) });
      const res = createRes();

      await controller.getProjects({}, res);

      expect(consoleErrorSpy).toHaveBeenCalledWith(error);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith({ error: 'Internal Server Error' });
    });
  });
});
