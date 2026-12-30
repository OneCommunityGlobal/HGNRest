const mongoose = require('mongoose');
const { mockReq, mockRes } = require('../test');
const Progress = require('../models/progress');
const UserProfile = require('../models/userProfile');
const Atom = require('../models/atom');
const EducationStudentProfile = require('../models/educationStudentProfile');
const EducationTask = require('../models/educationTask');
const progressController = require('./progressController');

const ctrl = progressController();

const STUDENT_ID = '507f1f77bcf86cd799439012';
const ATOM_ID_1 = new mongoose.Types.ObjectId();
const ATOM_ID_2 = new mongoose.Types.ObjectId();
const ATOM_ID_3 = new mongoose.Types.ObjectId();
const TASK_ID = new mongoose.Types.ObjectId();

const student = {
  _id: STUDENT_ID,
  firstName: 'Alice',
  lastName: 'Smith',
  email: 'alice@example.com',
  location: { city: 'Austin', country: 'USA' },
  educationProfiles: { student: { learningLevel: 'grade_5' } },
  createdDate: new Date('2026-01-15'),
  timeZone: 'America/New_York',
};

const makeAtom = (_id, name) => ({
  _id,
  name,
  description: `${name} desc`,
  difficulty: 'easy',
  moleculeType: 'concept',
  subjectId: { name: 'Math' },
});

// Mongoose query chain helpers
const mockFindByIdLean = (value) =>
  jest.spyOn(EducationStudentProfile, 'findById').mockReturnValue({
    lean: jest.fn().mockResolvedValue(value),
  });

const mockStudentLookup = (value) =>
  jest.spyOn(UserProfile, 'findById').mockReturnValue({
    select: jest.fn().mockResolvedValue(value),
  });

const mockProgressFind = (records) =>
  jest.spyOn(Progress, 'find').mockReturnValue({
    populate: jest.fn().mockReturnValue({
      sort: jest.fn().mockResolvedValue(records),
    }),
  });

const mockTaskFind = (tasks) =>
  jest.spyOn(EducationTask, 'find').mockReturnValue({
    populate: jest.fn().mockReturnValue({
      populate: jest.fn().mockResolvedValue(tasks),
    }),
  });

const mockAtomFind = (atoms) =>
  jest.spyOn(Atom, 'find').mockReturnValue({
    populate: jest.fn().mockReturnValue({
      select: jest.fn().mockResolvedValue(atoms),
    }),
  });

// Mocks UserProfile.findOne for getTeacherAndSupportMember's two sequential lookups: the
// teacher call always happens, the support-member call only happens when a teacher was found.
const mockTeacherAndSupportLookup = (teacherValue, supportValue = null) => {
  const spy = jest.spyOn(UserProfile, 'findOne');
  spy.mockReturnValueOnce({ select: jest.fn().mockResolvedValue(teacherValue) });
  if (teacherValue) {
    spy.mockReturnValueOnce({ select: jest.fn().mockResolvedValue(supportValue) });
  }
  return spy;
};

