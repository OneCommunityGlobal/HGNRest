const mongoose = require('mongoose');
const createController = require('./browsableLessonPlansController');

const STUDENT = '507f1f77bcf86cd799439011';
const LESSON = '507f191e810c19729de860ea';
const OTHER = '507f191e810c19729de860eb';
const queryResult = (value) => {
  const query = {};
  ['sort', 'skip', 'limit', 'populate', 'select'].forEach((method) => {
    query[method] = jest.fn().mockReturnValue(query);
  });
  query.lean = jest.fn().mockResolvedValue(value);
  // save/remove terminate at populate rather than lean.
  query.then = (resolve, reject) => Promise.resolve(value).then(resolve, reject);
  return query;
};

let Lesson;
let User;
let controller;
let req;
let res;
let list;
let detail;
let profile;

beforeEach(() => {
  list = queryResult([{ _id: LESSON, title: 'Fractions' }]);
  detail = queryResult({ _id: LESSON, title: 'Fractions', content: 'Full lesson' });
  profile = queryResult({
    firstName: 'Test',
    lastName: 'Student',
    educationProfiles: { student: { savedInterests: [new mongoose.Types.ObjectId(LESSON)] } },
  });
  Lesson = {
    find: jest.fn().mockReturnValue(list),
    countDocuments: jest.fn().mockResolvedValue(1),
    aggregate: jest.fn().mockResolvedValue([]),
    findByIdAndUpdate: jest.fn().mockReturnValue(detail),
    collection: { indexExists: jest.fn().mockResolvedValue(false) },
  };
  User = {
    findById: jest.fn().mockReturnValue(profile),
    findByIdAndUpdate: jest.fn().mockReturnValue(profile),
  };
  controller = createController(Lesson, User);
  req = { query: {}, params: { id: LESSON, lessonPlanId: LESSON }, body: {}, headers: {} };
  res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());
const response = () => res.json.mock.calls[0][0];
const invoke = (method) => controller[method](req, res);

describe('getLessonPlans', () => {
  test('returns list metadata, default pagination and excludes full content', async () => {
    await invoke('getLessonPlans');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(response()).toEqual({
      success: true,
      data: [{ _id: LESSON, title: 'Fractions' }],
      meta: {
        page: 1,
        pageSize: 20,
        total: 1,
        totalPages: 1,
        filters: {
          subjects: undefined,
          difficulty: undefined,
          tags: undefined,
          search: undefined,
          featured: undefined,
        },
        availableFilters: { subjects: [], difficulties: [], tags: [] },
      },
    });
    expect(Lesson.find).toHaveBeenCalledWith({});
    expect(list.sort).toHaveBeenCalledWith({ createdAt: -1 });
    expect(list.skip).toHaveBeenCalledWith(0);
    expect(list.limit).toHaveBeenCalledWith(20);
    expect(list.populate).toHaveBeenCalledWith('author', 'firstName lastName profilePic');
    expect(list.select).toHaveBeenCalledWith('-content');
  });

  test.each([
    [{ subject: ' Math, Science, , ' }, 'subjects', ['Math', 'Science']],
    [{ subjects: ['Math', 'Science'] }, 'subjects', ['Math', 'Science']],
    [{ subject: 'ignored', subjects: 'Physics' }, 'subjects', ['Physics']],
    [{ tag: ' Algebra, , fractions ' }, 'tags', ['Algebra', 'fractions']],
    [{ tags: ['reading'] }, 'tags', ['reading']],
    [{ tag: 'ignored', tags: 'primary' }, 'tags', ['primary']],
  ])('supports list filters %j', async (query, field, expected) => {
    req.query = query;
    await invoke('getLessonPlans');
    const filter = Lesson.find.mock.calls[0][0];
    expect(filter[field].$in.map((regex) => regex.source)).toEqual(expected);
    expect(filter[field].$in.every((regex) => regex.ignoreCase)).toBe(true);
    expect(Lesson.countDocuments).toHaveBeenCalledWith(filter);
    expect(Lesson.aggregate.mock.calls[0][0][0]).toEqual({ $match: filter });
  });

  test.each([
    { subjects: '', tags: '' },
    { subjects: ' , ', tags: [] },
    { subject: [], tag: ' , ' },
  ])('ignores empty filters %j', async (query) => {
    req.query = query;
    await invoke('getLessonPlans');
    expect(Lesson.find).toHaveBeenCalledWith({});
  });

  test.each([
    ['beginner', 'beginner'],
    ['beginner, advanced', { $in: ['beginner', 'advanced'] }],
    [['intermediate'], 'intermediate'],
  ])('applies difficulty %j', async (difficulty, expected) => {
    req.query.difficulty = difficulty;
    await invoke('getLessonPlans');
    expect(Lesson.find).toHaveBeenCalledWith({ difficulty: expected });
  });

  test.each([
    [STUDENT, { author: STUDENT }],
    ['invalid', {}],
    ['', {}],
  ])('handles author %s', async (author, filter) => {
    req.query.author = author;
    await invoke('getLessonPlans');
    expect(Lesson.find).toHaveBeenCalledWith(filter);
  });

  test.each([
    ['true', { featured: true }],
    ['false', {}],
    [true, {}],
  ])('only enables featured for the true query string (%s)', async (featured, filter) => {
    req.query.featured = featured;
    await invoke('getLessonPlans');
    expect(Lesson.find).toHaveBeenCalledWith(filter);
  });

  test.each([
    [{ dateFrom: '2026-01-01' }, { $gte: new Date('2026-01-01') }],
    [{ dateTo: '2026-02-01' }, { $lte: new Date('2026-02-01') }],
    [
      { dateFrom: '2026-01-01', dateTo: '2026-02-01' },
      { $gte: new Date('2026-01-01'), $lte: new Date('2026-02-01') },
    ],
  ])('constructs date bounds %j', async (query, expected) => {
    req.query = query;
    await invoke('getLessonPlans');
    expect(Lesson.find).toHaveBeenCalledWith({ createdAt: expected });
  });

  test.each([
    [{ page: '3', size: '2' }, 3, 2, 4],
    [{ page: '-2', size: '-8' }, 1, 1, 0],
    [{ page: '0', size: '0' }, 1, 20, 0],
    [{ page: 'bad', size: 'bad' }, 1, 20, 0],
    [{ page: '2', size: '500' }, 2, 200, 200],
  ])('normalizes pagination %j', async (query, page, size, skip) => {
    req.query = query;
    Lesson.countDocuments.mockResolvedValue(7);
    await invoke('getLessonPlans');
    expect(list.skip).toHaveBeenCalledWith(skip);
    expect(list.limit).toHaveBeenCalledWith(size);
    expect(response().meta).toMatchObject({
      page,
      pageSize: size,
      total: 7,
      totalPages: Math.ceil(7 / size),
    });
  });

  test.each(['createdAt', 'updatedAt', 'title', 'difficulty', 'popularity'])(
    'supports ascending sort by %s',
    async (sortBy) => {
      req.query = { sortBy, sortDir: 'asc' };
      await invoke('getLessonPlans');
      expect(list.sort).toHaveBeenCalledWith({ [sortBy]: 1 });
    },
  );

  test('rejects unapproved sort keys and defaults non-asc directions to descending', async () => {
    req.query = { sortBy: '$where', sortDir: 'ASC' };
    await invoke('getLessonPlans');
    expect(list.sort).toHaveBeenCalledWith({ createdAt: -1 });
  });

  test('uses indexed search and text-score sorting when the expected index exists', async () => {
    Lesson.collection.indexExists.mockResolvedValue(true);
    req.query = { search: 'solar energy', sortBy: 'title', sortDir: 'asc' };
    await invoke('getLessonPlans');
    expect(Lesson.find).toHaveBeenCalledWith({ $text: { $search: 'solar energy' } });
    expect(list.sort).toHaveBeenCalledWith({ title: 1, score: { $meta: 'textScore' } });
    expect(response().meta.filters.search).toBe('solar energy');
  });

  test('escapes all regex metacharacters and searches all five fields without an index', async () => {
    const search = 'a.*+?^${}()|[]\\';
    req.query.search = search;
    await invoke('getLessonPlans');
    const filter = Lesson.find.mock.calls[0][0];
    expect(filter.$or.map((clause) => Object.keys(clause)[0])).toEqual([
      'title',
      'description',
      'content',
      'tags',
      'subjects',
    ]);
    filter.$or.forEach((clause) => {
      const regex = Object.values(clause)[0];
      expect(regex.test(search.toUpperCase())).toBe(true);
      expect(regex.test('unrelated text')).toBe(false);
    });
    expect(list.sort).toHaveBeenCalledWith({ createdAt: -1 });
  });

  test('flattens, deduplicates and sorts available filters from matched lessons', async () => {
    Lesson.aggregate.mockResolvedValue([
      {
        subjects: [['science', 'math'], ['math']],
        difficulties: ['intermediate', 'beginner'],
        tags: [['z', 'a'], ['a']],
      },
    ]);
    await invoke('getLessonPlans');
    expect(response().meta.availableFilters).toEqual({
      subjects: ['math', 'science'],
      difficulties: ['beginner', 'intermediate'],
      tags: ['a', 'z'],
    });
  });

  test('returns zero pages and empty facets for no matches or missing aggregate fields', async () => {
    list.lean.mockResolvedValue([]);
    Lesson.countDocuments.mockResolvedValue(0);
    Lesson.aggregate.mockResolvedValue([{}]);
    await invoke('getLessonPlans');
    expect(response()).toMatchObject({
      data: [],
      meta: {
        total: 0,
        totalPages: 0,
        availableFilters: { subjects: [], difficulties: [], tags: [] },
      },
    });
  });

  test.each(['index', 'find', 'count', 'aggregate'])('returns 500 when %s fails', async (stage) => {
    const error = new Error('database unavailable');
    if (stage === 'index') {
      req.query.search = 'test';
      Lesson.collection.indexExists.mockRejectedValue(error);
    }
    if (stage === 'find') list.lean.mockRejectedValue(error);
    if (stage === 'count') Lesson.countDocuments.mockRejectedValue(error);
    if (stage === 'aggregate') Lesson.aggregate.mockRejectedValue(error);
    await invoke('getLessonPlans');
    expect(res.status).toHaveBeenCalledWith(500);
    expect(response()).toEqual({
      success: false,
      error: 'Failed to fetch lesson plans',
      details: error.message,
    });
  });
});

describe('getLessonPlanById', () => {
  test('increments views and returns full content with populated author', async () => {
    await invoke('getLessonPlanById');
    expect(Lesson.findByIdAndUpdate).toHaveBeenCalledWith(
      LESSON,
      { $inc: { views: 1 } },
      { new: true },
    );
    expect(detail.populate).toHaveBeenCalledWith('author', 'firstName lastName profilePic email');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(response().data.content).toBe('Full lesson');
  });
  test('rejects malformed IDs before a database write', async () => {
    req.params.id = 'bad';
    await invoke('getLessonPlanById');
    expect(res.status).toHaveBeenCalledWith(400);
    expect(response().error).toBe('Invalid lesson plan ID');
    expect(Lesson.findByIdAndUpdate).not.toHaveBeenCalled();
  });
  test('returns 404 for a missing lesson', async () => {
    detail.lean.mockResolvedValue(null);
    await invoke('getLessonPlanById');
    expect(res.status).toHaveBeenCalledWith(404);
    expect(response().error).toBe('Lesson plan not found');
  });
  test('handles database errors without exposing details', async () => {
    detail.lean.mockRejectedValue(new Error('private error'));
    await invoke('getLessonPlanById');
    expect(res.status).toHaveBeenCalledWith(500);
    expect(response()).toEqual({ success: false, error: 'Failed to fetch lesson plan' });
  });
});

describe.each(['saveStudentInterest', 'removeStudentInterest'])('%s', (method) => {
  beforeEach(() => {
    req.body = { studentId: STUDENT, lessonPlanId: LESSON };
  });
  test.each(['student', 'lesson', 'both'])(
    'rejects missing %s IDs without writes',
    async (missing) => {
      if (missing !== 'lesson') delete req.body.studentId;
      if (missing !== 'student') {
        delete req.body.lessonPlanId;
        delete req.params.lessonPlanId;
      }
      await invoke(method);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(response().error).toBe('studentId and lessonPlanId are required');
      expect(Lesson.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(User.findByIdAndUpdate).not.toHaveBeenCalled();
    },
  );
  test.each(['student', 'lesson'])('rejects invalid %s ID without writes', async (invalid) => {
    if (invalid === 'student') req.body.studentId = 'bad';
    else {
      req.body.lessonPlanId = 'bad';
      req.params.lessonPlanId = 'bad';
    }
    await invoke(method);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(response().error).toBe('Invalid ID format');
    expect(Lesson.findByIdAndUpdate).not.toHaveBeenCalled();
  });
  test('updates saved interests and returns the populated list', async () => {
    await invoke(method);
    const save = method === 'saveStudentInterest';
    expect(Lesson.findByIdAndUpdate).toHaveBeenCalledWith(
      LESSON,
      { $inc: { savedCount: save ? 1 : -1 } },
      ...(save ? [{ new: true }] : []),
    );
    expect(User.findByIdAndUpdate).toHaveBeenCalledWith(
      STUDENT,
      { [save ? '$addToSet' : '$pull']: { 'educationProfiles.student.savedInterests': LESSON } },
      save ? { new: true, runValidators: false } : { new: true },
    );
    expect(profile.populate).toHaveBeenCalledWith({
      path: 'educationProfiles.student.savedInterests',
      select: 'title description subjects difficulty tags thumbnail createdAt savedCount views',
      populate: { path: 'author', select: 'firstName lastName' },
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(response().data.map(String)).toEqual([LESSON]);
    expect(response().message).toBe(
      save ? 'Lesson plan saved successfully' : 'Lesson plan removed successfully',
    );
  });
  test('returns 404 for a missing student', async () => {
    profile = queryResult(null);
    User.findByIdAndUpdate.mockReturnValue(profile);
    await invoke(method);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(response().error).toBe('Student profile not found');
  });
  test.each([{}, { educationProfiles: {} }, { educationProfiles: { student: {} } }])(
    'defaults absent saved interests to an empty list (%j)',
    async (user) => {
      User.findByIdAndUpdate.mockReturnValue(queryResult(user));
      await invoke(method);
      expect(response().data).toEqual([]);
    },
  );
  test.each(['lesson', 'student'])('returns 500 when %s update fails', async (stage) => {
    if (stage === 'lesson')
      Lesson.findByIdAndUpdate.mockImplementation(() => {
        throw new Error('update failed');
      });
    else profile.populate.mockRejectedValue(new Error('update failed'));
    await invoke(method);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(response()).toEqual({
      success: false,
      error:
        method === 'saveStudentInterest' ? 'Failed to save interest' : 'Failed to remove interest',
      details: 'update failed',
    });
  });
});

test('saveStudentInterest rejects a missing lesson before updating the student', async () => {
  req.body = { studentId: STUDENT, lessonPlanId: LESSON };
  detail.lean.mockResolvedValue(null);
  await invoke('saveStudentInterest');
  expect(res.status).toHaveBeenCalledWith(404);
  expect(response().error).toBe('Lesson plan not found');
  expect(User.findByIdAndUpdate).not.toHaveBeenCalled();
});

test('removeStudentInterest prefers the query student ID over the body', async () => {
  req.query.studentId = STUDENT;
  req.body.studentId = OTHER;
  await invoke('removeStudentInterest');
  expect(User.findByIdAndUpdate.mock.calls[0][0]).toBe(STUDENT);
});

describe('getStudentSavedInterests', () => {
  test.each([
    [{ studentId: STUDENT }, { studentid: OTHER }, { studentId: OTHER }],
    [{}, { studentid: STUDENT }, { studentId: OTHER }],
    [{}, {}, { studentId: STUDENT }],
  ])(
    'accepts query, header and body student ID in priority order',
    async (query, headers, body) => {
      Object.assign(req, { query, headers, body });
      await invoke('getStudentSavedInterests');
      expect(User.findById).toHaveBeenCalledWith(STUDENT);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(response().meta).toEqual({ studentName: 'Test Student', count: 1 });
      expect(response().data.map(String)).toEqual([LESSON]);
      expect(profile.populate).toHaveBeenCalledWith({
        path: 'educationProfiles.student.savedInterests',
        select:
          'title description subjects difficulty tags thumbnail createdAt updatedAt savedCount views',
        populate: { path: 'author', select: 'firstName lastName profilePic' },
      });
    },
  );
  test.each([
    [undefined, 'studentId is required'],
    ['bad', 'Invalid studentId format'],
  ])('rejects student ID %s', async (studentId, error) => {
    req.query.studentId = studentId;
    await invoke('getStudentSavedInterests');
    expect(res.status).toHaveBeenCalledWith(400);
    expect(response().error).toBe(error);
    expect(User.findById).not.toHaveBeenCalled();
  });
  test('returns 404 when student does not exist', async () => {
    req.query.studentId = STUDENT;
    profile.lean.mockResolvedValue(null);
    await invoke('getStudentSavedInterests');
    expect(res.status).toHaveBeenCalledWith(404);
    expect(response().error).toBe('Student profile not found');
  });
  test.each([{}, { educationProfiles: {} }, { educationProfiles: { student: {} } }])(
    'handles absent education profile %j',
    async (user) => {
      req.query.studentId = STUDENT;
      profile.lean.mockResolvedValue({ firstName: 'New', lastName: 'Student', ...user });
      await invoke('getStudentSavedInterests');
      expect(response()).toEqual({
        success: true,
        data: [],
        meta: { studentName: 'New Student', count: 0 },
      });
    },
  );
  test('returns a structured error on database failure', async () => {
    req.query.studentId = STUDENT;
    profile.lean.mockRejectedValue(new Error('offline'));
    await invoke('getStudentSavedInterests');
    expect(res.status).toHaveBeenCalledWith(500);
    expect(response()).toEqual({
      success: false,
      error: 'Failed to fetch saved interests',
      details: 'offline',
    });
  });
});

describe('checkIfSaved', () => {
  test.each([{ lessonPlanId: LESSON }, { studentId: STUDENT }, {}])(
    'requires both IDs (%j)',
    async (query) => {
      req.query = query;
      await invoke('checkIfSaved');
      expect(res.status).toHaveBeenCalledWith(400);
      expect(response().error).toBe('studentId and lessonPlanId are required');
      expect(User.findById).not.toHaveBeenCalled();
    },
  );
  test.each([
    [LESSON, true],
    [OTHER, false],
  ])('compares stored ObjectIds with %s', async (lessonPlanId, isSaved) => {
    req.query = { studentId: STUDENT, lessonPlanId };
    await invoke('checkIfSaved');
    expect(User.findById).toHaveBeenCalledWith(STUDENT);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(response()).toEqual({ success: true, isSaved });
  });
  test.each([{}, { educationProfiles: {} }, { educationProfiles: { student: {} } }])(
    'handles a student without saved interests %j',
    async (user) => {
      req.query = { studentId: STUDENT, lessonPlanId: LESSON };
      profile.lean.mockResolvedValue(user);
      await invoke('checkIfSaved');
      expect(response()).toEqual({ success: true, isSaved: false });
    },
  );
  test('returns 404 for an unknown student', async () => {
    req.query = { studentId: STUDENT, lessonPlanId: LESSON };
    profile.lean.mockResolvedValue(null);
    await invoke('checkIfSaved');
    expect(res.status).toHaveBeenCalledWith(404);
    expect(response().error).toBe('Student not found');
  });
  test('handles database failure without exposing details', async () => {
    req.query = { studentId: STUDENT, lessonPlanId: LESSON };
    profile.lean.mockRejectedValue(new Error('private failure'));
    await invoke('checkIfSaved');
    expect(res.status).toHaveBeenCalledWith(500);
    expect(response()).toEqual({ success: false, error: 'Failed to check saved status' });
  });
});
