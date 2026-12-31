const express = require('express');
const mongoose = require('mongoose');
const { ProfileNote } = require('../models/profileNote');
const createController = require('../controllers/profileNotesController');

const isId = (value) => typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value);

function handle(handler) {
  return (req, res, next) =>
    Promise.resolve()
      .then(() => handler(req, res, next))
      .catch(next);
}

// Mount beneath the authenticated /userProfile/:subjectId/notes route.
module.exports = function profileNotesRouter({
  users,
  canEditNotes,
  canDeleteNotes = async () => false,
  notes = ProfileNote,
}) {
  const router = express.Router({ mergeParams: true });
  const controller = createController(notes);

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
      let canDelete;
      try {
        const target = isSubject
          ? actor
          : await users.findById(subject).select('email role').lean();
        if (!target) return res.sendStatus(403);
        [canEdit, canDelete] = await Promise.all([
          canEditNotes(actor, target, isSubject),
          canDeleteNotes(actor, target, isSubject),
        ]);
      } catch {
        // A failed profile, grant, or reportee lookup cannot authorize Notes access.
        return res.sendStatus(403);
      }
      if (!isSubject && !canEdit && !canDelete) return res.sendStatus(403);
      res.locals.profileNotes = { actorId, subjectId: subject, isSubject, canEdit, canDelete };
      return next();
    }),
  );

  router.get('/summary', handle(controller.getSummary));
  router.get('/', handle(controller.listNotes));
  router.get('/audit', handle(controller.getHistory));
  router.post('/', handle(controller.createNote));
  router.patch('/:noteId', handle(controller.editNote));
  router.delete('/:noteId', handle(controller.deleteNote));
  router.post('/read', handle(controller.acknowledgeNotes));

  // Keep database errors and sensitive request context out of the app-wide error handler.
  router.use((_error, _req, res, _next) => res.sendStatus(500));

  return router;
};
