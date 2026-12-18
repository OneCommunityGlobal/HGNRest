jest.mock('../models/event', () => ({ findById: jest.fn() }));
jest.mock('../models/eventComment', () => ({
  MAX_COMMENT_LENGTH: 5000,
  find: jest.fn(),
  findOne: jest.fn(),
  findById: jest.fn(),
  countDocuments: jest.fn(),
  create: jest.fn(),
  deleteOne: jest.fn(),
}));

const Event = require('../models/event');
const EventComment = require('../models/eventComment');
const controller = require('./eventCommentController');

const EVENT_ID = '64b000000000000000000001';
const OTHER_EVENT_ID = '64b000000000000000000002';
const USER_ID = '64a000000000000000000001';
const OTHER_USER_ID = '64a000000000000000000002';
const COMMENT_ID = '64c000000000000000000001';
const REPLY_ID = '64c000000000000000000002';

// Mongoose-like query: every builder method chains, awaiting resolves to `result`.
const query = (result) => {
  const q = {};
  ['select', 'sort', 'skip', 'limit', 'populate', 'lean'].forEach((m) => {
    q[m] = jest.fn(() => q);
  });
  q.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject);
  return q;
};

const author = (id = USER_ID) => ({
  _id: id,
  firstName: 'Ada',
  lastName: 'Lovelace',
  profilePic: 'pic',
});

