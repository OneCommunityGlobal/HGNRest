jest.mock('../../../models/bmdashboard/buildingProject', () => ({ findById: jest.fn() }));

const injuryController = require('../bmInjuryController');

const PROJECT_A = '507f1f77bcf86cd799439011';
const PROJECT_B = '507f1f77bcf86cd799439012';

describe('bmInjuryController - getInjuries', () => {
  let InjurySeverity;
  let controller;
  let res;

  beforeEach(() => {
    jest.clearAllMocks();
    InjurySeverity = { aggregate: jest.fn().mockResolvedValue([]) };
    controller = injuryController(InjurySeverity);
    res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
  });

  const callWith = (query) => controller.getInjuries({ query }, res);
  const getPipeline = () => InjurySeverity.aggregate.mock.calls[0][0];
  const getMatch = () => getPipeline()[0].$match;

  it('matches everything when no filters are given', async () => {
    await callWith({});

    expect(getMatch()).toEqual({});
  });

  it('groups by project, severity and department and sums the counts', async () => {
    await callWith({});

    const [, groupStage, projectStage] = getPipeline();
    expect(groupStage.$group).toEqual({
      _id: {
        projectId: '$projectId',
        projectName: '$projectName',
        severity: '$severity',
        department: '$department',
      },
      totalInjuries: { $sum: '$count' },
    });
    expect(projectStage.$project).toEqual({
      _id: 0,
      projectId: '$_id.projectId',
      projectName: '$_id.projectName',
      severity: '$_id.severity',
      department: '$_id.department',
      totalInjuries: 1,
    });
  });

  it('filters by a comma-separated list of project ids', async () => {
    await callWith({ projectIds: `${PROJECT_A},${PROJECT_B}` });

    const ids = getMatch().projectId.$in.map((id) => id.toString());
    expect(ids).toEqual([PROJECT_A, PROJECT_B]);
  });

  it('filters by date range when both startDate and endDate are given', async () => {
    await callWith({ startDate: '2026-01-01', endDate: '2026-06-30' });

    expect(getMatch().date).toEqual({
      $gte: new Date('2026-01-01'),
      $lte: new Date('2026-06-30'),
    });
  });

  it.each([[{ startDate: '2026-01-01' }], [{ endDate: '2026-06-30' }]])(
    'ignores the date filter when only one date is given (%o)',
    async (dates) => {
      await callWith(dates);

      expect(getMatch().date).toBeUndefined();
    },
  );

  it('filters by comma-separated injury types and departments', async () => {
    await callWith({ types: 'Burn,Fracture', departments: 'Electrical,Plumbing' });

    expect(getMatch().injuryType).toEqual({ $in: ['Burn', 'Fracture'] });
    expect(getMatch().department).toEqual({ $in: ['Electrical', 'Plumbing'] });
  });

  it('combines all filters in one match stage', async () => {
    await callWith({
      projectIds: PROJECT_A,
      startDate: '2026-01-01',
      endDate: '2026-06-30',
      types: 'Burn',
      departments: 'Electrical',
    });

    const match = getMatch();
    expect(Object.keys(match).sort()).toEqual(['date', 'department', 'injuryType', 'projectId']);
  });

  it('returns 200 with the aggregated results', async () => {
    const result = [
      {
        projectId: PROJECT_A,
        projectName: 'Building 1',
        severity: 'Major',
        department: 'Electrical',
        totalInjuries: 40,
      },
    ];
    InjurySeverity.aggregate.mockResolvedValue(result);

    await callWith({});

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith(result);
  });

  it('returns 500 when the aggregation fails', async () => {
    const error = new Error('Aggregation failed');
    InjurySeverity.aggregate.mockRejectedValue(error);

    await callWith({});

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.send).toHaveBeenCalledWith(error);
  });

  it('returns 500 when a project id is not a valid ObjectId', async () => {
    await callWith({ projectIds: 'not-an-id' });

    expect(InjurySeverity.aggregate).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(500);
  });
});
