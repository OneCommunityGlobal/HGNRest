const { once } = require('events');
const express = require('express');
const request = require('supertest');
const { Types } = require('mongoose');
const createRouter = require('../../routes/profileNotesRouter');

test('an authenticated subject clears only the displayed revision for all viewers', async () => {
  const subjectId = new Types.ObjectId().toHexString();
  const editorId = new Types.ObjectId().toHexString();
  const noteId = new Types.ObjectId().toHexString();
  const record = { _id: noteId, revision: 2, acknowledgedRevision: 0, classification: 'negative' };
  const users = {
    findById: () => ({ select: () => ({ lean: async () => ({ isActive: true }) }) }),
  };
  const notes = {
    exists: async () => true,
    distinct: async () =>
      record.acknowledgedRevision < record.revision ? [record.classification] : [],
    bulkWrite: async (operations) => {
      operations.forEach(({ updateOne }) => {
        const { filter } = updateOne;
        if (
          filter.subjectId.toHexString() === subjectId &&
          filter._id === noteId &&
          filter.revision === record.revision &&
          record.acknowledgedRevision < filter.acknowledgedRevision.$lt
        ) {
          Object.assign(record, updateOne.update.$set);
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
    await acknowledge(editorId, 2).expect(403);
    await acknowledge(subjectId, 1).expect(204);
    expect((await editorSummary()).body.unreadClassification).toBe('negative');
    await acknowledge(subjectId, 2).expect(204);
    expect((await editorSummary()).body.unreadClassification).toBeNull();
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
    });
  }
});
