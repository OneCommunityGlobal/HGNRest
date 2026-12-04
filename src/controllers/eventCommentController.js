const mongoose = require('mongoose');
const Event = require('../models/event');
const EventComment = require('../models/eventComment');

const { MAX_COMMENT_LENGTH } = EventComment;
const VISIBILITIES = new Set(['Public', 'Private']);
const AUTHOR_FIELDS = 'firstName lastName profilePic';
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 50;
const MAX_CLIENT_REQUEST_ID_LENGTH = 100;
const DUPLICATE_KEY_ERROR = 11000;
const HTTP_CONFLICT = 409;

const isValidId = (id) => mongoose.isValidObjectId(id);

const idOf = (value) => String(value?._id ?? value);

// Public comments are visible to everyone; Private ones only to their author.
const visibleTo = (userId) => ({ $or: [{ visibility: 'Public' }, { authorId: userId }] });

const isVisibleTo = (comment, userId) =>
  comment.visibility === 'Public' || idOf(comment.authorId) === String(userId);

const toDto = (comment, userId) => {
  const author = comment.authorId;
  const authorIsPopulated = author && typeof author === 'object' && 'firstName' in author;
  return {
    _id: comment._id,
    eventId: comment.eventId,
    parentId: comment.parentId ?? null,
    text: comment.isDeleted ? '' : comment.text,
    visibility: comment.visibility,
    isDeleted: Boolean(comment.isDeleted),
    editedAt: comment.editedAt ?? null,
    createdAt: comment.createdAt,
    updatedAt: comment.updatedAt,
    author:
      comment.isDeleted || !authorIsPopulated
        ? null
        : {
            _id: author._id,
            firstName: author.firstName,
            lastName: author.lastName,
            profilePic: author.profilePic ?? null,
          },
    isOwn: !comment.isDeleted && idOf(author) === String(userId),
  };
};

const findPopulated = (id) => EventComment.findById(id).populate('authorId', AUTHOR_FIELDS).lean();

const validateText = (text) => {
  if (typeof text !== 'string') return { error: 'Comment text is required' };
  const trimmed = text.trim();
  if (!trimmed) return { error: 'Comment text cannot be empty' };
  if (trimmed.length > MAX_COMMENT_LENGTH) {
    return { error: `Comment text cannot exceed ${MAX_COMMENT_LENGTH} characters` };
  }
  return { value: trimmed };
};

const parseNonNegativeInt = (value) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
};

const parsePositiveInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const eventExists = async (eventId) => Boolean(await Event.findById(eventId).select('_id').lean());

const getEventComments = async (req, res) => {
  const { eventId } = req.params;
  const userId = req.communityPortalUserId;

  if (!isValidId(eventId)) return res.status(400).json({ error: 'Invalid event ID' });

  const direction = req.query.sort === 'oldest' ? 1 : -1;
  const page = parsePositiveInt(req.query.page, 1);
  const limit = Math.min(parsePositiveInt(req.query.limit, DEFAULT_LIMIT), MAX_LIMIT);
  // offset (number of top-level comments the client already has) keeps "Load More" from
  // skipping a comment after the client posts or deletes one; page is the fallback.
  const offset = parseNonNegativeInt(req.query.offset) ?? (page - 1) * limit;

  try {
    if (!(await eventExists(eventId))) return res.status(404).json({ error: 'Event not found' });

    const topLevelFilter = { eventId, parentId: null, ...visibleTo(userId) };
    const [total, topLevel] = await Promise.all([
      EventComment.countDocuments(topLevelFilter),
      EventComment.find(topLevelFilter)
        .sort({ createdAt: direction, _id: direction })
        .skip(offset)
        .limit(limit)
        .populate('authorId', AUTHOR_FIELDS)
        .lean(),
    ]);

    const replies = topLevel.length
      ? await EventComment.find({
          eventId,
          parentId: { $in: topLevel.map((c) => c._id) },
          ...visibleTo(userId),
        })
          .sort({ createdAt: 1, _id: 1 })
          .populate('authorId', AUTHOR_FIELDS)
          .lean()
      : [];

    const repliesByParent = new Map();
    replies.forEach((reply) => {
      const key = idOf(reply.parentId);
      if (!repliesByParent.has(key)) repliesByParent.set(key, []);
      repliesByParent.get(key).push(toDto(reply, userId));
    });

    const comments = topLevel.map((comment) => ({
      ...toDto(comment, userId),
      replies: repliesByParent.get(idOf(comment._id)) ?? [],
    }));

    return res
      .status(200)
      .json({ comments, total, page, offset, limit, hasMore: offset + topLevel.length < total });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to fetch comments' });
  }
};

