const { CLASSIFICATIONS } = require('../models/profileNote');

function highestUnreadClassification(classifications) {
  return (
    CLASSIFICATIONS.slice()
      .reverse()
      .find((value) => classifications.includes(value)) || null
  );
}

function acknowledgementFilter(subjectId, noteId, revision, actorId) {
  return {
    _id: noteId,
    subjectId,
    deletedAt: null,
    revision,
    $expr: { $lt: [{ $ifNull: [`$readRevisions.${actorId}`, 0] }, revision] },
  };
}

module.exports = { highestUnreadClassification, acknowledgementFilter };