const mockRes = () => {
  const res = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

const mockReq = ({ params = {}, query: q = {}, body = {}, userId = USER_ID } = {}) => ({
  params: { eventId: EVENT_ID, ...params },
  query: q,
  body,
  communityPortalUserId: userId,
});

const eventFound = () => Event.findById.mockReturnValue(query({ _id: EVENT_ID }));

beforeEach(() => {
  jest.resetAllMocks();
});

describe('getEventComments', () => {
  it('rejects an invalid event id', async () => {
    const res = mockRes();
    await controller.getEventComments(mockReq({ params: { eventId: 'bad' } }), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 404 when the event does not exist', async () => {
    Event.findById.mockReturnValue(query(null));
    const res = mockRes();
    await controller.getEventComments(mockReq(), res);
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('scopes to the event, applies visibility in the query and nests replies', async () => {
    eventFound();
    const top = {
      _id: COMMENT_ID,
      eventId: EVENT_ID,
      parentId: null,
      text: 'hello',
      visibility: 'Public',
      authorId: author(),
    };
    const reply = {
      _id: REPLY_ID,
      eventId: EVENT_ID,
      parentId: COMMENT_ID,
      text: 'reply',
      visibility: 'Private',
      authorId: author(OTHER_USER_ID),
    };
    const topQuery = query([top]);
    EventComment.countDocuments.mockResolvedValue(6);
    EventComment.find.mockReturnValueOnce(topQuery).mockReturnValueOnce(query([reply]));

    const res = mockRes();
    await controller.getEventComments(
      mockReq({ query: { sort: 'oldest', page: '2', limit: '5' } }),
      res,
    );

    const visibility = { $or: [{ visibility: 'Public' }, { authorId: USER_ID }] };
    expect(EventComment.countDocuments).toHaveBeenCalledWith({
      eventId: EVENT_ID,
      parentId: null,
      ...visibility,
    });
    expect(topQuery.sort).toHaveBeenCalledWith({ createdAt: 1, _id: 1 });
    expect(topQuery.skip).toHaveBeenCalledWith(5);
    expect(EventComment.find).toHaveBeenLastCalledWith({
      eventId: EVENT_ID,
      parentId: { $in: [COMMENT_ID] },
      ...visibility,
    });

    expect(res.status).toHaveBeenCalledWith(200);
    const body = res.json.mock.calls[0][0];
    expect(body).toMatchObject({ total: 6, page: 2, limit: 5, hasMore: false });
    expect(body.comments[0]).toMatchObject({ text: 'hello', isOwn: true });
    expect(body.comments[0].replies[0]).toMatchObject({ text: 'reply', isOwn: false });
  });

  it('hides text and author of a deleted placeholder', async () => {
    eventFound();
    EventComment.countDocuments.mockResolvedValue(1);
    EventComment.find.mockReturnValueOnce(
      query([
        {
          _id: COMMENT_ID,
          text: 'secret',
          isDeleted: true,
          authorId: author(),
          visibility: 'Public',
        },
      ]),
    );
    EventComment.find.mockReturnValueOnce(query([]));
    const res = mockRes();
    await controller.getEventComments(mockReq(), res);
    const [comment] = res.json.mock.calls[0][0].comments;
    expect(comment).toMatchObject({ text: '', author: null, isDeleted: true, isOwn: false });
  });
  it('pages by offset when the client sends one', async () => {
    eventFound();
    const topQuery = query([]);
    EventComment.countDocuments.mockResolvedValue(9);
    EventComment.find.mockReturnValueOnce(topQuery);
    const res = mockRes();
    await controller.getEventComments(mockReq({ query: { offset: '4', page: '2' } }), res);
    expect(topQuery.skip).toHaveBeenCalledWith(4);
    expect(res.json.mock.calls[0][0]).toMatchObject({ offset: 4, hasMore: true });
  });
});

describe('createEventComment', () => {
  it.each([
    [{ text: '   ' }, 'empty text'],
    [{ text: 'x'.repeat(5001) }, 'too long'],
    [{ text: 'hi', visibility: 'Friends' }, 'bad visibility'],
    [{ text: 'hi', parentId: 'bad' }, 'bad parent id'],
  ])('rejects an invalid body (%#)', async (body) => {
    const res = mockRes();
    await controller.createEventComment(mockReq({ body }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(EventComment.create).not.toHaveBeenCalled();
  });

  it('saves with the token user as author, ignoring any author in the body', async () => {
    eventFound();
    EventComment.findOne.mockReturnValue(query(null));
    EventComment.create.mockResolvedValue({ _id: COMMENT_ID });
    EventComment.findById.mockReturnValue(
      query({
        _id: COMMENT_ID,
        eventId: EVENT_ID,
        text: 'hi',
        visibility: 'Private',
        authorId: author(),
      }),
    );
    const res = mockRes();
    await controller.createEventComment(
      mockReq({
        body: {
          text: '  hi  ',
          visibility: 'Private',
          clientRequestId: 'req-1',
          authorId: OTHER_USER_ID,
        },
      }),
      res,
    );
    expect(EventComment.create).toHaveBeenCalledWith({
      eventId: EVENT_ID,
      authorId: USER_ID,
      parentId: null,
      text: 'hi',
      visibility: 'Private',
      clientRequestId: 'req-1',
    });
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json.mock.calls[0][0]).toMatchObject({ isOwn: true, replies: [] });
  });

  it('returns the original comment when a request is retried', async () => {
    eventFound();
    EventComment.findOne.mockReturnValue(
      query({
        _id: COMMENT_ID,
        eventId: EVENT_ID,
        text: 'hi',
        visibility: 'Public',
        authorId: author(),
      }),
    );
    const res = mockRes();
    await controller.createEventComment(
      mockReq({ body: { text: 'hi', clientRequestId: 'req-1' } }),
      res,
    );
    expect(EventComment.create).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('recovers from a duplicate-key race by returning the saved comment', async () => {
    eventFound();
    EventComment.findOne.mockReturnValueOnce(query(null)).mockReturnValueOnce(
      query({
        _id: COMMENT_ID,
        eventId: EVENT_ID,
        text: 'hi',
        visibility: 'Public',
        authorId: author(),
      }),
    );
    EventComment.create.mockRejectedValue({ code: 11000 });
    const res = mockRes();
    await controller.createEventComment(
      mockReq({ body: { text: 'hi', clientRequestId: 'req-1' } }),
      res,
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('rejects a reply whose parent belongs to another event', async () => {
    eventFound();
    EventComment.findOne.mockReturnValue(query(null));
    const res = mockRes();
    await controller.createEventComment(
      mockReq({ body: { text: 'hi', parentId: COMMENT_ID } }),
      res,
    );
    expect(EventComment.findOne).toHaveBeenCalledWith({ _id: COMMENT_ID, eventId: EVENT_ID });
    expect(res.status).toHaveBeenCalledWith(404);
    expect(EventComment.create).not.toHaveBeenCalled();
  });

  it('does not allow replying to someone else’s private comment', async () => {
    eventFound();
    EventComment.findOne.mockReturnValue(
      query({
        _id: COMMENT_ID,
        eventId: EVENT_ID,
        parentId: null,
        visibility: 'Private',
        authorId: OTHER_USER_ID,
      }),
    );
    const res = mockRes();
    await controller.createEventComment(
      mockReq({ body: { text: 'hi', parentId: COMMENT_ID } }),
      res,
    );
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('does not allow replies to replies', async () => {
    eventFound();
    EventComment.findOne.mockReturnValue(
      query({
        _id: REPLY_ID,
        eventId: EVENT_ID,
        parentId: COMMENT_ID,
        visibility: 'Public',
        authorId: USER_ID,
      }),
    );
    const res = mockRes();
    await controller.createEventComment(mockReq({ body: { text: 'hi', parentId: REPLY_ID } }), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('rejects a reused clientRequestId from another event', async () => {
    eventFound();
    EventComment.findOne.mockReturnValue(
      query({
        _id: COMMENT_ID,
        eventId: OTHER_EVENT_ID,
        text: 'hi',
        visibility: 'Public',
        authorId: author(),
      }),
    );
    const res = mockRes();
    await controller.createEventComment(
      mockReq({ body: { text: 'hi', clientRequestId: 'req-1' } }),
      res,
    );
    expect(res.status).toHaveBeenCalledWith(409);
  });
});

describe('updateEventComment', () => {
  const doc = (overrides = {}) => ({
    _id: COMMENT_ID,
    eventId: EVENT_ID,
    parentId: null,
    text: 'old',
    visibility: 'Public',
    authorId: USER_ID,
    isDeleted: false,
    save: jest.fn().mockResolvedValue(),
    ...overrides,
  });

  it('forbids editing another user’s comment', async () => {
    const comment = doc({ authorId: OTHER_USER_ID });
    EventComment.findOne.mockResolvedValue(comment);
    const res = mockRes();
    await controller.updateEventComment(
      mockReq({ params: { commentId: COMMENT_ID }, body: { text: 'new' } }),
      res,
    );
    expect(res.status).toHaveBeenCalledWith(403);
    expect(comment.save).not.toHaveBeenCalled();
  });

  it('returns 404 for a comment in another event', async () => {
    EventComment.findOne.mockResolvedValue(null);
    const res = mockRes();
    await controller.updateEventComment(
      mockReq({ params: { commentId: COMMENT_ID }, body: { text: 'new' } }),
      res,
    );
    expect(EventComment.findOne).toHaveBeenCalledWith({ _id: COMMENT_ID, eventId: EVENT_ID });
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('updates text and visibility for the author', async () => {
    const comment = doc();
    EventComment.findOne.mockResolvedValue(comment);
    EventComment.findById.mockReturnValue(
      query({ ...comment, text: 'new', visibility: 'Private', authorId: author() }),
    );
    const res = mockRes();
    await controller.updateEventComment(
      mockReq({
        params: { commentId: COMMENT_ID },
        body: { text: ' new ', visibility: 'Private' },
      }),
      res,
    );
    expect(comment.text).toBe('new');
    expect(comment.visibility).toBe('Private');
    expect(comment.editedAt).toBeInstanceOf(Date);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('refuses to make a thread private once others have replied', async () => {
    const comment = doc();
    EventComment.findOne.mockResolvedValue(comment);
    EventComment.countDocuments.mockResolvedValue(1);
    const res = mockRes();
    await controller.updateEventComment(
      mockReq({ params: { commentId: COMMENT_ID }, body: { visibility: 'Private' } }),
      res,
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(comment.save).not.toHaveBeenCalled();
  });

  it('rejects an empty update', async () => {
    const res = mockRes();
    await controller.updateEventComment(
      mockReq({ params: { commentId: COMMENT_ID }, body: {} }),
      res,
    );
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

describe('deleteEventComment', () => {
  const req = (commentId = COMMENT_ID) => mockReq({ params: { commentId } });

  it('forbids deleting another user’s comment', async () => {
    EventComment.findOne.mockResolvedValue({
      _id: COMMENT_ID,
      authorId: OTHER_USER_ID,
      visibility: 'Public',
      isDeleted: false,
    });
    const res = mockRes();
    await controller.deleteEventComment(req(), res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(EventComment.deleteOne).not.toHaveBeenCalled();
  });

  it('keeps a placeholder when the comment has replies', async () => {
    const comment = {
      _id: COMMENT_ID,
      parentId: null,
      authorId: USER_ID,
      visibility: 'Public',
      isDeleted: false,
      text: 'hi',
      save: jest.fn().mockResolvedValue(),
    };
    EventComment.findOne.mockResolvedValue(comment);
    EventComment.countDocuments.mockResolvedValue(2);
    const res = mockRes();
    await controller.deleteEventComment(req(), res);
    expect(comment).toMatchObject({ isDeleted: true, text: '' });
    expect(EventComment.deleteOne).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ softDeleted: true }));
  });

  it('removes a comment without replies', async () => {
    EventComment.findOne.mockResolvedValue({
      _id: COMMENT_ID,
      parentId: null,
      authorId: USER_ID,
      visibility: 'Public',
      isDeleted: false,
    });
    EventComment.countDocuments.mockResolvedValue(0);
    const res = mockRes();
    await controller.deleteEventComment(req(), res);
    expect(EventComment.deleteOne).toHaveBeenCalledWith({ _id: COMMENT_ID });
  });

  it('removes a deleted placeholder after its last reply is deleted', async () => {
    EventComment.findOne.mockResolvedValue({
      _id: REPLY_ID,
      parentId: COMMENT_ID,
      authorId: USER_ID,
      visibility: 'Public',
      isDeleted: false,
    });
    EventComment.findById.mockReturnValue(query({ _id: COMMENT_ID, isDeleted: true }));
    EventComment.countDocuments.mockResolvedValue(0);
    const res = mockRes();
    await controller.deleteEventComment(req(REPLY_ID), res);
    expect(EventComment.deleteOne).toHaveBeenCalledWith({ _id: REPLY_ID });
    expect(EventComment.deleteOne).toHaveBeenCalledWith({ _id: COMMENT_ID });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ parentRemoved: true }));
  });
});
