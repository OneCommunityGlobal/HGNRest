const mongoose = require('mongoose');
const EducationTask = require('../../models/educationTask');
const UserProfile = require('../../models/userProfile');
const StudentGroup = require('../../models/studentGroup');
const StudentGroupMember = require('../../models/studentGroupMember');
const { exportReport } = require('./downloadReportController');

const GROUP_ID = '6b21725d70fdcbfb8854361e';
const STUDENT_A = new mongoose.Types.ObjectId();
const STUDENT_B = new mongoose.Types.ObjectId();

const makeRes = () => {
  const res = {
    headersSent: false,
    status: jest.fn(),
    json: jest.fn(),
    send: jest.fn(),
    setHeader: jest.fn(),
  };
  res.status.mockReturnValue(res);
  return res;
};

// Mocks a mongoose query chain (populate/select/sort/limit) that resolves on lean().
const queryChain = (result) => {
  const chain = {};
  ['populate', 'select', 'sort', 'limit'].forEach((method) => {
    chain[method] = jest.fn().mockReturnValue(chain);
  });
  chain.lean = jest.fn().mockResolvedValue(result);
  return chain;
};

const mockGroup = (group) =>
  jest.spyOn(StudentGroup, 'findById').mockReturnValue(queryChain(group));
const mockMembers = (members) =>
  jest.spyOn(StudentGroupMember, 'find').mockReturnValue(queryChain(members));
const mockTasks = (tasks) => jest.spyOn(EducationTask, 'find').mockReturnValue(queryChain(tasks));

const student = (id, firstName) => ({
  _id: id,
  firstName,
  lastName: 'Test',
  email: `${firstName.toLowerCase()}@example.com`,
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('downloadReportController.exportReport - class export', () => {
  const classReq = { query: { type: 'class', format: 'csv', classId: GROUP_ID } };

  test('exports the tasks of the student group members when classId is a group', async () => {
    mockGroup({ _id: GROUP_ID });
    mockMembers([{ student_id: STUDENT_A }, { student_id: STUDENT_B }]);
    const findSpy = mockTasks([
      { studentId: student(STUDENT_A, 'Alice'), status: 'Assigned', grade: 'pending' },
      { studentId: student(STUDENT_B, 'Bob'), status: 'completed', grade: 'A' },
    ]);
    const res = makeRes();

    await exportReport(classReq, res);

    expect(findSpy).toHaveBeenCalledWith({ studentId: { $in: [STUDENT_A, STUDENT_B] } });
    expect(res.status).not.toHaveBeenCalled();
    const csv = res.send.mock.calls[0][0];
    expect(csv).toContain('Alice Test');
    expect(csv).toContain('Bob Test');
  });

  test('falls back to the lesson plan id when classId is not a student group', async () => {
    mockGroup(null);
    const memberSpy = mockMembers([]);
    const findSpy = mockTasks([]);
    const res = makeRes();

    await exportReport(classReq, res);

    expect(memberSpy).not.toHaveBeenCalled();
    expect(findSpy).toHaveBeenCalledWith({
      lessonPlanId: new mongoose.Types.ObjectId(GROUP_ID),
    });
    expect(res.status).toHaveBeenCalledWith(404);
  });

  test('returns 404 for a student group with no members', async () => {
    mockGroup({ _id: GROUP_ID });
    mockMembers([]);
    const findSpy = mockTasks([]);
    const res = makeRes();

    await exportReport(classReq, res);

    expect(findSpy).toHaveBeenCalledWith({ studentId: { $in: [] } });
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ error: 'No data found for the specified criteria' });
  });

  test('counts statuses regardless of case', async () => {
    mockGroup({ _id: GROUP_ID });
    mockMembers([{ student_id: STUDENT_A }]);
    const alice = student(STUDENT_A, 'Alice');
    mockTasks([
      { studentId: alice, status: 'Assigned' },
      { studentId: alice, status: 'assigned' },
      { studentId: alice, status: 'Completed' },
    ]);
    const res = makeRes();

    await exportReport(classReq, res);

    const [, row] = res.send.mock.calls[0][0].trim().split('\n');
    // Name, Email, Total, Completed, In Progress, Graded, Assigned, Average Grade
    expect(row).toBe('"Alice Test","alice@example.com",3,1,0,0,2,"N/A"');
  });
});

describe('downloadReportController.exportReport - student export', () => {
  test('labels tasks by name, then lesson plan title, and never prints "undefined"', async () => {
    const studentId = STUDENT_A.toString();
    jest.spyOn(UserProfile, 'findById').mockReturnValue(queryChain(student(STUDENT_A, 'John')));
    mockTasks([
      { name: 'Essay 1', type: 'write', status: 'assigned', lessonPlanId: { title: 'React' } },
      { status: 'Assigned', lessonPlanId: { title: 'React' } },
      { status: 'Assigned' },
    ]);
    const res = makeRes();

    await exportReport({ query: { type: 'student', format: 'csv', studentId } }, res);

    const csv = res.send.mock.calls[0][0];
    expect(csv).toContain('"Essay 1","write","React","assigned"');
    expect(csv).toContain('"React","","React","assigned"');
    expect(csv).toContain('"Untitled task","","No lesson plan","assigned"');
    expect(csv).not.toContain('undefined');
  });
});
