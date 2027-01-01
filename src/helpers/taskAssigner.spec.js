const { applyAssigner } = require('./taskAssigner');

const now = new Date('2027-01-01T00:00:00Z');
const earlier = new Date('2026-12-01T00:00:00Z');

describe('applyAssigner', () => {
  it('records the requestor for newly assigned people', () => {
    expect(applyAssigner([], [{ userID: 'u1', name: 'A' }], 'lead', now)).toEqual([
      { userID: 'u1', name: 'A', assignedBy: 'lead', assignedDatetime: now },
    ]);
  });

  it('keeps the assigner of people already on the task and records the new one', () => {
    const old = [{ userID: 'u1', assignedBy: 'leadA', assignedDatetime: earlier }];

    const result = applyAssigner(old, [{ userID: 'u1' }, { userID: 'u2' }], 'leadB', now);

    expect(result).toEqual([
      { userID: 'u1', assignedBy: 'leadA', assignedDatetime: earlier },
      { userID: 'u2', assignedBy: 'leadB', assignedDatetime: now },
    ]);
  });

  it('records the new assigner when a task is reassigned', () => {
    const old = [{ userID: 'u1', assignedBy: 'leadA', assignedDatetime: earlier }];

    expect(applyAssigner(old, [{ userID: 'u2' }], 'leadB', now)).toEqual([
      { userID: 'u2', assignedBy: 'leadB', assignedDatetime: now },
    ]);
  });

  it('ignores assigner values sent by the client', () => {
    const sent = { userID: 'u1', assignedBy: 'someoneElse', assignedDatetime: earlier };

    expect(applyAssigner([], [sent], 'lead', now)[0].assignedBy).toBe('lead');
    expect(applyAssigner([{ userID: 'u1' }], [sent], 'lead', now)).toEqual([{ userID: 'u1' }]);
  });

  it('reads plain values from mongoose documents', () => {
    const doc = { toObject: () => ({ userID: 'u1', assignedBy: 'leadA' }) };

    expect(applyAssigner([doc], [{ userID: 'u1' }], 'leadB', now)).toEqual([
      { userID: 'u1', assignedBy: 'leadA' },
    ]);
  });

  it('handles missing resources', () => {
    expect(applyAssigner(undefined, undefined, 'lead')).toEqual([]);
  });
});
