const { listClassesForRequestor } = require('../classAggregationController');

const GROUP_A = { _id: '69633b10e0c9a86e145b4ffc', name: 'Math' };
const GROUP_B = { _id: '696343b08a85aa9b576bf87d', name: 'Science' };
const EDUCATOR_ID = '688530bf2ce9cd0065ed008d';

const fakeDb = (groups, counts) => {
  const calls = { filter: null, pipeline: null };
  return {
    calls,
    collection: (name) =>
      name === 'studentgroups'
        ? {
            find: (filter) => {
              calls.filter = filter;
              return { sort: () => ({ toArray: async () => groups }) };
            },
          }
        : {
            aggregate: (pipeline) => {
              calls.pipeline = pipeline;
              return { toArray: async () => counts };
            },
          },
  };
};

describe('listClassesForRequestor', () => {
  it('shows every class to administrators, with student counts', async () => {
    const db = fakeDb([GROUP_A, GROUP_B], [{ _id: GROUP_A._id, n: 2 }]);
    const result = await listClassesForRequestor(
      { requestorId: EDUCATOR_ID, role: 'Administrator' },
      db,
    );
    expect(db.calls.filter).toEqual({});
    expect(result).toEqual([
      { classId: GROUP_A._id, className: 'Math', totalStudents: 2 },
      { classId: GROUP_B._id, className: 'Science', totalStudents: 0 },
    ]);
  });

  it('shows educators only the classes they created', async () => {
    const db = fakeDb([GROUP_A], []);
    await listClassesForRequestor({ requestorId: EDUCATOR_ID, role: 'Educator' }, db);
    expect(String(db.calls.filter.educator_id)).toBe(EDUCATOR_ID);
  });

  it('counts members saved by the Groups page (group_id) and older ones (groupId)', async () => {
    const db = fakeDb([GROUP_A], [{ _id: GROUP_A._id, n: 3 }]);
    const result = await listClassesForRequestor({ requestorId: EDUCATOR_ID, role: 'Owner' }, db);
    const [match, group] = db.calls.pipeline;
    expect(match.$match.$or).toEqual([
      { group_id: { $in: [GROUP_A._id] } },
      { groupId: { $in: [GROUP_A._id] } },
    ]);
    expect(group.$group._id).toEqual({ $ifNull: ['$group_id', '$groupId'] });
    expect(result[0].totalStudents).toBe(3);
  });
});