// Validates the POST body; returns either { error } or the normalized fields
const parseNewComment = (body) => {
  const { text, visibility = 'Public', parentId = null, clientRequestId } = body ?? {};

  const textResult = validateText(text);
  if (textResult.error) return { error: textResult.error };
  if (!VISIBILITIES.has(visibility)) return { error: 'Invalid visibility' };
  if (parentId !== null && !isValidId(parentId)) return { error: 'Invalid parent comment ID' };
  if (
    clientRequestId !== undefined &&
    (typeof clientRequestId !== 'string' ||
      !clientRequestId.trim() ||
      clientRequestId.length > MAX_CLIENT_REQUEST_ID_LENGTH)
  ) {
    return { error: 'Invalid clientRequestId' };
  }
  return { text: textResult.value, visibility, parentId, requestId: clientRequestId?.trim() };
};

// A reply's parent must be a visible, non-deleted, top-level comment of the same event.
const checkReplyParent = async (parentId, eventId, userId) => {
  const parent = await EventComment.findOne({ _id: parentId, eventId }).lean();
  if (!parent || !isVisibleTo(parent, userId)) {
    return { status: 404, error: 'Parent comment not found' };
  }
  if (parent.parentId) {
    return { status: 400, error: 'Replies can only be added to top-level comments' };
  }
  if (parent.isDeleted) return { status: 400, error: 'Cannot reply to a deleted comment' };
  return null;
};

const createEventComment = async (req, res) => {
  const { eventId } = req.params;
  const userId = req.communityPortalUserId;

  if (!isValidId(eventId)) return res.status(400).json({ error: 'Invalid event ID' });

  const input = parseNewComment(req.body);
  if (input.error) return res.status(400).json({ error: input.error });
  const { visibility, parentId, requestId } = input;

  const findExisting = async () => {
    if (!requestId) return null;
    const existing = await EventComment.findOne({ authorId: userId, clientRequestId: requestId })
      .populate('authorId', AUTHOR_FIELDS)
      .lean();
    return existing;
  };
  const replyWithExisting = (existing) =>
    idOf(existing.eventId) === String(eventId)
      ? res.status(200).json(toDto(existing, userId))
      : res
          .status(HTTP_CONFLICT)
          .json({ error: 'clientRequestId was already used for another event' });

  try {
    if (!(await eventExists(eventId))) return res.status(404).json({ error: 'Event not found' });

    const existing = await findExisting();
    if (existing) return replyWithExisting(existing);

    if (parentId !== null) {
      const parentError = await checkReplyParent(parentId, eventId, userId);
      if (parentError) return res.status(parentError.status).json({ error: parentError.error });
    }

    let created;
    try {
      created = await EventComment.create({
        eventId,
        authorId: userId,
        parentId,
        text: input.text,
        visibility,
        ...(requestId ? { clientRequestId: requestId } : {}),
      });
    } catch (error) {
      if (error?.code === DUPLICATE_KEY_ERROR) {
        const duplicate = await findExisting();
        if (duplicate) return replyWithExisting(duplicate);
      }
      throw error;
    }

    const saved = await findPopulated(created._id);
    return res.status(201).json({ ...toDto(saved, userId), ...(parentId ? {} : { replies: [] }) });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to save comment' });
  }
};

