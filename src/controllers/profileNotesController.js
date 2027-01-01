const { CLASSIFICATIONS, MAX_BODY_LENGTH } = require('../models/profileNote');
const {
  acknowledgementFilter,
  highestUnreadClassification,
} = require('../utilities/profileNoteUnread');

const HTTP_NO_CONTENT = 204;
const HTTP_CONFLICT = 409;
const PAGE_SIZE = 25;
const MAX_ACKNOWLEDGEMENTS = 25;
const HISTORY_FIELDS =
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

function noteDetails(query, fields = NOTE_FIELDS) {
  return query.select(fields).populate('createdBy editedBy', 'firstName lastName').lean();
}

async function createNote(notes, req, res) {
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
}

async function editNote(notes, req, res) {
  const { actorId, subjectId, canEdit } = res.locals.profileNotes;
  if (!canEdit) return res.sendStatus(403);
  const { noteId } = req.params;
  const content = noteContent(req.body);
  if (!isId(noteId) || !content || !isRevision(req.body.revision) || req.body.confirmed !== true) {
    return res.sendStatus(400);
  }
  const target = { _id: noteId, subjectId, deletedAt: null, createdBy: actorId };
  const editedAt = new Date();
  const note = await noteDetails(
    notes.findOneAndUpdate(
      { ...target, revision: req.body.revision },
      {
        $set: { ...content, editedBy: actorId, confirmedAt: editedAt },
        $push: { edits: { actor: actorId, at: editedAt } },
        $inc: { revision: 1 },
      },
      { new: true, runValidators: true },
    ),
  );
  if (note) return res.json(note);
  return res.sendStatus((await notes.exists(target)) ? HTTP_CONFLICT : 404);
}

async function deleteNote(notes, req, res) {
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
}

async function acknowledgeNotes(notes, req, res) {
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
}

async function getHistory(notes, req, res) {
  const { canEdit, subjectId } = res.locals.profileNotes;
  if (!canEdit) return res.sendStatus(403);
  const { before } = req.query;
  if (before !== undefined && !isId(before)) return res.sendStatus(400);
  const filter = { subjectId };
  if (before) filter._id = { $lt: before };
  const records = await notes
    .find(filter)
    .select(HISTORY_FIELDS)
    .select('+edits')
    .populate('createdBy editedBy deletedBy', 'firstName lastName')
    .sort({ _id: -1 })
    .limit(PAGE_SIZE + 1)
    .lean();
  const page = records.slice(0, PAGE_SIZE);
  await notes.populate(page, { path: 'edits.actor', select: 'firstName lastName' });
  return res.json({
    notes: page,
    nextCursor: records.length > PAGE_SIZE ? records[PAGE_SIZE - 1]._id : null,
  });
}

async function getSummary(notes, _req, res) {
  const { subjectId, actorId, canEdit, canDelete } = res.locals.profileNotes;
  const [exists, unread] = await Promise.all([
    notes.exists({ subjectId, deletedAt: null }),
    notes.distinct('classification', {
      deletedAt: null,
      subjectId,
      $expr: { $lt: [{ $ifNull: [`$readRevisions.${actorId}`, 0] }, '$revision'] },
    }),
  ]);
  return res.json({
    hasNotes: Boolean(exists),
    unreadClassification: highestUnreadClassification(unread),
    canEdit,
    ...(canDelete ? { canDelete } : {}),
  });
}

async function listNotes(notes, req, res) {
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
}

module.exports = function profileNotesController(notes) {
  return {
    createNote: createNote.bind(null, notes),
    editNote: editNote.bind(null, notes),
    deleteNote: deleteNote.bind(null, notes),
    acknowledgeNotes: acknowledgeNotes.bind(null, notes),
    getHistory: getHistory.bind(null, notes),
    getSummary: getSummary.bind(null, notes),
    listNotes: listNotes.bind(null, notes),
  };
};
