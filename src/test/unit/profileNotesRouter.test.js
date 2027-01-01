const { Types } = require('mongoose');
const createRouter = require('../../routes/profileNotesRouter');

const actorId = new Types.ObjectId().toHexString();
const subjectId = new Types.ObjectId();
const noteId = new Types.ObjectId().toHexString();

function setup({
  canEdit = true,
  active = true,
  role = 'Manager',
  canDelete = false,
  notes = {},
} = {}) {
  const users = {
    findById: () => ({ select: () => ({ lean: async () => ({ isActive: active, role }) }) }),
  };
  const router = createRouter({
    users,
    canEditNotes: async (_actor, _target, isSubject) => canEdit && !isSubject,
    canDeleteNotes: async () => canDelete,
    notes,
  });
  return async (method, path, { viewer = actorId, body, query } = {}) => {
    const req = {
      user: viewer ? { requestorId: viewer } : undefined,
      params: { subjectId: subjectId.toHexString(), noteId },
      body,
      query,
    };
    const res = {
      locals: {},
      set: jest.fn(),
      sendStatus: jest.fn(),
      json: jest.fn(),
      status: jest.fn().mockReturnThis(),
    };
    const next = jest.fn();
    await router.stack[0].handle(req, res, next);
    if (next.mock.calls[0]?.[0]) throw next.mock.calls[0][0];
    if (next.mock.calls.length) {
      const layer = router.stack.find(({ route }) => route?.path === path && route.methods[method]);
      await layer.route.stack[0].handle(req, res, (error) => {
        throw error;
      });
    }
    return res;
  };
}

test('denies unauthenticated and unauthorized viewers', async () => {
  const request = setup({ canEdit: false });
  expect((await request('get', '/summary', { viewer: null })).sendStatus).toHaveBeenCalledWith(401);
  expect((await request('get', '/summary')).sendStatus).toHaveBeenCalledWith(403);
});

test('subjects cannot delete their own notes', async () => {
  const request = setup();
  const response = await request('delete', '/:noteId', {
    viewer: subjectId.toHexString(),
    body: { revision: 2 },
  });
  expect(response.sendStatus).toHaveBeenCalledWith(403);
});

test('deletes across the correct subject and expected revision only', async () => {
  const findOneAndUpdate = jest.fn().mockResolvedValue({ _id: noteId });
  const request = setup({ canDelete: true, notes: { findOneAndUpdate } });
  const response = await request('delete', '/:noteId', { body: { revision: 2 } });
  expect(response.sendStatus).toHaveBeenCalledWith(204);
  expect(findOneAndUpdate).toHaveBeenCalledWith(
    { _id: noteId, subjectId, deletedAt: null, revision: 2 },
    { $set: { deletedAt: expect.any(Date), deletedBy: actorId }, $inc: { revision: 1 } },
    { timestamps: false },
  );
});

test('returns a conflict for a stale delete on a live note', async () => {
  const request = setup({
    canDelete: true,
    notes: { findOneAndUpdate: async () => null, exists: async () => true },
  });
  expect(
    (await request('delete', '/:noteId', { body: { revision: 2 } })).sendStatus,
  ).toHaveBeenCalledWith(409);
});

test('records the displayed revision against the authenticated viewer only', async () => {
  const bulkWrite = jest.fn().mockResolvedValue({});
  const request = setup({ notes: { bulkWrite } });
  const body = { notes: [{ id: noteId, revision: 2 }] };
  expect((await request('post', '/read', { body })).sendStatus).toHaveBeenCalledWith(204);
  expect(bulkWrite).toHaveBeenCalledWith([
    {
      updateOne: {
        filter: {
          _id: noteId,
          subjectId,
          deletedAt: null,
          revision: 2,
          $expr: { $lt: [{ $ifNull: [`$readRevisions.${actorId}`, 0] }, 2] },
        },
        update: { $max: { [`readRevisions.${actorId}`]: 2 } },
        timestamps: false,
      },
    },
  ]);
});

function queryResult(record) {
  const query = {
    select: jest.fn().mockReturnThis(),
    populate: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(record),
  };
  return query;
}

test('denies history to a delete-only viewer and permits an editor without delete access', async () => {
  const find = jest.fn().mockReturnValue(queryResult([]));
  const populate = jest.fn();
  const deleteOnly = setup({ canEdit: false, canDelete: true, notes: { find } });
  expect((await deleteOnly('get', '/audit')).sendStatus).toHaveBeenCalledWith(403);
  expect(find).not.toHaveBeenCalled();
  const editor = setup({ notes: { find, populate } });
  expect((await editor('get', '/audit', { query: {} })).json).toHaveBeenCalledWith({
    notes: [],
    nextCursor: null,
  });
  expect(find).toHaveBeenCalledWith({ subjectId });
  expect(
    (await editor('delete', '/:noteId', { body: { revision: 2 } })).sendStatus,
  ).toHaveBeenCalledWith(403);
});

