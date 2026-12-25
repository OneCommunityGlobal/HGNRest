jest.mock('../../../startup/logger', () => ({ logException: jest.fn() }));
jest.mock('../../../models/bmdashboard/buildingProject', () => ({}));
jest.mock('../../../models/bmdashboard/buldingLessonLike', () => ({}));

const logger = require('../../../startup/logger');
const bmNewLessonController = require('../bmNewLessonController');

const PROJECT_ID = '507f1f77bcf86cd799439011';

describe('bmNewLessonController - getFrequentLessonTags', () => {
  let BuildingNewLesson;
  let controller;
  let res;

  beforeEach(() => {
    jest.clearAllMocks();
    BuildingNewLesson = { aggregate: jest.fn().mockResolvedValue([]) };
    controller = bmNewLessonController(BuildingNewLesson);
    res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  });

  const callWith = (query) => controller.getFrequentLessonTags({ query }, res);
  const getStage = (name) =>
    BuildingNewLesson.aggregate.mock.calls[0][0].find((s) => s[name])[name];

  it.each([[undefined], ['not-an-id']])('returns 400 when projectId is %s', async (projectId) => {
    await callWith({ projectId });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'A valid projectId is required' });
    expect(BuildingNewLesson.aggregate).not.toHaveBeenCalled();
  });

  it.each([
    [{ startDate: 'abc' }, 'Invalid startDate'],
    [{ endDate: 'abc' }, 'Invalid endDate'],
  ])('returns 400 for an invalid date (%o)', async (dates, message) => {
    await callWith({ projectId: PROJECT_ID, ...dates });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: message });
    expect(BuildingNewLesson.aggregate).not.toHaveBeenCalled();
  });

  it.each([
    ['0', 1],
    ['-5', 1],
    ['999', 50],
    ['5', 5],
    [undefined, 8],
    ['abc', 8],
  ])('clamps limit %s to %i', async (limit, expected) => {
    await callWith({ projectId: PROJECT_ID, limit });

    expect(getStage('$limit')).toBe(expected);
  });

  it('matches only the project when no dates are given', async () => {
    await callWith({ projectId: PROJECT_ID });

    const match = getStage('$match');
    expect(match.relatedProject.toString()).toBe(PROJECT_ID);
    expect(match.date).toBeUndefined();
  });

  it('adds the date range to the match when both dates are given', async () => {
    await callWith({ projectId: PROJECT_ID, startDate: '2026-01-01', endDate: '2026-03-31' });

    expect(getStage('$match').date).toEqual({
      $gte: new Date('2026-01-01'),
      $lte: new Date('2026-03-31'),
    });
  });

  it('adds only the start of the range when only startDate is given', async () => {
    await callWith({ projectId: PROJECT_ID, startDate: '2026-01-01' });

    expect(getStage('$match').date).toEqual({ $gte: new Date('2026-01-01') });
  });

  it('returns 200 with the most frequent tags', async () => {
    const tags = [
      { tag: 'safety', count: 5, date: new Date('2026-02-01') },
      { tag: 'concrete', count: 3, date: new Date('2026-01-15') },
    ];
    BuildingNewLesson.aggregate.mockResolvedValue(tags);

    await callWith({ projectId: PROJECT_ID });

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ data: tags });
  });

  it('returns 500 and logs the error when the aggregation fails', async () => {
    const error = new Error('Aggregation failed');
    BuildingNewLesson.aggregate.mockRejectedValue(error);

    await callWith({ projectId: PROJECT_ID });

    expect(logger.logException).toHaveBeenCalledWith(error);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'Error fetching frequent lesson tags' });
  });
});
