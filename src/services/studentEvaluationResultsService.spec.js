jest.mock('../models/userProfile', () => ({
  findById: jest.fn(),
  findByIdAndUpdate: jest.fn(),
}));

jest.mock('../models/notification', () => ({
  find: jest.fn(),
  updateMany: jest.fn(),
  create: jest.fn(),
}));

jest.mock('../models/studentEvaluation', () => ({
  find: jest.fn(),
  findOneAndUpdate: jest.fn(),
}));

jest.mock('../models/evaluationTask', () => ({
  find: jest.fn(),
  deleteMany: jest.fn(),
  insertMany: jest.fn(),
}));

const mongoose = require('mongoose');
const { ClientSession, TxnState } = require('mongodb/lib/core/sessions');
const { MongoError } = require('mongodb');
const UserProfile = require('../models/userProfile');
const Notification = require('../models/notification');
const StudentEvaluation = require('../models/studentEvaluation');
const EvaluationTask = require('../models/evaluationTask');
const service = require('./studentEvaluationResultsService');

const startSession = jest.spyOn(mongoose, 'startSession');
// Exercise the installed driver's actual retry algorithm with mocked operations;
// no connection or database writes are involved.
const mockSession = () => {
  const transaction = {
    state: TxnState.NO_TRANSACTION,
    get isActive() {
      return this.state === TxnState.TRANSACTION_IN_PROGRESS;
    },
  };
  const session = {
    transaction,
    inTransaction: jest.fn(() => transaction.isActive),
    startTransaction: jest.fn(() => {
      transaction.state = TxnState.TRANSACTION_IN_PROGRESS;
    }),
    commitTransaction: jest.fn(async () => {
      transaction.state = TxnState.TRANSACTION_COMMITTED;
    }),
    abortTransaction: jest.fn(async () => {
      transaction.state = TxnState.TRANSACTION_ABORTED;
    }),
    endSession: jest.fn().mockResolvedValue(),
  };
  session.withTransaction = jest.fn((callback) =>
    ClientSession.prototype.withTransaction.call(session, callback),
  );
  return session;
};

const validStudentId = '65cf6c3706d8ac105827bb2e';
const validTeacherId = '65cf6c3706d8ac105827bb2f';

describe('studentEvaluationResultsService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    startSession.mockResolvedValue(mockSession());

    UserProfile.findById.mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          _id: validStudentId,
          educationProfiles: {
            student: {
              lastEvaluationResultsViewedAt: null,
            },
          },
        }),
      }),
    });

    StudentEvaluation.find.mockReturnValue({
      session: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue([]),
    });

    Notification.find.mockReturnValue({
      sort: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      }),
    });

    UserProfile.findByIdAndUpdate.mockResolvedValue({});
    Notification.updateMany.mockResolvedValue({});
    Notification.create.mockResolvedValue({});
    StudentEvaluation.findOneAndUpdate.mockResolvedValue({ _id: validStudentId, category: 'Math' });
    EvaluationTask.deleteMany.mockResolvedValue({});
    EvaluationTask.insertMany.mockResolvedValue([]);
    EvaluationTask.find.mockReturnValue({
      session: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue([]),
    });
  });

  test('uses a sanitized ObjectId when querying student evaluations', async () => {
    await service.getStudentEvaluationResults(validStudentId);

    expect(StudentEvaluation.find).toHaveBeenCalledWith({
      studentId: expect.any(mongoose.Types.ObjectId),
    });
    expect(StudentEvaluation.find.mock.calls[0][0].studentId.toString()).toBe(validStudentId);
  });

  test('uses a sanitized ObjectId when querying notifications', async () => {
    await service.getEvaluationResultNotifications(validStudentId);

    expect(Notification.find).toHaveBeenCalledWith({
      recipient: expect.any(mongoose.Types.ObjectId),
      type: 'evaluation_results',
    });
    expect(Notification.find.mock.calls[0][0].recipient.toString()).toBe(validStudentId);
  });

  test('records the visit without marking notifications as read', async () => {
    const viewedAt = new Date('2026-12-22T00:00:00Z');
    await service.markEvaluationResultsViewed(validStudentId, viewedAt);

    expect(UserProfile.findByIdAndUpdate).toHaveBeenCalledWith(
      expect.any(mongoose.Types.ObjectId),
      { $set: { 'educationProfiles.student.lastEvaluationResultsViewedAt': viewedAt } },
      { new: true },
    );
    expect(UserProfile.findByIdAndUpdate.mock.calls[0][0].toString()).toBe(validStudentId);
    expect(Notification.updateMany).not.toHaveBeenCalled();
  });

  test('uses sanitized ObjectIds when publishing evaluation results', async () => {
    await service.publishStudentEvaluationResults({
      studentId: validStudentId,
      teacherId: validTeacherId,
      evaluations: [
        {
          category: 'Math',
          weightage: 100,
          totalItems: 5,
          completedItems: 5,
          marks: 90,
          percentage: 90,
          performanceLevel: 'Excellent',
          feedback: 'Strong work',
          tasks: [],
        },
      ],
    });

    expect(StudentEvaluation.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        studentId: expect.any(mongoose.Types.ObjectId),
        category: 'Math',
      }),
      expect.objectContaining({
        $set: expect.objectContaining({
          publishedBy: expect.any(mongoose.Types.ObjectId),
        }),
      }),
      expect.any(Object),
    );
    expect(StudentEvaluation.findOneAndUpdate.mock.calls[0][0].studentId.toString()).toBe(
      validStudentId,
    );
    expect(StudentEvaluation.findOneAndUpdate.mock.calls[0][1].$set.publishedBy.toString()).toBe(
      validTeacherId,
    );
  });
});