beforeEach(() => {
  mockReq.params = {};
  mockReq.body = {};
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

describe('getEducatorStudentProgress', () => {
  describe('invalid student IDs', () => {
    test.each(['tasks', 'not-an-id', '123'])(
      'returns 400 (not 500) for non-ObjectId studentId "%s" without querying the DB',
      async (badId) => {
        const profileSpy = jest.spyOn(EducationStudentProfile, 'findById');
        const userSpy = jest.spyOn(UserProfile, 'findById');
        mockReq.params.studentId = badId;

        await ctrl.getEducatorStudentProgress(mockReq, mockRes);

        expect(mockRes.status).toHaveBeenCalledWith(400);
        expect(mockRes.json).toHaveBeenCalledWith({ error: 'Invalid student ID' });
        expect(profileSpy).not.toHaveBeenCalled();
        expect(userSpy).not.toHaveBeenCalled();
      },
    );
  });

  test('returns 404 when the student does not exist', async () => {
    mockFindByIdLean(null);
    mockStudentLookup(null);
    mockReq.params.studentId = STUDENT_ID;

    await ctrl.getEducatorStudentProgress(mockReq, mockRes);

    expect(mockRes.status).toHaveBeenCalledWith(404);
    expect(mockRes.json).toHaveBeenCalledWith({ error: 'Student not found' });
  });

  test('returns 200 with categorized progress and source task info for assigned tasks', async () => {
    const atom1 = makeAtom(ATOM_ID_1, 'Fractions');
    const atom2 = makeAtom(ATOM_ID_2, 'Decimals');
    const atom3 = makeAtom(ATOM_ID_3, 'Geometry');
    const assignedAt = new Date('2026-11-01');

    mockFindByIdLean(null);
    mockStudentLookup(student);
    mockTeacherAndSupportLookup(
      { _id: new mongoose.Types.ObjectId(), firstName: 'Sarah', lastName: 'Wilson' },
      { firstName: 'Michael', lastName: 'Chen' },
    );
    mockProgressFind([
      { atomId: atom1, status: 'completed', grade: 'A', updatedAt: new Date() },
      { atomId: atom2, status: 'in_progress', grade: 'pending', updatedAt: new Date() },
      { atomId: null, status: 'completed' }, // orphaned record is skipped
    ]);
    mockTaskFind([
      {
        _id: TASK_ID,
        type: 'practice',
        lessonPlanId: { title: 'Number Sense' },
        atomIds: [{ _id: ATOM_ID_1, name: 'Fractions' }],
        assignedAt,
        completedAt: null,
      },
    ]);
    mockAtomFind([atom1, atom2, atom3]);
    mockReq.params.studentId = STUDENT_ID;

    await ctrl.getEducatorStudentProgress(mockReq, mockRes);

    expect(mockRes.status).toHaveBeenCalledWith(200);
    const body = mockRes.json.mock.calls[0][0];

    expect(body.student).toMatchObject({
      id: STUDENT_ID,
      firstName: 'Alice',
      location: 'Austin, USA',
      educationProfile: { learningLevel: 'grade_5' },
      teacher: 'Sarah Wilson',
      supportMember: 'Michael Chen',
      joinedDate: student.createdDate,
      timezone: 'America/New_York',
    });
    expect(body.progress.completed).toHaveLength(1);
    expect(body.progress.completed[0]).toMatchObject({
      name: 'Fractions',
      subject: 'Math',
      grade: 'A',
      sourceTask: { taskId: TASK_ID, taskType: 'practice', lessonPlan: 'Number Sense', assignedAt },
    });
    expect(body.progress.inProgress).toHaveLength(1);
    expect(body.progress.inProgress[0]).toMatchObject({ name: 'Decimals', sourceTask: null });
    expect(body.progress.notStarted.map((a) => a.name)).toEqual(['Geometry']);
    expect(body.summary).toEqual({
      totalCompleted: 1,
      totalInProgress: 1,
      totalNotStarted: 1,
      totalAtoms: 3,
    });
  });

  test('leaves teacher and supportMember null when the student has no assigned teacher', async () => {
    mockFindByIdLean(null);
    mockStudentLookup(student);
    const findOneSpy = mockTeacherAndSupportLookup(null);
    mockProgressFind([]);
    mockTaskFind([]);
    mockAtomFind([]);
    mockReq.params.studentId = STUDENT_ID;

    await ctrl.getEducatorStudentProgress(mockReq, mockRes);

    const body = mockRes.json.mock.calls[0][0];
    expect(body.student.teacher).toBeNull();
    expect(body.student.supportMember).toBeNull();
    // No teacher found means the support-member lookup must never run.
    expect(findOneSpy).toHaveBeenCalledTimes(1);
  });

  test('returns 200 with everything not started for a student with no assigned tasks', async () => {
    mockFindByIdLean(null);
    mockStudentLookup(student);
    mockTeacherAndSupportLookup(null);
    mockProgressFind([]);
    mockTaskFind([]);
    mockAtomFind([makeAtom(ATOM_ID_1, 'Fractions'), makeAtom(ATOM_ID_2, 'Decimals')]);
    mockReq.params.studentId = STUDENT_ID;

    await ctrl.getEducatorStudentProgress(mockReq, mockRes);

    expect(mockRes.status).toHaveBeenCalledWith(200);
    const body = mockRes.json.mock.calls[0][0];
    expect(body.progress.completed).toEqual([]);
    expect(body.progress.inProgress).toEqual([]);
    expect(body.progress.notStarted).toHaveLength(2);
    body.progress.notStarted.forEach((atom) => {
      expect(atom).toMatchObject({ status: 'not_started', grade: 'pending', sourceTask: null });
    });
    expect(body.summary).toEqual({
      totalCompleted: 0,
      totalInProgress: 0,
      totalNotStarted: 2,
      totalAtoms: 2,
    });
  });

  test('returns the manual education profile when one exists for the ID', async () => {
    mockFindByIdLean({
      _id: STUDENT_ID,
      subjects: [{ name: 'Science', molecules: [{ label: 'Cells', status: 'completed' }] }],
      createdAt: new Date('2026-02-01'),
    });
    const userSpy = jest.spyOn(UserProfile, 'findById');
    mockReq.params.studentId = STUDENT_ID;

    await ctrl.getEducatorStudentProgress(mockReq, mockRes);

    expect(mockRes.status).toHaveBeenCalledWith(200);
    expect(userSpy).not.toHaveBeenCalled();
    const body = mockRes.json.mock.calls[0][0];
    expect(body.progress.completed[0]).toMatchObject({ name: 'Cells' });
    // Manual/mock profiles have no teacher-assignment relationship to resolve.
    expect(body.student).toMatchObject({
      teacher: null,
      supportMember: null,
      timezone: null,
      joinedDate: new Date('2026-02-01'),
    });
  });

  test('returns 500 when the database throws', async () => {
    mockFindByIdLean(null);
    jest.spyOn(UserProfile, 'findById').mockReturnValue({
      select: jest.fn().mockRejectedValue(new Error('DB down')),
    });
    mockReq.params.studentId = STUDENT_ID;

    await ctrl.getEducatorStudentProgress(mockReq, mockRes);

    expect(mockRes.status).toHaveBeenCalledWith(500);
    expect(mockRes.json).toHaveBeenCalledWith({ error: 'DB down' });
  });
});