test('returns the most severe unread classification across live notes', async () => {
  const distinct = jest.fn().mockResolvedValue(['positive', 'negative', 'neutral']);
  const request = setup({ notes: { distinct, exists: async () => true } });
  expect((await request('get', '/summary')).json).toHaveBeenCalledWith({
    hasNotes: true,
    unreadClassification: 'negative',
    canEdit: true,
  });
  expect(distinct).toHaveBeenCalledWith('classification', {
    subjectId,
    deletedAt: null,
    $expr: { $lt: [{ $ifNull: [`$readRevisions.${actorId}`, 0] }, '$revision'] },
  });
});

test('lists filtered live notes for the selected subject', async () => {
  const record = { _id: noteId, classification: 'neutral' };
  const find = jest.fn().mockReturnValue(queryResult([record]));
  const request = setup({ notes: { find } });
  const response = await request('get', '/', { query: { classification: 'neutral' } });
  expect(find).toHaveBeenCalledWith({ subjectId, deletedAt: null, classification: 'neutral' });
  expect(response.json).toHaveBeenCalledWith({
    notes: [{ ...record, acknowledgedRevision: 0, canEdit: false }],
    nextCursor: null,
  });
});

test('requires confirmation and sets the creator from the signed-in identity', async () => {
  const create = jest.fn().mockResolvedValue({ _id: noteId });
  const record = { _id: noteId, body: 'A note', classification: 'positive' };
  const request = setup({ notes: { create, findById: () => queryResult(record) } });
  const body = { body: '  A note  ', classification: 'positive', createdBy: 'untrusted' };
  expect((await request('post', '/', { body })).sendStatus).toHaveBeenCalledWith(400);
  expect(create).not.toHaveBeenCalled();
  const response = await request('post', '/', { body: { ...body, confirmed: true } });
  expect(response.status).toHaveBeenCalledWith(201);
  expect(create).toHaveBeenCalledWith({
    body: record.body,
    classification: record.classification,
    subjectId,
    createdBy: actorId,
    confirmedAt: expect.any(Date),
  });
});

test('edits only the submitted revision and records the editor', async () => {
  const record = { _id: noteId, body: 'Edited note', revision: 3 };
  const findOneAndUpdate = jest.fn().mockReturnValue(queryResult(record));
  const request = setup({ notes: { findOneAndUpdate } });
  const response = await request('patch', '/:noteId', {
    body: { body: 'Edited note', classification: 'negative', revision: 2, confirmed: true },
  });
  expect(response.json).toHaveBeenCalledWith(record);
  expect(findOneAndUpdate).toHaveBeenCalledWith(
    { _id: noteId, subjectId, deletedAt: null, revision: 2, createdBy: actorId },
    {
      $set: {
        body: 'Edited note',
        classification: 'negative',
        editedBy: actorId,
        confirmedAt: expect.any(Date),
      },
      $inc: { revision: 1 },
      $push: { edits: { actor: actorId, at: expect.any(Date) } },
    },
    { new: true, runValidators: true },
  );
});

test('rejects an inactive subject before fetching notes', async () => {
  const find = jest.fn();
  const request = setup({ active: false, notes: { find } });
  const response = await request('get', '/', { viewer: subjectId.toHexString() });
  expect(response.sendStatus).toHaveBeenCalledWith(403);
  expect(find).not.toHaveBeenCalled();
});

test('rejects a subject trying to create a note on their own profile', async () => {
  const create = jest.fn();
  const request = setup({ notes: { create } });
  const response = await request('post', '/', {
    viewer: subjectId.toHexString(),
    body: { body: 'Fixture', classification: 'neutral', confirmed: true },
  });
  expect(response.sendStatus).toHaveBeenCalledWith(403);
  expect(create).not.toHaveBeenCalled();
});

test('returns 404 for an edit targeting a note outside the profile', async () => {
  const findOneAndUpdate = jest.fn().mockReturnValue(queryResult(null));
  const exists = jest.fn().mockResolvedValue(false);
  const request = setup({ notes: { findOneAndUpdate, exists } });
  const response = await request('patch', '/:noteId', {
    body: { body: 'Fixture', classification: 'neutral', revision: 1, confirmed: true },
  });
  const filter = { _id: noteId, subjectId, deletedAt: null, createdBy: actorId };
  expect(findOneAndUpdate).toHaveBeenCalledWith(
    { ...filter, revision: 1 },
    expect.any(Object),
    expect.any(Object),
  );
  expect(exists).toHaveBeenCalledWith(filter);
  expect(response.sendStatus).toHaveBeenCalledWith(404);
});