// All queries in these response-contract tests are mocked; no database is used.
// Cover populated, empty, and legacy records without equating unknown values with zero.
describe('evaluation results response contract', () => {
  const query = (value) => ({
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(value),
  });
  const category = (overrides = {}) => ({
    _id: 'category-1',
    category: 'Assignments',
    weightage: 100,
    totalItems: 1,
    completedItems: 1,
    marks: 8,
    maxMarks: 10,
    percentage: 80,
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  });
  const task = (overrides = {}) => ({
    _id: 'task-1',
    evaluationId: 'category-1',
    taskName: 'Essay',
    marks: 8,
    maxMarks: 10,
    percentage: 80,
    type: 'Essay',
    status: 'graded',
    feedback: 'Clear explanation',
    submissionDate: new Date('2026-01-01'),
    dueDate: new Date('2026-01-02'),
    ...overrides,
  });
  beforeEach(() => {
    jest.resetAllMocks();
    UserProfile.findById.mockReturnValue(query({ educationProfiles: { student: {} } }));
    StudentEvaluation.find.mockReturnValue(query([]));
    EvaluationTask.find.mockReturnValue(query([]));
  });

  test('returns a weighted score, marks, task details and authored general feedback', async () => {
    const updatedAt = new Date('2026-01-03');
    UserProfile.findById
      .mockReturnValueOnce(
        query({
          educationProfiles: {
            student: {
              evaluationFeedback: {
                authorId: validTeacherId,
                overall: 'Steady progress',
                strengths: ['Analysis'],
                improvements: ['Proofreading'],
                teacherTitle: 'Teacher',
                updatedAt,
              },
            },
          },
        }),
      )
      .mockReturnValueOnce(query({ firstName: 'Test', lastName: 'Teacher' }));
    StudentEvaluation.find.mockReturnValue(
      query([
        category({ weightage: 75 }),
        category({ _id: 'category-2', category: 'Quiz', weightage: 25, marks: 5, percentage: 50 }),
      ]),
    );
    EvaluationTask.find.mockReturnValue(
      query([
        task(),
        task({
          _id: 'task-2',
          evaluationId: 'category-2',
          percentage: 50,
          submissionDate: new Date('2026-01-03'),
        }),
      ]),
    );
    const result = await service.getStudentEvaluationResults(validStudentId);
    expect(result.summary).toMatchObject({
      overallScore: 72.5,
      averageScore: 65,
      earnedMarks: 13,
      maxMarks: 20,
      totalCategories: 2,
      totalTasks: 2,
      completedTasks: 2,
      onTimeSubmissions: 1,
      lateSubmissions: 1,
    });
    expect(result.categories[0]).toMatchObject({ marks: 8, maxMarks: 10, percentage: 80 });
    expect(result.taskResults[0]).toMatchObject({
      taskId: 'task-1',
      type: 'Essay',
      marks: 8,
      maxMarks: 10,
      feedback: 'Clear explanation',
      submissionStatus: 'on_time',
    });
    expect(result.categories[0].tasks[0]).toEqual(
      expect.objectContaining({ type: 'Essay', maxMarks: 10 }),
    );
    expect(result.teacherFeedback).toEqual({
      teacherName: 'Test Teacher',
      teacherTitle: 'Teacher',
      overall: 'Steady progress',
      strengths: ['Analysis'],
      improvements: ['Proofreading'],
      updatedAt,
    });
    expect(UserProfile.findById).toHaveBeenLastCalledWith(validTeacherId);
  });

  test('returns graded for a graded task with insufficient submission timing dates', async () => {
    StudentEvaluation.find.mockReturnValue(
      query([category({ weightage: 100, completedItems: 1 })]),
    );
    EvaluationTask.find.mockReturnValue(
      query([task({ status: 'graded', submissionDate: null, dueDate: null })]),
    );

    const result = await service.getStudentEvaluationResults(validStudentId);

    expect(result.taskResults[0]).toMatchObject({
      status: 'graded',
      submissionStatus: 'graded',
      dueDate: null,
    });
  });

  test('returns empty collections and unavailable scores for no evaluations', async () => {
    const result = await service.getStudentEvaluationResults(validStudentId);
    expect(result).toEqual({
      summary: {
        overallScore: null,
        averageScore: null,
        earnedMarks: null,
        maxMarks: null,
        totalCategories: 0,
        totalTasks: 0,
        completedTasks: 0,
        onTimeSubmissions: 0,
        lateSubmissions: 0,
        performanceLevel: null,
        performanceColor: null,
        lastPublishedAt: null,
      },
      categories: [],
      taskResults: [],
      teacherFeedback: {
        teacherName: null,
        teacherTitle: null,
        overall: null,
        strengths: [],
        improvements: [],
        updatedAt: null,
      },
    });
    expect(EvaluationTask.find).not.toHaveBeenCalled();
  });

  test('does not fabricate missing scores, marks, maxima, task types or feedback', async () => {
    StudentEvaluation.find.mockReturnValue(
      query([category({ marks: undefined, maxMarks: undefined, percentage: null })]),
    );
    EvaluationTask.find.mockReturnValue(
      query([task({ marks: null, maxMarks: undefined, percentage: undefined, type: undefined })]),
    );
    const result = await service.getStudentEvaluationResults(validStudentId);
    expect(result.summary).toMatchObject({
      overallScore: null,
      averageScore: null,
      earnedMarks: null,
      maxMarks: null,
      performanceLevel: null,
      performanceColor: null,
    });
    expect(result.categories[0]).toMatchObject({ marks: null, maxMarks: null, percentage: null });
    expect(result.taskResults[0]).toMatchObject({
      marks: null,
      maxMarks: null,
      percentage: null,
      type: null,
      performanceColor: null,
    });
    expect(result.teacherFeedback.strengths).toEqual([]);
  });

  test('preserves zero marks and scores and uses the existing zero-weight fallback', async () => {
    StudentEvaluation.find.mockReturnValue(
      query([category({ weightage: 0, marks: 0, maxMarks: 0, percentage: 0 })]),
    );
    EvaluationTask.find.mockReturnValue(query([task({ marks: 0, maxMarks: 0, percentage: 0 })]));
    const result = await service.getStudentEvaluationResults(validStudentId);
    expect(result.summary).toMatchObject({
      overallScore: 0,
      averageScore: 0,
      earnedMarks: 0,
      maxMarks: 0,
    });
    expect(result.taskResults[0]).toMatchObject({ marks: 0, maxMarks: 0, percentage: 0 });
  });

  test('uses known task scores for the average without inventing missing maximum marks', async () => {
    StudentEvaluation.find.mockReturnValue(query([category({ maxMarks: null })]));
    EvaluationTask.find.mockReturnValue(
      query([task({ percentage: 0 }), task({ percentage: null })]),
    );
    const result = await service.getStudentEvaluationResults(validStudentId);
    expect(result.summary).toMatchObject({
      overallScore: 80,
      averageScore: 0,
      earnedMarks: null,
      maxMarks: null,
    });
  });

  test('does not penalize an ungraded zero-weight category', async () => {
    StudentEvaluation.find.mockReturnValue(
      query([category(), category({ _id: 'category-2', weightage: 0, percentage: null })]),
    );
    const result = await service.getStudentEvaluationResults(validStudentId);
    expect(result.summary.overallScore).toBe(80);
    expect(result.taskResults).toEqual([]);
    expect(result.categories.every((item) => item.tasks.length === 0)).toBe(true);
  });

  test('does not assume a missing weight is zero', async () => {
    StudentEvaluation.find.mockReturnValue(query([category({ weightage: undefined })]));
    expect(
      (await service.getStudentEvaluationResults(validStudentId)).summary.overallScore,
    ).toBeNull();
  });

  test.each([undefined, null, -1, '25', NaN, Infinity])(
    'returns null for unavailable or invalid weight %p, even alongside zero weights',
    async (weightage) => {
      StudentEvaluation.find.mockReturnValue(
        query([category({ weightage }), category({ _id: 'category-2', weightage: 0 })]),
      );
      const { summary } = await service.getStudentEvaluationResults(validStudentId);
      expect(summary).toMatchObject({
        overallScore: null,
        performanceLevel: null,
        performanceColor: null,
      });
    },
  );

  test.each(
    [undefined, null, -1, 101, '80', NaN, Infinity].flatMap((percentage) =>
      [100, 0].map((weightage) => [percentage, weightage]),
    ),
  )(
    'returns null for required invalid percentage %p with weight %p',
    async (percentage, weightage) => {
      StudentEvaluation.find.mockReturnValue(query([category({ percentage, weightage })]));
      const { summary } = await service.getStudentEvaluationResults(validStudentId);
      expect(summary.overallScore).toBeNull();
    },
  );

  test.each([null, -1, 101, '80', NaN, Infinity])(
    'excludes zero-weight percentage %p from weighted arithmetic',
    async (percentage) => {
      StudentEvaluation.find.mockReturnValue(
        query([category(), category({ _id: 'category-2', weightage: 0, percentage })]),
      );
      expect((await service.getStudentEvaluationResults(validStudentId)).summary.overallScore).toBe(
        80,
      );
    },
  );

  test.each([
    [1, 2, 66.67],
    [0, 0, 50],
  ])('rounds scores with weights %p and %p', async (firstWeight, secondWeight, expected) => {
    StudentEvaluation.find.mockReturnValue(
      query([
        category({ weightage: firstWeight, percentage: 0 }),
        category({ _id: 'category-2', weightage: secondWeight, percentage: 100 }),
      ]),
    );
    expect((await service.getStudentEvaluationResults(validStudentId)).summary.overallScore).toBe(
      expected,
    );
  });

  test('keeps feedback when its author no longer exists', async () => {
    UserProfile.findById
      .mockReturnValueOnce(
        query({
          educationProfiles: {
            student: {
              evaluationFeedback: { authorId: validTeacherId, overall: 'Recorded feedback' },
            },
          },
        }),
      )
      .mockReturnValueOnce(query(null));
    const result = await service.getStudentEvaluationResults(validStudentId);
    expect(result.teacherFeedback).toMatchObject({
      teacherName: null,
      overall: 'Recorded feedback',
      strengths: [],
      improvements: [],
    });
  });
});