// Loads a comment of the given event that the current user authored.
const loadOwnComment = async (req, res) => {
  const { eventId, commentId } = req.params;
  const userId = req.communityPortalUserId;

  if (!isValidId(eventId) || !isValidId(commentId)) {
    res.status(400).json({ error: 'Invalid event or comment ID' });
    return null;
  }

  const comment = await EventComment.findOne({ _id: commentId, eventId });
  if (!comment || comment.isDeleted || !isVisibleTo(comment, userId)) {
    res.status(404).json({ error: 'Comment not found' });
    return null;
  }
  if (idOf(comment.authorId) !== String(userId)) {
    res.status(403).json({ error: 'You can only change your own comments' });
    return null;
  }
  return comment;
};

// Making a thread Private would hide other people's replies from their own authors.
const wouldHideOthersReplies = async (comment, visibility) => {
  if (visibility !== 'Private' || comment.visibility === 'Private' || comment.parentId) {
    return false;
  }
  const othersReplied = await EventComment.countDocuments({
    parentId: comment._id,
    authorId: { $ne: comment.authorId },
  });
  return othersReplied > 0;
};

const updateEventComment = async (req, res) => {
  const userId = req.communityPortalUserId;
  const { text, visibility } = req.body ?? {};

  if (text === undefined && visibility === undefined) {
    return res.status(400).json({ error: 'Nothing to update' });
  }
  let newText;
  if (text !== undefined) {
    const textResult = validateText(text);
    if (textResult.error) return res.status(400).json({ error: textResult.error });
    newText = textResult.value;
  }
  if (visibility !== undefined && !VISIBILITIES.has(visibility)) {
    return res.status(400).json({ error: 'Invalid visibility' });
  }

  try {
    const comment = await loadOwnComment(req, res);
    if (!comment) return undefined;

    if (await wouldHideOthersReplies(comment, visibility)) {
      return res
        .status(400)
        .json({ error: 'A comment with replies from others cannot be made private' });
    }

    if (newText !== undefined) comment.text = newText;
    if (visibility !== undefined) comment.visibility = visibility;
    comment.editedAt = new Date();
    await comment.save();

    const saved = await findPopulated(comment._id);
    return res.status(200).json(toDto(saved, userId));
  } catch (error) {
    return res.status(500).json({ error: 'Failed to update comment' });
  }
};

const deleteEventComment = async (req, res) => {
  try {
    const comment = await loadOwnComment(req, res);
    if (!comment) return undefined;

    if (!comment.parentId) {
      const replyCount = await EventComment.countDocuments({ parentId: comment._id });
      if (replyCount > 0) {
        // Keep the thread: the comment becomes a "deleted" placeholder above its replies.
        comment.isDeleted = true;
        comment.text = '';
        await comment.save();
        return res.status(200).json({ _id: comment._id, softDeleted: true, parentRemoved: false });
      }
      await EventComment.deleteOne({ _id: comment._id });
      return res.status(200).json({ _id: comment._id, softDeleted: false, parentRemoved: false });
    }

    await EventComment.deleteOne({ _id: comment._id });

    // Remove a deleted placeholder once its last reply is gone.
    let parentRemoved = false;
    const parent = await EventComment.findById(comment.parentId).lean();
    if (parent?.isDeleted) {
      const remaining = await EventComment.countDocuments({ parentId: parent._id });
      if (remaining === 0) {
        await EventComment.deleteOne({ _id: parent._id });
        parentRemoved = true;
      }
    }
    return res.status(200).json({ _id: comment._id, softDeleted: false, parentRemoved });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to delete comment' });
  }
};

module.exports = {
  getEventComments,
  createEventComment,
  updateEventComment,
  deleteEventComment,
};
