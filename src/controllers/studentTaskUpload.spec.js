jest.mock('../utilities/AzureBlobImages', () => ({ uploadFileToAzureBlobStorage: jest.fn() }));

const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const EducationTask = require('../models/educationTask');
const { uploadFileToAzureBlobStorage } = require('../utilities/AzureBlobImages');
const studentTaskController = require('./studentTaskController');

const taskId = '507f1f77bcf86cd799439011';
const studentId = '65cf6c3706d8ac105827bb2e';
const url = 'https://example.com/submission.pdf';
let req;
let res;
let task;
let uploadFile;

beforeEach(() => {
  req = {
    params: { taskId },
    header: jest.fn().mockReturnValue('test-token'),
    body: {},
    file: { originalname: 'submission.pdf', mimetype: 'application/pdf', size: 100 },
  };
  res = { status: jest.fn().mockReturnThis(), json: jest.fn(), send: jest.fn() };
  task = {
    type: 'write',
    status: 'in_progress',
    loggedHours: 2,
    suggestedTotalHours: 5,
    uploadUrls: ['https://example.com/previous.pdf'],
    save: jest.fn().mockResolvedValue(),
  };
  jest.spyOn(jwt, 'verify').mockReturnValue({ userid: studentId });
  jest.spyOn(EducationTask, 'findOne').mockResolvedValue(task);
  jest.spyOn(console, 'error').mockImplementation(() => {});
  uploadFileToAzureBlobStorage.mockResolvedValue(url);
  uploadFile = studentTaskController().uploadFile;
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

test.each(['assigned', 'in_progress'])(
  'persists completion only after uploading an %s write task',
  async (status) => {
    task.status = status;
    uploadFileToAzureBlobStorage.mockImplementation(async () => {
      expect(task.status).toBe(status);
      expect(task.save).not.toHaveBeenCalled();
      return url;
    });
    task.save.mockImplementation(async () => {
      expect(task.status).toBe('completed');
      expect(task.loggedHours).toBe(2);
      expect(task.completedAt).toEqual(expect.any(Number));
      expect(task.uploadUrls).toEqual(['https://example.com/previous.pdf', url]);
    });
    await uploadFile(req, res);
    expect(uploadFileToAzureBlobStorage).toHaveBeenCalledWith(
      req.file,
      expect.stringContaining(`tasks/${taskId}/${studentId}/submission.pdf-`),
    );
    expect(task.save).toHaveBeenCalledTimes(1);
    expect(res.json).toHaveBeenCalledWith({
      upload: expect.objectContaining({
        kind: 'file',
        url,
        name: 'submission.pdf',
        size: 100,
        mimeType: 'application/pdf',
      }),
      message: 'File uploaded successfully!',
      url,
      status: 'completed',
      loggedHours: 2,
      suggestedTotalHours: 5,
      completedAt: task.completedAt,
      uploadUrls: task.uploadUrls,
    });
  },
);

test('rejects invalid authentication before accessing tasks', async () => {
  jwt.verify.mockImplementation(() => {
    throw new Error('Invalid token');
  });
  await uploadFile(req, res);
  expect(res.status).toHaveBeenCalledWith(401);
  expect(res.json).toHaveBeenCalledWith({ error: 'Invalid token' });
  expect(EducationTask.findOne).not.toHaveBeenCalled();
  expect(uploadFileToAzureBlobStorage).not.toHaveBeenCalled();
});

test('uses token ownership and rejects tasks not owned by the authenticated user', async () => {
  req.body.studentId = taskId;
  EducationTask.findOne.mockResolvedValue(null);
  await uploadFile(req, res);
  expect(EducationTask.findOne).toHaveBeenCalledWith({
    _id: mongoose.Types.ObjectId(taskId),
    studentId: mongoose.Types.ObjectId(studentId),
  });
  expect(res.status).toHaveBeenCalledWith(404);
  expect(res.json).toHaveBeenCalledWith({ error: 'Task not found' });
  expect(uploadFileToAzureBlobStorage).not.toHaveBeenCalled();
  expect(task.save).not.toHaveBeenCalled();
});

test.each([
  ['read', 'assigned'],
  ['practice', 'assigned'],
  ['quiz', 'assigned'],
  ['project', 'assigned'],
  ['write', 'completed'],
  ['write', 'graded'],
  ['write', 'unknown'],
])('rejects ineligible %s tasks with status %s', async (type, status) => {
  Object.assign(task, { type, status });
  await uploadFile(req, res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(uploadFileToAzureBlobStorage).not.toHaveBeenCalled();
  expect(task.save).not.toHaveBeenCalled();
});

test.each([undefined, null, -1, NaN, Infinity])(
  'rejects invalid suggested hours %s',
  async (hours) => {
    task.suggestedTotalHours = hours;
    await uploadFile(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(uploadFileToAzureBlobStorage).not.toHaveBeenCalled();
    expect(task.save).not.toHaveBeenCalled();
  },
);

test.each([
  { size: 10 * 1024 * 1024 + 1, mimetype: 'application/pdf' },
  { size: 100, mimetype: 'application/javascript' },
  undefined,
])('rejects invalid or missing files without completing', async (file) => {
  req.file = file;
  await uploadFile(req, res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(uploadFileToAzureBlobStorage).not.toHaveBeenCalled();
  expect(task.save).not.toHaveBeenCalled();
  expect(task.status).toBe('in_progress');
});

test.each(['reject', 'empty'])(
  'does not complete or save when storage returns %s',
  async (failure) => {
    if (failure === 'reject')
      uploadFileToAzureBlobStorage.mockRejectedValue(new Error('Storage failed'));
    else uploadFileToAzureBlobStorage.mockResolvedValue(null);
    await uploadFile(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(task.save).not.toHaveBeenCalled();
    expect(task.status).toBe('in_progress');
    expect(task.loggedHours).toBe(2);
    expect(task.completedAt).toBeUndefined();
    expect(task.uploadUrls).toHaveLength(1);
  },
);

test('does not report success if completion persistence fails', async () => {
  task.save.mockRejectedValue(new Error('Save failed'));
  await uploadFile(req, res);
  expect(res.status).toHaveBeenCalledWith(500);
  expect(res.json).toHaveBeenCalledWith({ error: 'Internal Server Error. Upload failed' });
});

test('preserves link submissions and supports a zero hours target', async () => {
  req.file = undefined;
  req.body.url = url;
  task.suggestedTotalHours = 0;
  await uploadFile(req, res);
  expect(uploadFileToAzureBlobStorage).not.toHaveBeenCalled();
  expect(task.save).toHaveBeenCalledTimes(1);
  expect(res.json).toHaveBeenCalledWith(
    expect.objectContaining({ status: 'completed', loggedHours: 2, url }),
  );
});

test.each([
  ['file', 0],
  ['file', 2],
  ['file', 7],
  ['url', 0],
  ['url', 2],
  ['url', 7],
])('preserves %s submission actual hours of %s', async (submission, hours) => {
  task.loggedHours = hours;
  if (submission === 'url') {
    req.file = undefined;
    req.body.url = url;
  }
  task.save.mockImplementation(async () => {
    expect(task.loggedHours).toBe(hours);
    expect(task.status).toBe('completed');
    expect(task.completedAt).toEqual(expect.any(Number));
    expect(task.uploadUrls).toContain(url);
  });
  await uploadFile(req, res);
  expect(task.save).toHaveBeenCalledTimes(1);
  expect(res.json).toHaveBeenCalledWith(
    expect.objectContaining({ loggedHours: hours, status: 'completed', url }),
  );
});

test.each([
  [{ size: 10 * 1024 * 1024 + 1, mimetype: 'application/pdf' }, 'File size exceeds 10 MB limit'],
  [
    { size: 100, mimetype: 'application/javascript' },
    'Invalid file type. Only PDF, DOCX, TXT, and images are allowed.',
  ],
])('returns JSON error for invalid files', async (file, error) => {
  req.file = file;
  await uploadFile(req, res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(res.json).toHaveBeenCalledWith({ error });
});

test('rejects invalid URL submissions without completing or saving', async () => {
  req.file = undefined;
  req.body.url = 'invalid-url';
  await uploadFile(req, res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(res.json).toHaveBeenCalledWith({ error: 'Please enter a valid url' });
  expect(task.save).not.toHaveBeenCalled();
  expect(task.loggedHours).toBe(2);
  expect(task.status).toBe('in_progress');
});

describe('upload metadata', () => {
  test('stores file name, size, type and time alongside uploadUrls', async () => {
    await uploadFile(req, res);
    expect(task.uploads).toHaveLength(1);
    expect(task.uploads[0]).toMatchObject({
      kind: 'file',
      url,
      name: 'submission.pdf',
      size: 100,
      mimeType: 'application/pdf',
      uploadedAt: expect.any(Date),
    });
    expect(task.uploadUrls).toEqual(['https://example.com/previous.pdf', url]);
  });

  test('stores link submissions with their comment', async () => {
    req.file = undefined;
    req.body = { url, comment: '  my blog post  ' };
    await uploadFile(req, res);
    expect(task.uploads[0]).toMatchObject({
      kind: 'link',
      url,
      name: url,
      comment: 'my blog post',
    });
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        upload: expect.objectContaining({ kind: 'link', comment: 'my blog post' }),
      }),
    );
  });

  test('does not record metadata when the upload is rejected', async () => {
    req.file = { size: 100, mimetype: 'application/javascript' };
    await uploadFile(req, res);
    expect(task.uploads).toBeUndefined();
    expect(task.save).not.toHaveBeenCalled();
  });
});

describe('getTaskUploads', () => {
  let getTaskUploads;
  const mockFindOne = (value) => {
    const lean = jest.fn().mockResolvedValue(value);
    const select = jest.fn().mockReturnValue({ lean });
    EducationTask.findOne.mockReturnValue({ select });
    return { select, lean };
  };

  beforeEach(() => {
    getTaskUploads = studentTaskController().getTaskUploads;
    req = { params: { taskId }, body: { requestor: { requestorId: studentId } } };
  });

  test('returns saved uploads newest first, scoped to the authenticated student', async () => {
    const { select } = mockFindOne({
      uploads: [
        {
          _id: 'a1',
          kind: 'file',
          url: 'https://blob/tasks/x/old.pdf-1',
          name: 'old.pdf',
          size: 10,
          mimeType: 'application/pdf',
          uploadedAt: new Date('2026-12-01'),
        },
        {
          _id: 'a2',
          kind: 'link',
          url: 'https://example.com/post',
          name: 'https://example.com/post',
          comment: 'see this',
          uploadedAt: new Date('2026-12-05'),
        },
      ],
      uploadUrls: ['https://blob/tasks/x/old.pdf-1', 'https://example.com/post'],
    });

    await getTaskUploads(req, res);

    expect(EducationTask.findOne).toHaveBeenCalledWith({
      _id: mongoose.Types.ObjectId(taskId),
      studentId: mongoose.Types.ObjectId(studentId),
    });
    expect(select).toHaveBeenCalledWith('uploads uploadUrls');
    expect(res.status).toHaveBeenCalledWith(200);
    const body = res.json.mock.calls[0][0];
    expect(body.taskId).toBe(taskId);
    expect(body.uploads.map((u) => u.id)).toEqual(['a2', 'a1']);
    expect(body.uploads[0]).toMatchObject({ kind: 'link', comment: 'see this' });
    expect(body.uploads[1]).toMatchObject({ kind: 'file', name: 'old.pdf', size: 10 });
  });

  test('includes older submissions that only exist in uploadUrls', async () => {
    const blobUrl =
      'https://acct.blob.core.windows.net/c/tasks/t1/s1/essay%20final.pdf-1764547200000';
    mockFindOne({ uploadUrls: [blobUrl, 'https://docs.example.com/x'] });

    await getTaskUploads(req, res);

    const { uploads } = res.json.mock.calls[0][0];
    expect(uploads).toHaveLength(2);
    expect(uploads[0]).toMatchObject({
      kind: 'file',
      url: blobUrl,
      name: 'essay final.pdf',
      uploadedAt: new Date(1764547200000),
    });
    expect(uploads[1]).toMatchObject({ kind: 'link', url: 'https://docs.example.com/x' });
  });

  test('returns an empty list when nothing has been uploaded', async () => {
    mockFindOne({ uploads: [], uploadUrls: [] });
    await getTaskUploads(req, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ taskId, uploads: [] });
  });

  test('returns 400 for an invalid task id without querying', async () => {
    req.params.taskId = 'upload';
    await getTaskUploads(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Invalid task ID' });
    expect(EducationTask.findOne).not.toHaveBeenCalled();
  });

  test('returns 401 when there is no authenticated user', async () => {
    req.body = {};
    await getTaskUploads(req, res);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(EducationTask.findOne).not.toHaveBeenCalled();
  });

  test('returns 404 when the task does not belong to the student', async () => {
    mockFindOne(null);
    await getTaskUploads(req, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ error: 'Task not found' });
  });

  test('returns 500 when the database fails', async () => {
    EducationTask.findOne.mockReturnValue({
      select: () => ({ lean: jest.fn().mockRejectedValue(new Error('DB down')) }),
    });
    await getTaskUploads(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'Failed to load uploaded documents' });
  });
});

describe('development file storage', () => {
  const originalEnv = process.env;
  beforeEach(() => {
    process.env = { ...originalEnv, NODE_ENV: 'development', LOCAL_TASK_FILES: 'true' };
    delete process.env.AZURE_STORAGE_CONNECTION_STRING;
    delete process.env.AZURE_STORAGE_CONTAINER_NAME;
    req.file.buffer = Buffer.from('local file contents');
    res.sendStatus = jest.fn();
    res.set = jest.fn().mockReturnThis();
    res.attachment = jest.fn().mockReturnThis();
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('saves locally, reloads history and checks ownership before downloading', async () => {
    const controller = studentTaskController();
    await uploadFile(req, res);
    expect(uploadFileToAzureBlobStorage).not.toHaveBeenCalled();
    const { url: localUrl } = task.uploads[0];
    expect(localUrl).toMatch(/^local-task:/);
    req.params.fileId = localUrl.slice('local-task:'.length);
    req.user = { requestorId: studentId };
    const query = (result) => ({ select: () => ({ lean: async () => result }) });
    try {
      EducationTask.findOne.mockReturnValue(query(task));
      await controller.getTaskUploads(req, res);
      expect(res.json).toHaveBeenLastCalledWith(
        expect.objectContaining({
          uploads: expect.arrayContaining([expect.objectContaining({ url: localUrl })]),
        }),
      );
      await controller.downloadLocalFile(req, res);
      expect(EducationTask.findOne).toHaveBeenLastCalledWith({
        _id: taskId,
        studentId,
        uploads: { $elemMatch: { kind: 'file', url: localUrl } },
      });
      expect(res.send).toHaveBeenCalledWith(req.file.buffer);
      EducationTask.findOne.mockReturnValue(query(null));
      await controller.downloadLocalFile(req, res);
      expect(res.sendStatus).toHaveBeenCalledWith(404);
      expect(res.send).toHaveBeenCalledTimes(1);
    } finally {
      const fs = require('fs').promises;
      await fs.unlink(`.local-task-files/${req.params.fileId}`);
    }
  });

  it('keeps production on Azure even with the local flag', async () => {
    process.env.NODE_ENV = 'production';
    await uploadFile(req, res);
    expect(uploadFileToAzureBlobStorage).toHaveBeenCalled();
  });
});