describe('atomic evaluation publishing', () => {
  let session;
  const mockStoredCategories = (categories) => {
    const storedQuery = {
      session: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue(categories),
    };
    StudentEvaluation.find.mockReturnValue(storedQuery);
    return storedQuery;
  };
  const payload = () => ({
    studentId: validStudentId,
    teacherId: validTeacherId,
    message: '<b>Published</b><script>alert(1)</script>',
    evaluations: [
      {
        category: ' Math ',
        weightage: 0,
        marks: 0,
        maxMarks: 10,
        percentage: 0,
        totalItems: 1,
        completedItems: 1,
        tasks: [
          {
            taskName: ' Essay ',
            type: 'Essay',
            marks: 0,
            maxMarks: 10,
            percentage: 0,
            weightage: 0,
            status: 'graded',
            dueDate: '2026-01-02',
            submissionDate: '2026-01-01',
          },
        ],
      },
    ],
    teacherFeedback: {
      overall: 'Good effort',
      strengths: ['Reasoning'],
      improvements: ['Practice'],
      teacherTitle: 'Teacher',
    },
  });
  beforeEach(() => {
    jest.resetAllMocks();
    session = mockSession();
    startSession.mockResolvedValue(session);
    UserProfile.findById.mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({ educationProfiles: { student: {} } }),
      }),
    });
    UserProfile.findByIdAndUpdate.mockResolvedValue({});
    StudentEvaluation.findOneAndUpdate.mockResolvedValue({ _id: 'evaluation-1', category: 'Math' });
    EvaluationTask.deleteMany.mockResolvedValue({});
    EvaluationTask.insertMany.mockResolvedValue([]);
    EvaluationTask.find.mockReturnValue({
      session: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue([]),
    });
    Notification.create.mockResolvedValue([]);
    mockStoredCategories([]);
  });

  test('scores every stored category in the notification, not only the published one', async () => {
    const storedQuery = mockStoredCategories([
      { category: 'Math', weightage: 60, percentage: 90 },
      { category: 'Science', weightage: 40, percentage: 60 },
    ]);
    await service.publishStudentEvaluationResults(payload());
    expect(StudentEvaluation.find.mock.calls[0][0].studentId.toString()).toBe(validStudentId);
    expect(storedQuery.session).toHaveBeenCalledWith(session);
    expect(Notification.create.mock.calls[0][0][0].message).toBe(
      '<b>Published</b><br />Overall score: 78%',
    );
  });

  test.each([
    ['shows a genuine zero score', 0, '<b>Published</b><br />Overall score: 0%'],
    ['omits an unavailable score', null, '<b>Published</b>'],
  ])('%s in the notification', async (_name, percentage, expected) => {
    mockStoredCategories([{ category: 'Math', weightage: 100, percentage }]);
    await service.publishStudentEvaluationResults(payload());
    expect(Notification.create.mock.calls[0][0][0].message).toBe(expected);
  });

  test('does not repeat the score when the transaction is retried', async () => {
    mockStoredCategories([{ category: 'Math', weightage: 100, percentage: 80 }]);
    session.withTransaction.mockImplementation(async (callback) => {
      await callback(session);
      await callback(session);
    });
    await service.publishStudentEvaluationResults(payload());
    expect(Notification.create).toHaveBeenCalledTimes(2);
    expect(Notification.create.mock.calls[1][0][0].message).toBe(
      '<b>Published</b><br />Overall score: 80%',
    );
  });

  test('awaits a session-bound task read before deletion and replacement', async () => {
    let resolveRead;
    const reading = new Promise((resolve) => {
      resolveRead = resolve;
    });
    let readStarted;
    const started = new Promise((resolve) => {
      readStarted = resolve;
    });
    const taskQuery = {
      session: jest.fn().mockReturnThis(),
      lean: jest.fn(() => {
        readStarted();
        return reading;
      }),
    };
    EvaluationTask.find.mockReturnValue(taskQuery);
    const publication = service.publishStudentEvaluationResults(payload());
    await started;
    expect(taskQuery.session).toHaveBeenCalledWith(session);
    expect(EvaluationTask.deleteMany).not.toHaveBeenCalled();
    expect(EvaluationTask.insertMany).not.toHaveBeenCalled();
    resolveRead([]);
    await publication;
    expect(EvaluationTask.deleteMany).toHaveBeenCalledWith(
      { evaluationId: 'evaluation-1' },
      { session },
    );
    expect(EvaluationTask.insertMany).toHaveBeenCalledWith(expect.any(Array), { session });
    expect(taskQuery.lean.mock.invocationCallOrder[0]).toBeLessThan(
      EvaluationTask.deleteMany.mock.invocationCallOrder[0],
    );
    expect(EvaluationTask.deleteMany.mock.invocationCallOrder[0]).toBeLessThan(
      EvaluationTask.insertMany.mock.invocationCallOrder[0],
    );
  });

  test('an empty task array deletes tasks without reading or inserting replacements', async () => {
    const input = payload();
    input.evaluations[0].tasks = [];
    await service.publishStudentEvaluationResults(input);
    expect(EvaluationTask.find).not.toHaveBeenCalled();
    expect(EvaluationTask.deleteMany).toHaveBeenCalledWith(
      { evaluationId: 'evaluation-1' },
      { session },
    );
    expect(EvaluationTask.insertMany).not.toHaveBeenCalled();
  });

  test('persists nullable fields, genuine zero values, feedback and sanitized notification in one session', async () => {
    const before = new Date();
    await service.publishStudentEvaluationResults(payload());
    expect(StudentEvaluation.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'Math' }),
      { $set: expect.objectContaining({ maxMarks: 10, marks: 0, weightage: 0, percentage: 0 }) },
      expect.objectContaining({ session, runValidators: true }),
    );
    expect(EvaluationTask.deleteMany).toHaveBeenCalledWith(
      { evaluationId: 'evaluation-1' },
      { session },
    );
    expect(EvaluationTask.insertMany).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          taskName: 'Essay',
          type: 'Essay',
          marks: 0,
          maxMarks: 10,
          weightage: 0,
          percentage: 0,
          dueDate: new Date('2026-01-02'),
        }),
      ],
      { session },
    );
    const updates = UserProfile.findByIdAndUpdate.mock.calls[0][1].$set;
    expect(updates['educationProfiles.student.lastEvaluationResultsViewedAt']).toBeNull();
    const feedback = updates['educationProfiles.student.evaluationFeedback'];
    expect(feedback).toMatchObject(payload().teacherFeedback);
    expect(feedback.authorId.toString()).toBe(validTeacherId);
    expect(feedback.updatedAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(UserProfile.findByIdAndUpdate.mock.calls[0][2]).toMatchObject({ session });
    expect(Notification.create).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          message: '<b>Published</b>',
          type: 'evaluation_results',
          metadata: { categories: ['Math'] },
        }),
      ],
      { session },
    );
    expect(session.commitTransaction).toHaveBeenCalledTimes(1);
    expect(session.abortTransaction).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  test('does not invent omitted grades or overwrite omitted general feedback', async () => {
    await service.publishStudentEvaluationResults({
      studentId: validStudentId,
      teacherId: validTeacherId,
      evaluations: [{ category: 'Math', tasks: [{ taskName: 'Ungraded' }] }],
    });
    expect(StudentEvaluation.findOneAndUpdate.mock.calls[0][1].$set).not.toHaveProperty('marks');
    expect(StudentEvaluation.findOneAndUpdate.mock.calls[0][1].$set).not.toHaveProperty('maxMarks');
    expect(StudentEvaluation.findOneAndUpdate.mock.calls[0][1].$set).not.toHaveProperty(
      'percentage',
    );
    expect(StudentEvaluation.findOneAndUpdate.mock.calls[0][1].$set).not.toHaveProperty(
      'weightage',
    );
    expect(EvaluationTask.insertMany.mock.calls[0][0][0]).toMatchObject({
      marks: 0,
      maxMarks: null,
      percentage: 0,
      type: null,
      status: 'pending',
    });
    expect(UserProfile.findByIdAndUpdate.mock.calls[0][1].$set).not.toHaveProperty(
      'educationProfiles.student.evaluationFeedback',
    );
  });

  test('allows explicit null category values to clear scores and explicit zero to remain zero', async () => {
    await service.publishStudentEvaluationResults({
      studentId: validStudentId,
      teacherId: validTeacherId,
      evaluations: [
        {
          category: 'Math',
          weightage: 0,
          marks: null,
          maxMarks: null,
          percentage: 0,
          tasks: [],
        },
      ],
    });

    expect(StudentEvaluation.findOneAndUpdate.mock.calls[0][1].$set).toMatchObject({
      weightage: 0,
      marks: null,
      maxMarks: null,
      percentage: 0,
    });
  });

  test('preserves existing task values for omitted fields and explicit null/zero values', async () => {
    EvaluationTask.find.mockReturnValue({
      session: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue([
        {
          _id: 'existing-task-id',
          evaluationId: 'evaluation-1',
          taskName: 'Essay',
          weightage: 40,
          marks: 85,
          maxMarks: 100,
          percentage: 85,
          type: 'Essay',
          status: 'graded',
          feedback: 'Existing feedback',
        },
      ]),
    });

    await service.publishStudentEvaluationResults({
      studentId: validStudentId,
      teacherId: validTeacherId,
      evaluations: [
        {
          category: 'Math',
          tasks: [
            {
              taskName: 'Essay',
              marks: null,
              percentage: 0,
            },
          ],
        },
      ],
    });

    expect(EvaluationTask.insertMany.mock.calls[0][0][0]).toMatchObject({
      _id: 'existing-task-id',
      taskName: 'Essay',
      weightage: 40,
      marks: null,
      maxMarks: 100,
      percentage: 0,
      type: 'Essay',
      status: 'graded',
      feedback: 'Existing feedback',
    });
  });

  test('merges supplied general feedback with existing feedback when fields are omitted', async () => {
    UserProfile.findById.mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          educationProfiles: {
            student: {
              lastEvaluationResultsViewedAt: null,
              evaluationFeedback: {
                overall: 'Existing overall',
                strengths: ['Existing strength'],
                improvements: ['Existing improvement'],
                teacherTitle: 'Existing title',
              },
            },
          },
        }),
      }),
    });

    await service.publishStudentEvaluationResults({
      studentId: validStudentId,
      teacherId: validTeacherId,
      evaluations: [{ category: 'Math', tasks: [] }],
      teacherFeedback: {
        overall: 'Updated overall',
      },
    });

    expect(
      UserProfile.findByIdAndUpdate.mock.calls[0][1].$set[
        'educationProfiles.student.evaluationFeedback'
      ],
    ).toMatchObject({
      overall: 'Updated overall',
      strengths: ['Existing strength'],
      improvements: ['Existing improvement'],
      teacherTitle: 'Existing title',
      authorId: expect.any(mongoose.Types.ObjectId),
    });
  });

  test.each([
    [
      'student ID',
      (p) => {
        p.studentId = 'invalid';
      },
    ],
    [
      'teacher ID',
      (p) => {
        p.teacherId = 'invalid';
      },
    ],
    [
      'null category',
      (p) => {
        p.evaluations.push(null);
      },
    ],
    [
      'blank category',
      (p) => {
        p.evaluations[0].category = ' ';
      },
    ],
    [
      'duplicate category',
      (p) => {
        p.evaluations.push({ category: 'math', tasks: [] });
      },
    ],
    [
      'invalid task',
      (p) => {
        p.evaluations[0].tasks.push('bad');
      },
    ],
    [
      'duplicate task',
      (p) => {
        p.evaluations[0].tasks.push({ taskName: 'essay' });
      },
    ],
    [
      'negative marks',
      (p) => {
        p.evaluations[0].marks = -1;
      },
    ],
    [
      'infinite weight',
      (p) => {
        p.evaluations[0].weightage = Infinity;
      },
    ],
    [
      'string percentage',
      (p) => {
        p.evaluations[0].percentage = '80';
      },
    ],
    [
      'high task percentage',
      (p) => {
        p.evaluations[0].tasks[0].percentage = 101;
      },
    ],
    [
      'invalid maximum',
      (p) => {
        p.evaluations[0].tasks[0].maxMarks = -1;
      },
    ],
    [
      'invalid status',
      (p) => {
        p.evaluations[0].tasks[0].status = 'unknown';
      },
    ],
    [
      'invalid date',
      (p) => {
        p.evaluations[0].tasks[0].dueDate = '2026-02-30';
      },
    ],
    [
      'feedback list',
      (p) => {
        p.teacherFeedback.strengths = 'bad';
      },
    ],
    [
      'spoofed author',
      (p) => {
        p.teacherFeedback.authorId = validStudentId;
      },
    ],
    [
      'empty sanitized message',
      (p) => {
        p.message = '<script>bad</script>';
      },
    ],
  ])('rejects %s before any writes', async (name, mutate) => {
    const input = payload();
    mutate(input);
    await expect(service.publishStudentEvaluationResults(input)).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(startSession).not.toHaveBeenCalled();
    expect(StudentEvaluation.findOneAndUpdate).not.toHaveBeenCalled();
    expect(EvaluationTask.deleteMany).not.toHaveBeenCalled();
    expect(UserProfile.findByIdAndUpdate).not.toHaveBeenCalled();
    expect(Notification.create).not.toHaveBeenCalled();
  });

  test.each(['category', 'delete', 'insert', 'profile', 'notification'])(
    'aborts and closes the session on %s failure without committing',
    async (stage) => {
      const operation = {
        category: StudentEvaluation.findOneAndUpdate,
        delete: EvaluationTask.deleteMany,
        insert: EvaluationTask.insertMany,
        profile: UserProfile.findByIdAndUpdate,
        notification: Notification.create,
      }[stage];
      operation.mockRejectedValueOnce(new Error('Write failed'));
      await expect(service.publishStudentEvaluationResults(payload())).rejects.toThrow(
        'Write failed',
      );
      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
      expect(session.commitTransaction).not.toHaveBeenCalled();
      expect(session.endSession).toHaveBeenCalledTimes(1);
      if (stage !== 'notification') expect(Notification.create).not.toHaveBeenCalled();
    },
  );

  test('awaits task insertion before starting the next category', async () => {
    const input = payload();
    input.evaluations.push({ category: 'Science', tasks: [] });
    let release;
    const waiting = new Promise((resolve) => {
      release = resolve;
    });
    let reached;
    const inserted = new Promise((resolve) => {
      reached = resolve;
    });
    EvaluationTask.insertMany.mockImplementationOnce(() => {
      reached();
      return waiting;
    });
    const publication = service.publishStudentEvaluationResults(input);
    await inserted;
    expect(StudentEvaluation.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(Notification.create).not.toHaveBeenCalled();
    release([]);
    await publication;
    expect(StudentEvaluation.findOneAndUpdate).toHaveBeenCalledTimes(2);
  });
  test('preserves the driver error when automatic abort and cleanup fail', async () => {
    const original = new Error('Original write failure');
    const abortError = new Error('Abort failed');
    EvaluationTask.insertMany.mockRejectedValueOnce(original);
    // An exceptional abort rejection is propagated by the installed driver.
    session.abortTransaction.mockRejectedValue(abortError);
    session.endSession.mockRejectedValue(new Error('Cleanup failed'));
    await expect(service.publishStudentEvaluationResults(payload())).rejects.toBe(abortError);
    expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    expect(session.commitTransaction).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  test('does not abort an inactive failed transaction', async () => {
    const original = new Error('Write failed');
    EvaluationTask.insertMany.mockImplementationOnce(async () => {
      session.transaction.state = TxnState.TRANSACTION_ABORTED;
      throw original;
    });
    await expect(service.publishStudentEvaluationResults(payload())).rejects.toBe(original);
    expect(session.abortTransaction).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  test('returns a successful publication even if session cleanup fails', async () => {
    session.endSession.mockRejectedValueOnce(new Error('Cleanup failed'));
    await expect(service.publishStudentEvaluationResults(payload())).resolves.toEqual([
      { _id: 'evaluation-1', category: 'Math' },
    ]);
    expect(session.commitTransaction).toHaveBeenCalledTimes(1);
    expect(session.abortTransaction).not.toHaveBeenCalled();
  });

  test('preserves commit failure without aborting or rerunning writes', async () => {
    const original = new Error('Commit failed');
    session.commitTransaction.mockImplementationOnce(async () => {
      session.transaction.state = TxnState.TRANSACTION_COMMITTED;
      throw original;
    });
    session.endSession.mockRejectedValueOnce(new Error('Cleanup failed'));
    await expect(service.publishStudentEvaluationResults(payload())).rejects.toBe(original);
    expect(session.abortTransaction).not.toHaveBeenCalled();
    expect(StudentEvaluation.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  test('retries uncertain commit without duplicating publication writes', async () => {
    const uncertain = new MongoError('Commit acknowledgment lost');
    uncertain.addErrorLabel('UnknownTransactionCommitResult');
    session.commitTransaction.mockImplementationOnce(async () => {
      session.transaction.state = TxnState.TRANSACTION_COMMITTED;
      throw uncertain;
    });
    await service.publishStudentEvaluationResults(payload());
    expect(session.commitTransaction).toHaveBeenCalledTimes(2);
    expect(session.startTransaction).toHaveBeenCalledTimes(1);
    expect(StudentEvaluation.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(EvaluationTask.insertMany).toHaveBeenCalledTimes(1);
    expect(Notification.create).toHaveBeenCalledTimes(1);
    expect(session.abortTransaction).not.toHaveBeenCalled();
  });

  test('leaves an unresolved commit outcome intact without rerunning writes', async () => {
    const uncertain = new MongoError('Commit deadline exceeded');
    uncertain.code = 50;
    uncertain.addErrorLabel('UnknownTransactionCommitResult');
    session.commitTransaction.mockImplementationOnce(async () => {
      session.transaction.state = TxnState.TRANSACTION_COMMITTED;
      throw uncertain;
    });
    await expect(service.publishStudentEvaluationResults(payload())).rejects.toBe(uncertain);
    expect(session.abortTransaction).not.toHaveBeenCalled();
    expect(Notification.create).toHaveBeenCalledTimes(1);
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  test('retries the whole transaction only for a transient transaction failure', async () => {
    const transient = new MongoError('Write conflict');
    transient.addErrorLabel('TransientTransactionError');
    EvaluationTask.insertMany.mockRejectedValueOnce(transient);
    await service.publishStudentEvaluationResults(payload());
    expect(session.startTransaction).toHaveBeenCalledTimes(2);
    expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    expect(session.commitTransaction).toHaveBeenCalledTimes(1);
    expect(StudentEvaluation.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(Notification.create).toHaveBeenCalledTimes(1);
  });

  test('does not write when MongoDB rejects transactions on a standalone server', async () => {
    const standaloneError = new Error(
      'Transaction numbers are only allowed on a replica set member or mongos',
    );
    session.startTransaction.mockImplementationOnce(() => {
      throw standaloneError;
    });

    await expect(service.publishStudentEvaluationResults(payload())).rejects.toBe(standaloneError);
    expect(StudentEvaluation.findOneAndUpdate).not.toHaveBeenCalled();
    expect(EvaluationTask.deleteMany).not.toHaveBeenCalled();
    expect(EvaluationTask.insertMany).not.toHaveBeenCalled();
    expect(UserProfile.findByIdAndUpdate).not.toHaveBeenCalled();
    expect(Notification.create).not.toHaveBeenCalled();
    expect(session.abortTransaction).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  test('cleans up after transaction startup fails without masking the error', async () => {
    const original = new Error('Cannot start transaction');
    session.startTransaction.mockImplementationOnce(() => {
      throw original;
    });
    await expect(service.publishStudentEvaluationResults(payload())).rejects.toBe(original);
    expect(session.abortTransaction).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  test('preserves retry startup failure after a transient write failure', async () => {
    const transient = new MongoError('Write conflict');
    transient.addErrorLabel('TransientTransactionError');
    const startupError = new Error('Retry cannot start');
    EvaluationTask.insertMany.mockRejectedValueOnce(transient);
    session.startTransaction
      .mockImplementationOnce(() => {
        session.transaction.state = TxnState.TRANSACTION_IN_PROGRESS;
      })
      .mockImplementationOnce(() => {
        throw startupError;
      });
    await expect(service.publishStudentEvaluationResults(payload())).rejects.toBe(startupError);
    expect(session.startTransaction).toHaveBeenCalledTimes(2);
    expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    expect(session.commitTransaction).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  test('preserves terminal commit failure after retrying a transient write failure', async () => {
    const transient = new MongoError('Write conflict');
    transient.addErrorLabel('TransientTransactionError');
    const commitError = new MongoError('Terminal commit failure');
    EvaluationTask.insertMany.mockRejectedValueOnce(transient);
    session.commitTransaction.mockImplementationOnce(async () => {
      session.transaction.state = TxnState.TRANSACTION_COMMITTED;
      throw commitError;
    });
    await expect(service.publishStudentEvaluationResults(payload())).rejects.toBe(commitError);
    expect(session.startTransaction).toHaveBeenCalledTimes(2);
    expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    expect(session.commitTransaction).toHaveBeenCalledTimes(1);
    expect(Notification.create).toHaveBeenCalledTimes(1);
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  test('preserves a different terminal write error on the next transaction attempt', async () => {
    const transient = new MongoError('Write conflict');
    transient.addErrorLabel('TransientTransactionError');
    const terminalError = new Error('Terminal write failure');
    EvaluationTask.insertMany.mockRejectedValueOnce(transient).mockRejectedValueOnce(terminalError);
    await expect(service.publishStudentEvaluationResults(payload())).rejects.toBe(terminalError);
    expect(session.startTransaction).toHaveBeenCalledTimes(2);
    expect(session.abortTransaction).toHaveBeenCalledTimes(2);
    expect(session.commitTransaction).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  test('retries multiple uncertain commits without repeating any publication writes', async () => {
    const uncertainCommit = async () => {
      session.transaction.state = TxnState.TRANSACTION_COMMITTED;
      const uncertain = new MongoError('Commit acknowledgment lost');
      uncertain.addErrorLabel('UnknownTransactionCommitResult');
      throw uncertain;
    };
    session.commitTransaction
      .mockImplementationOnce(uncertainCommit)
      .mockImplementationOnce(uncertainCommit);
    await expect(service.publishStudentEvaluationResults(payload())).resolves.toEqual([
      { _id: 'evaluation-1', category: 'Math' },
    ]);
    expect(session.commitTransaction).toHaveBeenCalledTimes(3);
    expect(session.startTransaction).toHaveBeenCalledTimes(1);
    expect(StudentEvaluation.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(EvaluationTask.deleteMany).toHaveBeenCalledTimes(1);
    expect(EvaluationTask.insertMany).toHaveBeenCalledTimes(1);
    expect(UserProfile.findByIdAndUpdate).toHaveBeenCalledTimes(1);
    expect(Notification.create).toHaveBeenCalledTimes(1);
    expect(session.abortTransaction).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  test('preserves the original write error after a normal automatic abort', async () => {
    const original = new Error('Write failed');
    EvaluationTask.insertMany.mockRejectedValueOnce(original);
    // Normal driver aborts resolve and transition to aborted, even on command errors.
    await expect(service.publishStudentEvaluationResults(payload())).rejects.toBe(original);
    expect(session.transaction.state).toBe(TxnState.TRANSACTION_ABORTED);
    expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    expect(session.commitTransaction).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });
});
