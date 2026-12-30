jest.mock('../../models/lessonPlan', () => ({}));
jest.mock('../../models/activity', () => ({}));
jest.mock('../../models/educationTask', () => ({}));
jest.mock('../../models/progress', () => ({}));
jest.mock('../../models/atom', () => ({ find: jest.fn() }));
jest.mock('../../models/userProfile', () => ({
  find: jest.fn(),
  findById: jest.fn(),
}));
jest.mock('../../models/studentAtom', () => ({}));
jest.mock('../../services/studentEvaluationResultsService', () => ({}));

const UserProfile = require('../../models/userProfile');
const Atom = require('../../models/atom');
const educatorController = require('../educatorController')();

const response = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn(),
});

const enrolledStudent = {
  _id: 'student-1',
  educationProfiles: { student: { cohortId: 'cohort-1' } },
};

afterEach(() => {
  jest.clearAllMocks();
});

describe('getStudents', () => {
  test('returns 401 when there is no requestor', async () => {
    const res = response();

    await educatorController.getStudents({ body: {} }, res);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({ error: 'Authentication required' });
    expect(UserProfile.find).not.toHaveBeenCalled();
  });

  test('returns 403 for a role without educator access', async () => {
    const res = response();

    await educatorController.getStudents(
      { body: { requestor: { requestorId: 'user-1', role: 'Volunteer' } } },
      res,
    );

    expect(res.status).toHaveBeenCalledWith(403);
    expect(UserProfile.find).not.toHaveBeenCalled();
  });

  test('returns only enrolled students for an authorized educator', async () => {
    const select = jest.fn().mockResolvedValue([enrolledStudent]);
    UserProfile.find.mockReturnValue({ select });
    const res = response();

    await educatorController.getStudents(
      { body: { requestor: { requestorId: 'teacher-1', role: 'Educator' } } },
      res,
    );

    expect(UserProfile.find).toHaveBeenCalledWith({
      'educationProfiles.student.cohortId': { $exists: true },
      isActive: true,
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith([enrolledStudent]);
  });

  test('returns 500 when the student lookup fails', async () => {
    const select = jest.fn().mockRejectedValue(new Error('db down'));
    UserProfile.find.mockReturnValue({ select });
    const res = response();

    await educatorController.getStudents(
      { body: { requestor: { requestorId: 'teacher-1', role: 'Educator' } } },
      res,
    );

    expect(res.status).toHaveBeenCalledWith(500);
  });
});

describe('assignAtoms rejects non-students', () => {
  const baseRequest = {
    body: {
      requestor: { requestorId: 'teacher-1', role: 'Educator' },
      studentId: 'target-1',
      atomType: 'atom-1',
    },
  };

  test('rejects assigning atoms to a profile with no student education profile', async () => {
    UserProfile.findById.mockResolvedValue({ _id: 'target-1', educationProfiles: {} });
    const res = response();

    await educatorController.assignAtoms(baseRequest, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      error: 'Atoms can only be assigned to enrolled students',
      studentId: 'target-1',
    });
    expect(Atom.find).not.toHaveBeenCalled();
  });

  test('rejects assigning atoms to a manager/admin/owner profile with no cohort', async () => {
    UserProfile.findById.mockResolvedValue({
      _id: 'target-1',
      role: 'Manager',
      educationProfiles: undefined,
    });
    const res = response();

    await educatorController.assignAtoms(baseRequest, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(Atom.find).not.toHaveBeenCalled();
  });

  test('passes the enrolled-student check and continues to look up the atoms', async () => {
    UserProfile.findById.mockResolvedValue(enrolledStudent);
    Atom.find.mockResolvedValue([]);
    const res = response();

    await educatorController.assignAtoms(baseRequest, res);

    expect(Atom.find).toHaveBeenCalledWith({ _id: { $in: ['atom-1'] } });
    // No atoms found for the requested ID means the next validation layer rejected it,
    // not the enrolled-student check - confirms the guard above let this request through.
    expect(res.status).toHaveBeenCalledWith(404);
  });
});
