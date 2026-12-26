jest.mock('../../models/educationTask', () => ({ find: jest.fn() }));
jest.mock('../../models/progress', () => ({ find: jest.fn() }));
jest.mock('../../models/userProfile', () => ({ findById: jest.fn(), distinct: jest.fn() }));
jest.mock('../../models/studentGroup', () => ({ find: jest.fn() }));
jest.mock('../../models/studentGroupMember', () => ({ distinct: jest.fn() }));
jest.mock('../../models/lessonPlan', () => ({}));

const EducationTask = require('../../models/educationTask');
const Progress = require('../../models/progress');
const UserProfile = require('../../models/userProfile');
const StudentGroup = require('../../models/studentGroup');
const StudentGroupMember = require('../../models/studentGroupMember');
const studentReportController = require('../studentReportController');

const STUDENT_ID = '507f1f77bcf86cd799439011';
const LESSON_A = { _id: 'lessonA', title: 'React for Beginners', theme: 'Coding' };
const LESSON_B = { _id: 'lessonB', title: 'Algebra', theme: 'Math' };

const student = {
  _id: STUDENT_ID,
  firstName: 'John',
  lastName: 'Doe',
  email: 'john@example.com',
  grade: '8',
  role: 'Student',
};

// EducationTask.find(...).populate(...).populate(...).lean()
const taskQuery = (tasks) => {
  const chain = {
    select: jest.fn(() => chain),
    populate: jest.fn(() => chain),
    lean: jest.fn().mockResolvedValue(tasks),
  };
  return chain;
};

// Progress.find(...).populate(...).lean()
const progressQuery = (progress) => ({
  populate: jest.fn(() => ({ lean: jest.fn().mockResolvedValue(progress) })),
});

// UserProfile.findById(...).select(...).lean()
const studentQuery = (doc) => ({
  select: jest.fn(() => ({ lean: jest.fn().mockResolvedValue(doc) })),
});

const mockData = ({ tasks = [], progress = [], profile = student } = {}) => {
  EducationTask.find.mockReturnValue(taskQuery(tasks));
  Progress.find.mockReturnValue(progressQuery(progress));
  UserProfile.findById.mockReturnValue(studentQuery(profile));
};

