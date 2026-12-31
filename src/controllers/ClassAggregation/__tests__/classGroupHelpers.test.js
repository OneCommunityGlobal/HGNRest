const mongoose = require('mongoose');
const { getStudentsInGroup, computeGroupPerformance } = require('../classAggregationController');

const GROUP_ID = '69633b10e0c9a86e145b4ffc';

const setMembers = (members) => {
  const calls = { filter: null };
  const fakeDb = {
    collection: () => ({
      find: (filter) => {
        calls.filter = filter;
        return { toArray: async () => members };
      },
    }),
  };
  Object.defineProperty(mongoose.connection, 'db', { value: fakeDb, configurable: true });
  return calls;
};

describe('class group helpers', () => {
  it('getStudentsInGroup reads both field styles and skips rows without a student', async () => {
    const calls = setMembers([{ student_id: 's1' }, { studentId: 's2' }, {}]);

    const ids = await getStudentsInGroup(GROUP_ID);

    expect(ids).toEqual(['s1', 's2']);
    expect(calls.filter.$or).toHaveLength(2);
    expect(Object.keys(calls.filter.$or[0])).toEqual(['group_id']);
    expect(Object.keys(calls.filter.$or[1])).toEqual(['groupId']);
  });

  it('computeGroupPerformance returns null instead of 0 for a class without data', async () => {
    setMembers([]);

    await expect(computeGroupPerformance(GROUP_ID)).resolves.toBeNull();
  });
});
