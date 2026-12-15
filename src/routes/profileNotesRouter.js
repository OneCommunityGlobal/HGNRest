const express = require('express');
const mongoose = require('mongoose');
const { ProfileNote, CLASSIFICATIONS, MAX_BODY_LENGTH } = require('../models/profileNote');
const {
  acknowledgementFilter,
  highestUnreadClassification,
} = require('../utilities/profileNoteUnread');

const HTTP_NO_CONTENT = 204;
const HTTP_CONFLICT = 409;
const PAGE_SIZE = 25;
const MAX_ACKNOWLEDGEMENTS = 25;
const NOTE_FIELDS =
  'body classification createdBy editedBy createdAt updatedAt revision acknowledgedRevision';
const isId = (value) => typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value);
const isRevision = (value) => Number.isSafeInteger(value) && value >= 1;

function noteContent(input) {
  const body = typeof input?.body === 'string' ? input.body.trim() : '';
  if (!body || body.length > MAX_BODY_LENGTH || !CLASSIFICATIONS.includes(input.classification)) {
    return null;
  }
  return { body, classification: input.classification };
}

function handle(handler) {
  return (req, res, next) =>
    Promise.resolve()
      .then(() => handler(req, res, next))
      .catch(next);
}

function noteDetails(query) {
  return query.select(NOTE_FIELDS).populate('createdBy editedBy', 'firstName lastName').lean();
}

function registerNoteMutations(router, notes) {
  router.post(
    '/',
    handle(async (req, res) => {
      const { actorId, subjectId, canEdit } = res.locals.profileNotes;
      if (!canEdit) return res.sendStatus(403);
      const content = noteContent(req.body);
      if (!content || req.body.confirmed !== true) return res.sendStatus(400);
      const note = await notes.create({
        ...content,
        subjectId,
        createdBy: actorId,
        confirmedAt: new Date(),
      });
      return res.status(201).json(await noteDetails(notes.findById(note._id)));
    }),
  );

  router.patch(
    '/:noteId',
    handle(async (req, res) => {
      const { actorId, subjectId, canEdit } = res.locals.profileNotes;
      if (!canEdit) return res.sendStatus(403);
      const { noteId } = req.params;
      const content = noteContent(req.body);
      if (
        !isId(noteId) ||
        !content ||
        !isRevision(req.body.revision) ||
        req.body.confirmed !== true
      ) {
        return res.sendStatus(400);
      }
      const note = await noteDetails(
        notes.findOneAndUpdate(
          { _id: noteId, subjectId, deletedAt: null, revision: req.body.revision },
          {
            $set: { ...content, editedBy: actorId, confirmedAt: new Date() },
            $inc: { revision: 1 },
          },
          { new: true, runValidators: true },
        ),
      );
      if (note) return res.json(note);
      return res.sendStatus(
        (await notes.exists({ _id: noteId, subjectId, deletedAt: null })) ? HTTP_CONFLICT : 404,
      );
    }),
  );

  router.delete(
    '/:noteId',
    handle(async (req, res) => {
      const { actorId, subjectId, canEdit } = res.locals.profileNotes;
      if (!canEdit) return res.sendStatus(403);
      const { noteId } = req.params;
      const revision = req.body?.revision;
      if (!isId(noteId) || !isRevision(revision)) return res.sendStatus(400);

      const target = { _id: noteId, subjectId, deletedAt: null };
      const deleted = await notes.findOneAndUpdate(
        { ...target, revision },
        { $set: { deletedAt: new Date(), deletedBy: actorId }, $inc: { revision: 1 } },
      );
      if (deleted) return res.sendStatus(HTTP_NO_CONTENT);
      return res.sendStatus((await notes.exists(target)) ? HTTP_CONFLICT : 404);
    }),
  );

  router.post(
    '/read',
    handle(async (req, res) => {
      const { subjectId, isSubject } = res.locals.profileNotes;
      if (!isSubject) return res.sendStatus(403);
      const entries = req.body?.notes;
      if (
        !Array.isArray(entries) ||
        !entries.length ||
        entries.length > MAX_ACKNOWLEDGEMENTS ||
        entries.some((entry) => !isId(entry?.id) || !isRevision(entry.revision))
      ) {
        return res.sendStatus(400);
      }
      await notes.bulkWrite(
        entries.map(({ id, revision }) => ({
          updateOne: {
            filter: acknowledgementFilter(subjectId, id, revision),
            update: { $set: { acknowledgedRevision: revision } },
            timestamps: false,
          },
        })),
      );
      return res.sendStatus(HTTP_NO_CONTENT);
    }),
  );
}

// Mount beneath the authenticated /userProfile/:subjectId/notes route.
module.exports = function profileNotesRouter({ users, canEditNotes, notes = ProfileNote }) {
  const router = express.Router({ mergeParams: true });

  router.use(
    handle(async (req, res, next) => {
      res.set('Cache-Control', 'private, no-store');
      const actorId = req.user?.requestorId;
      const { subjectId } = req.params;
      if (!isId(actorId)) return res.sendStatus(401);
      if (!isId(subjectId)) return res.sendStatus(400);

      const subject = new mongoose.Types.ObjectId(subjectId);
      const isSubject = subject.equals(actorId);
      const actor = await users.findById(actorId).select('role isActive permissions email').lean();
      if (!actor?.isActive) return res.sendStatus(403);
      const target = isSubject ? actor : await users.findById(subject).select('email').lean();
      const canEdit = !isSubject && Boolean(target) && (await canEditNotes(actor, target));
      if (!isSubject && !canEdit) return res.sendStatus(403);
      res.locals.profileNotes = { actorId, subjectId: subject, isSubject, canEdit };
      return next();
    }),
  );

  router.get(
    '/summary',
    handle(async (_req, res) => {
      const { subjectId, canEdit } = res.locals.profileNotes;
      const [exists, unread] = await Promise.all([
        notes.exists({ subjectId, deletedAt: null }),
        notes.distinct('classification', {
          deletedAt: null,
          subjectId,
          $expr: { $lt: ['$acknowledgedRevision', '$revision'] },
        }),
      ]);
      return res.json({
        hasNotes: Boolean(exists),
        unreadClassification: highestUnreadClassification(unread),
        canEdit,
      });
    }),
  );

  router.get(
    '/',
    handle(async (req, res) => {
      const { classification, before } = req.query;
      if (
        (classification !== undefined && !CLASSIFICATIONS.includes(classification)) ||
        (before !== undefined && !isId(before))
      )
        return res.sendStatus(400);
      const filter = { subjectId: res.locals.profileNotes.subjectId, deletedAt: null };
      if (classification) filter.classification = classification;
      if (before) filter._id = { $lt: before };
      const records = await noteDetails(
        notes
          .find(filter)
          .sort({ _id: -1 })
          .limit(PAGE_SIZE + 1),
      );
      const page = records.slice(0, PAGE_SIZE);
      return res.json({
        notes: page,
        nextCursor: records.length > PAGE_SIZE ? page[PAGE_SIZE - 1]._id : null,
      });
    }),
  );

  registerNoteMutations(router, notes);

  // Keep database errors and sensitive request context out of the app-wide error handler.
  router.use((_error, _req, res, _next) => res.sendStatus(500));

  return router;
};
