jest.mock('../../models/educationTask', () => ({ find: jest.fn() }));

const EducationTask = require('../../models/educationTask');
const { getReportRange, getProgressOverTime } = require('./reportProgressService');

const date = (value) => new Date(value);
const task = (id, fields) => ({ _id: id, studentId: 'student', ...fields });

function mockTasks(tasks) {
  EducationTask.find.mockReturnValue({
    select: () => ({
      lean: () => ({ cursor: () => ({ eachAsync: async (callback) => tasks.forEach(callback) }) }),
    }),
  });
}

describe('weekly educator progress', () => {
  beforeEach(() => jest.clearAllMocks());

  it('groups completion and grade dates independently, including zero marks and letter grades', async () => {
    mockTasks([
      task('1', {
        status: 'graded',
        completedAt: date('2026-12-12T23:59:00-08:00'),
        gradeUpdatedAt: date('2026-12-13T00:00:00-08:00'),
        gradePostedAt: date('2026-12-21T12:00:00Z'),
        grade: 'A',
        marks: 9,
        maxMarks: 10,
      }),
      task('2', {
        status: 'completed',
        completedAt: date('2026-12-13T08:00:00Z'),
        gradeUpdatedAt: date('2026-12-15T12:00:00Z'),
        grade: 'pending',
        submissionStatus: 'Grade Updated',
        marks: 0,
        maxMarks: 10,
      }),
      task('3', { status: 'graded', gradeUpdatedAt: date('2026-12-13T12:00:00Z'), grade: 'F' }),
      task('4', { status: 'graded', gradePostedAt: date('2026-12-27T12:00:00Z'), grade: 'B' }),
      task('5', {
        status: 'graded',
        gradeUpdatedAt: date('2026-12-27T12:00:00Z'),
        grade: 'pending',
      }),
      task('6', { status: 'assigned', completedAt: date('2026-12-20T12:00:00Z'), grade: 'A' }),
      task('7', {
        status: 'completed',
        completedAt: date('invalid'),
        assignedAt: date('2026-12-20T12:00:00Z'),
        gradeUpdatedAt: date('invalid'),
        grade: 'A',
      }),
      task('8', { status: 'completed', completedAt: date('2026-12-13T12:00:00Z') }),
    ]);

    const progress = await getProgressOverTime(
      ['student'],
      getReportRange({ startDate: '2026-12-06', endDate: '2027-01-02' }),
    );
    expect(progress).toEqual([
      { weekStart: '2026-12-06', weekEnd: '2026-12-12', completedTasks: 1, averageScore: null },
      { weekStart: '2026-12-13', weekEnd: '2026-12-19', completedTasks: 2, averageScore: 30 },
      { weekStart: '2026-12-20', weekEnd: '2026-12-26', completedTasks: 0, averageScore: null },
      { weekStart: '2026-12-27', weekEnd: '2027-01-02', completedTasks: 0, averageScore: 75 },
    ]);
    expect(EducationTask.find).toHaveBeenCalledWith(
      expect.objectContaining({ studentId: { $in: ['student'] } }),
    );
  });

  it('deduplicates known subtask assignments before filtering and uses only the latest grade', async () => {
    const assignment = {
      studentId: 'student',
      lessonPlanId: 'lesson',
      subTaskId: 'subtask',
      status: 'graded',
    };
    mockTasks([
      task('1', {
        ...assignment,
        completedAt: date('2026-12-06T12:00:00Z'),
        gradeUpdatedAt: date('2026-12-06T12:00:00Z'),
        grade: 'A',
      }),
      task('2', {
        ...assignment,
        completedAt: date('2026-12-13T12:00:00Z'),
        gradeUpdatedAt: date('2026-12-13T12:00:00Z'),
        gradeType: 'numeric',
        grade: '0',
      }),
      task('3', { ...assignment, studentId: 'another', completedAt: date('2026-12-13T12:00:00Z') }),
    ]);
    expect(
      await getProgressOverTime(
        ['student', 'another'],
        getReportRange({ startDate: '2026-12-13', endDate: '2026-12-19' }),
      ),
    ).toEqual([
      { weekStart: '2026-12-13', weekEnd: '2026-12-19', completedTasks: 1, averageScore: 0 },
    ]);
  });

  it('uses Pacific week boundaries around daylight saving and applies inclusive dates', async () => {
    mockTasks([
      task('1', { status: 'completed', completedAt: date('2026-03-08T07:59:59Z') }),
      task('2', { status: 'completed', completedAt: date('2026-03-08T08:00:00Z') }),
      task('3', { status: 'completed', completedAt: date('2026-03-15T06:59:59Z') }),
      task('4', { status: 'completed', completedAt: date('2026-03-15T07:00:00Z') }),
    ]);
    expect(
      await getProgressOverTime(
        ['student'],
        getReportRange({ startDate: '2026-03-08', endDate: '2026-03-14' }),
      ),
    ).toEqual([
      { weekStart: '2026-03-08', weekEnd: '2026-03-14', completedTasks: 2, averageScore: null },
    ]);
  });

  it('returns no all-time history for an empty scope, but fills requested empty weeks', async () => {
    expect(await getProgressOverTime([], getReportRange({}))).toEqual([]);
    expect(
      await getProgressOverTime(
        [],
        getReportRange({ startDate: '2026-12-13', endDate: '2026-12-19' }),
      ),
    ).toEqual([
      { weekStart: '2026-12-13', weekEnd: '2026-12-19', completedTasks: 0, averageScore: null },
    ]);
    expect(EducationTask.find).not.toHaveBeenCalled();
  });

  it('rejects invalid or reversed dates', () => {
    expect(() => getReportRange({ startDate: '2026-02-30' })).toThrow('Invalid report date');
    expect(() => getReportRange({ startDate: '2026-12-19', endDate: '2026-12-13' })).toThrow(
      'Start date must be on or before end date',
    );
  });

  it('uses the earliest dated activity through the current week for an all-time report', async () => {
    mockTasks([
      task('1', { status: 'completed', assignedAt: date('2025-01-01T12:00:00Z') }),
      task('2', { status: 'graded', completedAt: date('2026-12-06T12:00:00Z'), grade: 'A' }),
    ]);
    expect(
      await getProgressOverTime(['student'], getReportRange({}, date('2026-12-19T12:00:00Z'))),
    ).toEqual([
      { weekStart: '2026-12-06', weekEnd: '2026-12-12', completedTasks: 1, averageScore: null },
      { weekStart: '2026-12-13', weekEnd: '2026-12-19', completedTasks: 0, averageScore: null },
    ]);
  });
});
