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
const DELETION_FIELDS =
  'body classification createdBy createdAt editedBy updatedAt deletedBy deletedAt';
const NOTE_FIELDS = 'body classification createdBy editedBy createdAt updatedAt revision';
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

function noteDetails(query, fields = NOTE_FIELDS) {
  return query.select(fields).populate('createdBy editedBy', 'firstName lastName').lean();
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
      const target = { _id: noteId, subjectId, deletedAt: null, createdBy: actorId };
      const note = await noteDetails(
        notes.findOneAndUpdate(
          { ...target, revision: req.body.revision },
          {
            $set: { ...content, editedBy: actorId, confirmedAt: new Date() },
            $inc: { revision: 1 },
          },
          { new: true, runValidators: true },
        ),
      );
      if (note) return res.json(note);
      return res.sendStatus((await notes.exists(target)) ? HTTP_CONFLICT : 404);
    }),
  );

  router.delete(
    '/:noteId',
    handle(async (req, res) => {
      const { actorId, subjectId, canDelete } = res.locals.profileNotes;
      if (!canDelete) return res.sendStatus(403);
      const { noteId } = req.params;
      const revision = req.body?.revision;
      if (!isId(noteId) || !isRevision(revision)) return res.sendStatus(400);

      const target = { _id: noteId, subjectId, deletedAt: null };
      const deleted = await notes.findOneAndUpdate(
        { ...target, revision },
        { $set: { deletedAt: new Date(), deletedBy: actorId }, $inc: { revision: 1 } },
        { timestamps: false },
      );
      if (deleted) return res.sendStatus(HTTP_NO_CONTENT);
      return res.sendStatus((await notes.exists(target)) ? HTTP_CONFLICT : 404);
    }),
  );

  router.post(
    '/read',
    handle(async (req, res) => {
      const { subjectId, actorId } = res.locals.profileNotes;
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
            filter: acknowledgementFilter(subjectId, id, revision, actorId),
            update: { $max: { [`readRevisions.${actorId}`]: revision } },
            timestamps: false,
          },
        })),
      );
      return res.sendStatus(HTTP_NO_CONTENT);
    }),
  );
}

function registerAudit(router, notes) {
  router.get(
    '/audit',
    handle(async (req, res) => {
      const { canDelete, subjectId } = res.locals.profileNotes;
      if (!canDelete) return res.sendStatus(403);
      const { before } = req.query;
      if (before !== undefined && !isId(before)) return res.sendStatus(400);
      const filter = { subjectId, deletedAt: { $ne: null } };
      if (before) filter._id = { $lt: before };
      const records = await notes
        .find(filter)
        .select(DELETION_FIELDS)
        .populate('createdBy editedBy deletedBy', 'firstName lastName')
        .sort({ _id: -1 })
        .limit(PAGE_SIZE + 1)
        .lean();
      return res.json({
        notes: records.slice(0, PAGE_SIZE),
        nextCursor: records.length > PAGE_SIZE ? records[PAGE_SIZE - 1]._id : null,
      });
    }),
  );
}

// Mount beneath the authenticated /userProfile/:subjectId/notes route.
module.exports = function profileNotesRouter({ users, canEditNotes, notes = ProfileNote }) {
  const router = express.Router({ mergeParams: true });

  router.use(
    handle(async (req, res, next) => {
      res.set('Cache-Control', 'private, no-store');
      const requestorId = req.user?.requestorId;
      const { subjectId } = req.params;
      if (!isId(requestorId)) return res.sendStatus(401);
      const actorId = requestorId.toLowerCase();
      if (!isId(subjectId)) return res.sendStatus(400);

      const subject = new mongoose.Types.ObjectId(subjectId);
      const isSubject = subject.equals(actorId);
      const actor = await users.findById(actorId).select('role isActive permissions email').lean();
      if (!actor?.isActive) return res.sendStatus(403);
      let canEdit;
      try {
        const target = isSubject
          ? actor
          : await users.findById(subject).select('email role').lean();
        canEdit = Boolean(target) && (await canEditNotes(actor, target, isSubject));
      } catch {
        // A failed profile, grant, or reportee lookup cannot authorize Notes access.
        return res.sendStatus(403);
      }
      if (!isSubject && !canEdit) return res.sendStatus(403);
      const canDelete = actor.role === 'Owner';
      res.locals.profileNotes = { actorId, subjectId: subject, isSubject, canEdit, canDelete };
      return next();
    }),
  );

  router.get(
    '/summary',
    handle(async (_req, res) => {
      const { subjectId, actorId, canEdit, canDelete } = res.locals.profileNotes;
      const [exists, unread, deleted] = await Promise.all([
        notes.exists({ subjectId, deletedAt: null }),
        notes.distinct('classification', {
          deletedAt: null,
          subjectId,
          $expr: { $lt: [{ $ifNull: [`$readRevisions.${actorId}`, 0] }, '$revision'] },
        }),
        canDelete && notes.exists({ subjectId, deletedAt: { $ne: null } }),
      ]);
      return res.json({
        hasNotes: Boolean(exists),
        unreadClassification: highestUnreadClassification(unread),
        canEdit,
        ...(canDelete ? { canDelete, hasDeletedNotes: Boolean(deleted) } : {}),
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
      const { actorId, subjectId, canEdit } = res.locals.profileNotes;
      const filter = { subjectId, deletedAt: null };
      if (classification) filter.classification = classification;
      if (before) filter._id = { $lt: before };
      const records = await noteDetails(
        notes
          .find(filter)
          .sort({ _id: -1 })
          .limit(PAGE_SIZE + 1),
        `${NOTE_FIELDS} readRevisions.${actorId}`,
      );
      const page = records.slice(0, PAGE_SIZE);
      return res.json({
        notes: page.map(({ readRevisions, ...note }) => ({
          ...note,
          acknowledgedRevision: readRevisions?.[actorId] ?? 0,
          canEdit: canEdit && String(note.createdBy?._id) === actorId,
        })),
        nextCursor: records.length > PAGE_SIZE ? page[PAGE_SIZE - 1]._id : null,
      });
    }),
  );

  registerAudit(router, notes);
  registerNoteMutations(router, notes);

  // Keep database errors and sensitive request context out of the app-wide error handler.
  router.use((_error, _req, res, _next) => res.sendStatus(500));

  return router;
};
