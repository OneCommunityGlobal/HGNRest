const { once } = require('events');
const express = require('express');
const request = require('supertest');
const { Types } = require('mongoose');
const createRouter = require('../../routes/profileNotesRouter');

test('acknowledgment is independent across viewers and becomes stale after editing', async () => {
  const subjectId = new Types.ObjectId().toHexString();
  const editorId = new Types.ObjectId().toHexString();
  const noteId = new Types.ObjectId().toHexString();
  const record = { _id: noteId, revision: 2, readRevisions: {}, classification: 'negative' };
  const users = {
    findById: () => ({ select: () => ({ lean: async () => ({ isActive: true }) }) }),
  };
  const notes = {
    exists: async () => true,
    distinct: async (_field, filter) => {
      const path = filter.$expr.$lt[0].$ifNull[0];
      return (record.readRevisions[path.slice('$readRevisions.'.length)] || 0) < record.revision
        ? [record.classification]
        : [];
    },
    bulkWrite: async (operations) => {
      operations.forEach(({ updateOne }) => {
        const { filter } = updateOne;
        if (
          filter.subjectId.toHexString() === subjectId &&
          filter._id === noteId &&
          filter.revision === record.revision
        ) {
          const [[path, revision]] = Object.entries(updateOne.update.$max);
          const viewer = path.slice('readRevisions.'.length);
          record.readRevisions[viewer] = Math.max(record.readRevisions[viewer] || 0, revision);
        }
      });
    },
  };

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { requestorId: req.get('X-Fixture-Viewer') };
    next();
  });
  app.use(
    '/api/userProfile/:subjectId/notes',
    createRouter({ users, notes, canEditNotes: async () => true }),
  );
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const endpoint = `/api/userProfile/${subjectId}/notes`;
    const editorSummary = () =>
      request(server).get(`${endpoint}/summary`).set('X-Fixture-Viewer', editorId);
    const acknowledge = (viewer, revision) =>
      request(server)
        .post(`${endpoint}/read`)
        .set('X-Fixture-Viewer', viewer)
        .send({ notes: [{ id: noteId, revision }] });

    await editorSummary().expect('Cache-Control', 'private, no-store').expect(200, {
      hasNotes: true,
      unreadClassification: 'negative',
      canEdit: true,
    });
    const subjectSummary = () =>
      request(server).get(`${endpoint}/summary`).set('X-Fixture-Viewer', subjectId);
    await acknowledge(subjectId, 1).expect(204);
    expect((await editorSummary()).body.unreadClassification).toBe('negative');
    await acknowledge(subjectId, 2).expect(204);
    expect((await subjectSummary()).body.unreadClassification).toBeNull();
    expect((await editorSummary()).body.unreadClassification).toBe('negative');
    await acknowledge(editorId, 2).expect(204);
    expect((await editorSummary()).body.unreadClassification).toBeNull();
    record.revision += 1;
    expect((await editorSummary()).body.unreadClassification).toBe('negative');
    expect((await subjectSummary()).body.unreadClassification).toBe('negative');
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
    });
  }
});

test('a failed note write returns a private generic error without forwarding sensitive details', async () => {
  const subjectId = new Types.ObjectId().toHexString();
  const actorId = new Types.ObjectId().toHexString();
  const users = {
    findById: () => ({ select: () => ({ lean: async () => ({ isActive: true }) }) }),
  };
  const notes = {
    create: jest.fn().mockRejectedValue(new Error('sensitive note body from a database error')),
  };
  const unexpectedError = jest.fn();
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { requestorId: actorId };
    next();
  });
  app.use(
    '/api/userProfile/:subjectId/notes',
    createRouter({ users, notes, canEditNotes: async () => true }),
  );
  app.use((error, _req, res, _next) => {
    unexpectedError(error);
    res.sendStatus(500);
  });
  await request(app)
    .post(`/api/userProfile/${subjectId}/notes`)
    .send({ body: 'sensitive note body', classification: 'negative', confirmed: true })
    .expect('Cache-Control', 'private, no-store')
    .expect(500, 'Internal Server Error');
  expect(notes.create).toHaveBeenCalledTimes(1);
  expect(unexpectedError).not.toHaveBeenCalled();
});

test.each(['target profile', 'permission or reportee'])(
  'denies Notes and summary without consulting notes when the %s lookup rejects',
  async (lookup) => {
    const actorId = new Types.ObjectId().toHexString();
    const subjectId = new Types.ObjectId().toHexString();
    const users = {
      findById: (id) => ({
        select: () => ({
          lean: async () => {
            if (String(id) === actorId) return { isActive: true, role: 'Manager' };
            if (lookup === 'target profile') throw new Error('Private lookup failure');
            return { email: 'subject@example.test' };
          },
        }),
      }),
    };
    const notes = { exists: jest.fn(), distinct: jest.fn(), find: jest.fn() };
    const app = express();
    app.use((req, _res, next) => {
      req.user = { requestorId: actorId };
      next();
    });
    app.use(
      '/api/userProfile/:subjectId/notes',
      createRouter({
        users,
        notes,
        canEditNotes: async () => {
          throw new Error('Private lookup failure');
        },
      }),
    );
    const endpoint = `/api/userProfile/${subjectId}/notes`;
    await Promise.all(
      [endpoint, `${endpoint}/summary`, `${endpoint}/audit`].map((path) =>
        request(app)
          .get(path)
          .expect('Cache-Control', 'private, no-store')
          .expect(403, 'Forbidden'),
      ),
    );
    expect(notes.exists).not.toHaveBeenCalled();
    expect(notes.distinct).not.toHaveBeenCalled();
    expect(notes.find).not.toHaveBeenCalled();
  },
);
