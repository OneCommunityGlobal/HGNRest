jest.mock('../../../models/bmdashboard/buildingInjuryOverTime', () => ({
  aggregate: jest.fn(),
}));

const mongoose = require('mongoose');
const InjuryOverTime = require('../../../models/bmdashboard/buildingInjuryOverTime');
const { getInjuryOverTime } = require('../injuryOverTimeController');

const createRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

const getMatch = () => InjuryOverTime.aggregate.mock.calls[0][0][0].$match;

describe('injuryOverTimeController - getInjuryOverTime', () => {
  let consoleErrorSpy;

  beforeEach(() => {
    jest.clearAllMocks();
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it('returns 200 with aggregated results and an empty match when no filters are given', async () => {
    const data = [{ projectId: 'p1', severity: 'Minor', count: 2 }];
    InjuryOverTime.aggregate.mockResolvedValue(data);
    const res = createRes();

    await getInjuryOverTime({ query: {} }, res);

    expect(getMatch()).toEqual({});
    const pipeline = InjuryOverTime.aggregate.mock.calls[0][0];
    expect(pipeline).toHaveLength(4);
    expect(pipeline[1].$group.count).toEqual({ $sum: '$count' });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(data);
  });

  it('filters by valid projectIds, trimming spaces and ignoring empty values', async () => {
    const id1 = new mongoose.Types.ObjectId().toString();
    const id2 = new mongoose.Types.ObjectId().toString();
    InjuryOverTime.aggregate.mockResolvedValue([]);
    const res = createRes();

    await getInjuryOverTime({ query: { projectIds: ` ${id1} , ${id2},` } }, res);

    const ids = getMatch().projectId.$in.map((id) => id.toString());
    expect(ids).toEqual([id1, id2]);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('returns 400 when any projectId is invalid', async () => {
    const validId = new mongoose.Types.ObjectId().toString();
    const res = createRes();

    await getInjuryOverTime({ query: { projectIds: `${validId},not-an-id` } }, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'One or more projectIds are invalid' });
    expect(InjuryOverTime.aggregate).not.toHaveBeenCalled();
  });

  it('adds a date range when both startDate and endDate are given', async () => {
    InjuryOverTime.aggregate.mockResolvedValue([]);
    const res = createRes();

    await getInjuryOverTime({ query: { startDate: '2025-01-01', endDate: '2025-06-30' } }, res);

    expect(getMatch().date).toEqual({
      $gte: new Date('2025-01-01'),
      $lte: new Date('2025-06-30'),
    });
  });

  it('does not add a date range when only startDate is given', async () => {
    InjuryOverTime.aggregate.mockResolvedValue([]);
    const res = createRes();

    await getInjuryOverTime({ query: { startDate: '2025-01-01' } }, res);

    expect(getMatch().date).toBeUndefined();
  });

  it('filters by types, departments and severities', async () => {
    InjuryOverTime.aggregate.mockResolvedValue([]);
    const res = createRes();

    await getInjuryOverTime(
      {
        query: {
          types: 'Cut, Burn',
          departments: 'Carpentry,Plumbing',
          severities: 'Minor, Major,',
        },
      },
      res,
    );

    expect(getMatch()).toEqual({
      injuryType: { $in: ['Cut', 'Burn'] },
      department: { $in: ['Carpentry', 'Plumbing'] },
      severity: { $in: ['Minor', 'Major'] },
    });
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('returns 500 when the aggregation fails', async () => {
    const error = new Error('Database down');
    InjuryOverTime.aggregate.mockRejectedValue(error);
    const res = createRes();

    await getInjuryOverTime({ query: {} }, res);

    expect(consoleErrorSpy).toHaveBeenCalledWith(error);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'Internal server error' });
  });
});