const makeRes = () => {
  const res = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

const task = (status, extra = {}) => ({
  _id: `t-${Math.random()}`,
  status,
  type: 'read',
  lessonPlanId: LESSON_A,
  assignedAt: '2026-01-01T00:00:00Z',
  ...extra,
});

describe('studentReportController', () => {
  let controller;
  let res;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = studentReportController();
    res = makeRes();
  });

  const getReport = async (query = {}, requestor = undefined) => {
    await controller.getStudentReport(
      { params: { studentId: STUDENT_ID }, query, body: { requestor } },
      res,
    );
    return res.json.mock.calls[0][0];
  };

  describe('getStudentReport: task status counts', () => {
    it('counts "Assigned" with a capital A as assigned, so the totals add up', async () => {
      // the dev case from the task: 364 capital-A tasks plus 2 normal ones
      const tasks = [
        ...Array.from({ length: 364 }, () => task('Assigned')),
        task('assigned'),
        task('completed'),
      ];
      mockData({ tasks });

      const report = await getReport();

      const { byStatus } = report.taskPerformance;
      expect(byStatus.assigned).toBe(365);
      expect(byStatus.completed).toBe(1);
      const sum = Object.values(byStatus).reduce((a, b) => a + b, 0);
      expect(sum).toBe(366);
      expect(report.overallPerformanceSummary.totalTasksAssigned).toBe(366);
    });

    it('counts submitted and changes_requested, which were never counted before', async () => {
      mockData({
        tasks: [task('submitted'), task('Changes Requested'), task('changes-requested')],
      });

      const { byStatus } = (await getReport()).taskPerformance;

      expect(byStatus.submitted).toBe(1);
      expect(byStatus.changes_requested).toBe(2);
    });

    it('always lists the known statuses, even with no tasks', async () => {
      mockData({ tasks: [] });

      const report = await getReport();

      expect(report.taskPerformance.byStatus).toEqual({
        assigned: 0,
        in_progress: 0,
        submitted: 0,
        changes_requested: 0,
        completed: 0,
        graded: 0,
      });
      expect(report.taskPerformance.avgHoursPerTask).toBe(0);
      expect(report.overallPerformanceSummary.completionPercentage).toBe(0);
    });

    it('keeps statuses it does not know, and counts a missing status as unknown', async () => {
      mockData({
        tasks: [task('archived'), task(undefined), task('   '), task(42), task(' IN PROGRESS ')],
      });

      const { byStatus } = (await getReport()).taskPerformance;

      expect(byStatus.archived).toBe(1);
      expect(byStatus.unknown).toBe(3);
      expect(byStatus.in_progress).toBe(1);
      expect(Object.values(byStatus).reduce((a, b) => a + b, 0)).toBe(5);
    });

    it('counts completed and graded in any case as done', async () => {
      mockData({
        tasks: [task('Completed'), task('GRADED'), task('Assigned'), task('submitted')],
      });

      const { overallPerformanceSummary } = await getReport();

      expect(overallPerformanceSummary.totalTasksCompleted).toBe(2);
      expect(overallPerformanceSummary.completionPercentage).toBe(50);
    });
  });

  describe('getStudentReport: other report sections', () => {
    it('builds the student info, task types, hours and lesson summary', async () => {
      const tasks = [
        task('completed', { type: 'quiz', loggedHours: 2, grade: 'A' }),
        task('Assigned', { type: 'read', loggedHours: 1 }),
        task('graded', { type: 'project', lessonPlanId: LESSON_B, grade: 'C', loggedHours: 3 }),
        task('assigned', { type: 'write', lessonPlanId: null }),
      ];
      mockData({ tasks });

      const report = await getReport();

      expect(report.studentInfo).toEqual({
        id: STUDENT_ID,
        firstName: 'John',
        lastName: 'Doe',
        email: 'john@example.com',
        grade: '8',
        role: 'Student',
      });
      expect(report.taskPerformance.byType).toEqual({
        read: 1,
        write: 1,
        practice: 0,
        quiz: 1,
        project: 1,
      });
      expect(report.taskPerformance.totalHoursLogged).toBe(6);
      expect(report.taskPerformance.avgHoursPerTask).toBe(1.5);
      expect(report.overallPerformanceSummary.averageGrade).toBe('B');
      expect(report.lessonCompletionSummary).toEqual([
        {
          lessonId: 'lessonA',
          title: 'React for Beginners',
          theme: 'Coding',
          totalTasks: 2,
          completedTasks: 1,
          completionPercentage: 50,
        },
        {
          lessonId: 'lessonB',
          title: 'Algebra',
          theme: 'Math',
          totalTasks: 1,
          completedTasks: 1,
          completionPercentage: 100,
        },
      ]);
    });

    it('counts a grade it does not know as 0 in the average', async () => {
      mockData({ tasks: [task('graded', { grade: 'A' }), task('graded', { grade: 'Z' })] });

      // (4 + 0) / 2 = 2, which is a C
      expect((await getReport()).overallPerformanceSummary.averageGrade).toBe('C');
    });

    it('reports N/A as the average grade when nothing is graded', async () => {
      mockData({ tasks: [task('assigned', { grade: 'pending' })] });

      expect((await getReport()).overallPerformanceSummary.averageGrade).toBe('N/A');
    });

    it('builds progress metrics from grades and completions', async () => {
      const progress = [
        { status: 'completed', grade: 'A', lastUpdated: '2026-01-03', atomId: { name: 'Atom 1' } },
        { status: 'in_progress', grade: 'B', lastUpdated: '2026-01-02' },
        { status: 'completed', grade: 'pending', lastUpdated: '2026-01-01' },
        { status: 'completed', grade: 'Z', lastUpdated: '2026-01-04' },
      ];
      mockData({ progress });

      const { progressMetrics, overallPerformanceSummary } = await getReport();

      expect(progressMetrics).toEqual({
        totalAttempts: 4,
        completedAttempts: 3,
        completionRate: 75,
        averageScore: '2.33',
        gradeDistribution: { A: 1, B: 1, C: 0, D: 0, F: 0 },
      });
      expect(overallPerformanceSummary.averageAssessmentScore).toBe('2.33');
    });

    it('shows the newest 20 timeline entries with normalized task statuses', async () => {
      const tasks = Array.from({ length: 25 }, (_, i) =>
        task('Assigned', { assignedAt: `2026-01-${String(i + 1).padStart(2, '0')}T00:00:00Z` }),
      );
      tasks.push(task('completed', { completedAt: '2026-03-01T00:00:00Z' }));
      const progress = [{ status: 'completed', lastUpdated: '2026-02-15T00:00:00Z' }];
      mockData({ tasks, progress });

      const { timeline } = await getReport();

      expect(timeline).toHaveLength(20);
      expect(timeline[0]).toEqual({
        type: 'task',
        date: '2026-03-01T00:00:00Z',
        title: 'read',
        status: 'completed',
      });
      expect(timeline[1]).toEqual({
        type: 'progress',
        date: '2026-02-15T00:00:00Z',
        title: 'Progress Update',
        status: 'completed',
      });
      expect(timeline[2].status).toBe('assigned');
    });

    it('filters by date only when both dates are given', async () => {
      mockData();

      await getReport({ startDate: '2026-01-01', endDate: '2026-01-31' });

      expect(EducationTask.find).toHaveBeenCalledWith({
        studentId: STUDENT_ID,
        createdAt: { $gte: new Date('2026-01-01'), $lte: new Date('2026-01-31') },
      });
      const report = res.json.mock.calls[0][0];
      expect(report.reportPeriod.startDate).toBe('2026-01-01');
      expect(report.reportPeriod.endDate).toBe('2026-01-31');
    });

    it('does not filter by date when only one date is given', async () => {
      mockData();

      const report = await getReport({ startDate: '2026-01-01' });

      expect(EducationTask.find).toHaveBeenCalledWith({ studentId: STUDENT_ID });
      expect(report.reportPeriod.endDate).toBe('Present');
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  describe('class comparisons', () => {
    const educator = { role: 'Educator', requestorId: 'teacher' };
    const admin = { role: 'Administrator', requestorId: 'admin' };
    const group = { _id: 'group', name: 'Grade 8' };
    const peer = '507f1f77bcf86cd799439012';

    const mockClass = (tasks, peerTasks) => {
      mockData({ tasks });
      StudentGroupMember.distinct.mockResolvedValueOnce([group._id]).mockResolvedValueOnce([peer]);
      StudentGroup.find.mockReturnValue(studentQuery([group]));
      UserProfile.distinct.mockResolvedValue([peer]);
      EducationTask.find
        .mockReturnValueOnce(taskQuery(tasks))
        .mockReturnValueOnce(taskQuery(peerTasks));
    };

    it('weights students equally and combines lessons of the same theme before averaging', async () => {
      const studentTasks = [
        task('graded', { marks: 82, maxMarks: 100, loggedHours: 2 }),
        task('in progress', { lessonPlanId: { ...LESSON_A, _id: 'another' }, loggedHours: 1 }),
        task('assigned', { lessonPlanId: LESSON_B }),
      ];
      mockClass(studentTasks, [
        task('completed', { studentId: peer, grade: '54', loggedHours: 1 }),
      ]);
      const report = await getReport({ startDate: '2026-01-01', endDate: '2026-01-31' }, educator);

      expect(report.classNames).toEqual(['Grade 8']);
      expect(report.metrics).toEqual({
        averageScore: 82,
        lessonsCompleted: 1,
        engagementRate: 66.67,
        timeSpent: 3,
      });
      expect(report.classAverages).toEqual({
        averageScore: 68,
        lessonsCompleted: 1,
        engagementRate: 83.33,
        timeSpent: 2,
      });
      expect(report.lessonThemes).toEqual([
        { theme: 'Coding', completionPercentage: 50, classAverage: 75 },
        { theme: 'Math', completionPercentage: 0, classAverage: 0 },
      ]);
      expect(StudentGroup.find).toHaveBeenCalledWith({
        _id: { $in: [group._id] },
        educator_id: educator.requestorId,
      });
      expect(EducationTask.find).toHaveBeenCalledWith({
        studentId: { $in: [peer] },
        createdAt: { $gte: new Date('2026-01-01'), $lte: new Date('2026-01-31') },
      });
    });

    it('keeps zero scores and hours but ignores absent grades and a zero maximum', async () => {
      mockClass(
        [],
        [
          task('assigned', { studentId: peer, grade: 'pending', marks: 10, maxMarks: 0 }),
          task('graded', { studentId: peer, marks: 0, maxMarks: 20, loggedHours: 0 }),
        ],
      );
      const report = await getReport({}, admin);
      expect(report.metrics.averageScore).toBeNull();
      expect(report.classAverages).toEqual({
        averageScore: 0,
        lessonsCompleted: 0,
        engagementRate: 50,
        timeSpent: 0,
      });
      expect(StudentGroup.find).toHaveBeenCalledWith({ _id: { $in: [group._id] } });
    });

    it('returns unavailable averages for a student without a class', async () => {
      mockData({ tasks: [task('graded', { grade: 'A' })] });
      StudentGroupMember.distinct.mockResolvedValueOnce([]);
      const report = await getReport({}, educator);
      expect(report.classAverages).toEqual({
        averageScore: null,
        lessonsCompleted: null,
        engagementRate: null,
        timeSpent: null,
      });
      expect(report.lessonThemes[0].classAverage).toBeNull();
      expect(EducationTask.find).toHaveBeenCalledTimes(1);
    });

    it('returns null averages when the class has no activity', async () => {
      mockClass([], []);
      const report = await getReport({}, educator);
      expect(report.classAverages).toEqual({
        averageScore: null,
        lessonsCompleted: null,
        engagementRate: null,
        timeSpent: null,
      });
      expect(report.lessonThemes).toEqual([]);
    });

    it('skips group data for other roles', async () => {
      mockData();
      const report = await getReport({}, { role: 'student', requestorId: STUDENT_ID });
      expect(StudentGroupMember.distinct).not.toHaveBeenCalled();
      expect(report.classNames).toEqual([]);
    });
  });

  describe('getStudentReport: errors', () => {
    it('returns 400 for an invalid student id', async () => {
      await controller.getStudentReport({ params: { studentId: 'nope' }, query: {} }, res);

      expect(EducationTask.find).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'Invalid Student ID' });
    });

    it('returns 404 when the student does not exist', async () => {
      mockData({ profile: null });

      await controller.getStudentReport({ params: { studentId: STUDENT_ID }, query: {} }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Student not found' });
    });

    it('returns 500 when a query fails', async () => {
      mockData();
      EducationTask.find.mockImplementation(() => {
        throw new Error('db down');
      });

      await controller.getStudentReport({ params: { studentId: STUDENT_ID }, query: {} }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'Failed to generate report' });
    });
  });

  describe('getStudentReportExport', () => {
    it('exports the report with normalized task statuses', async () => {
      const tasks = [
        task('Assigned', { _id: 't1', grade: 'pending' }),
        task('graded', { _id: 't2', grade: 'A' }),
      ];
      const progress = [
        { _id: 'p1', status: 'completed', atomId: { name: 'Atom 1' } },
        { _id: 'p2' },
      ];
      mockData({ tasks, progress });

      await controller.getStudentReportExport(
        { params: { studentId: STUDENT_ID }, query: { format: 'csv' } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(200);
      const body = res.json.mock.calls[0][0];
      expect(body.success).toBe(true);
      expect(body.format).toBe('csv');
      expect(body.data.taskPerformance.byStatus.assigned).toBe(1);
      expect(body.data.tasks).toEqual([
        { id: 't1', type: 'read', status: 'assigned', grade: 'pending' },
        { id: 't2', type: 'read', status: 'graded', grade: 'A' },
      ]);
      expect(body.data.progress).toEqual([
        { id: 'p1', atom: 'Atom 1', status: 'completed' },
        { id: 'p2', atom: undefined, status: undefined },
      ]);
    });

    it('defaults the format to json', async () => {
      mockData();

      await controller.getStudentReportExport(
        { params: { studentId: STUDENT_ID }, query: {} },
        res,
      );

      expect(res.json.mock.calls[0][0].format).toBe('json');
    });

    it('returns 404 when the student does not exist', async () => {
      mockData({ profile: null });

      await controller.getStudentReportExport(
        { params: { studentId: STUDENT_ID }, query: {} },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Student not found' });
    });

    it('returns 500 when a query fails', async () => {
      mockData();
      UserProfile.findById.mockImplementation(() => {
        throw new Error('db down');
      });

      await controller.getStudentReportExport(
        { params: { studentId: STUDENT_ID }, query: {} },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'Failed to export report' });
    });
  });
});
