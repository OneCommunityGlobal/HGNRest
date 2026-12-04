const mockHasPermission = jest.fn();
const mockWeeklySummaries = jest.fn();
const mockCache = {
  hasCache: jest.fn().mockReturnValue(false),
  getCache: jest.fn(),
  setCache: jest.fn(),
  setKeyTimeToLive: jest.fn(),
  removeCache: jest.fn(),
};

jest.mock('../utilities/permissions', () => ({
  hasPermission: (...args) => mockHasPermission(...args),
}));
jest.mock('../helpers/reporthelper', () => () => ({
  weeklySummaries: (...args) => mockWeeklySummaries(...args),
  formatSummaries: (rows) => rows,
}));
jest.mock('../utilities/nodeCache', () => () => mockCache);

const reportsController = require('./reportsController');

const requestor = { requestorId: 'requestor1', role: 'Volunteer' };

const callHandler = async (handlerName, query, granted) => {
  mockHasPermission.mockImplementation(async (_requestor, action) => granted.includes(action));
  const req = { body: { requestor }, query, headers: {} };
  const res = { status: jest.fn().mockReturnThis(), send: jest.fn(), set: jest.fn() };

  await reportsController()[handlerName](req, res);
  return res;
};

const getBioList = (query, granted = ['requestBio']) =>
  callHandler('getWeeklySummariesBio', query, granted);

// A bio-eligible report row, with fields the bio list must not send
const reportRow = (changes) => ({
  _id: 'user1',
  firstName: 'Ana',
  lastName: 'Lee',
  email: 'ana@example.com',
  teamCode: 'A1',
  totalTangibleHrs: 120,
  weeklySummariesCount: 12,
  weeklySummaries: [{ summary: 'Summary text' }],
  totalSeconds: [36000],
  bioPosted: 'default',
  ...changes,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockWeeklySummaries.mockResolvedValue([]);
});

describe('getWeeklySummariesBio', () => {
  it.each([
    { granted: [], status: 403 },
    { granted: ['getWeeklySummaries'], status: 403 },
    { granted: ['requestBio'], status: 200 },
    { granted: ['requestBio', 'getWeeklySummaries'], status: 200 },
  ])('responds $status when the user has $granted', async ({ granted, status }) => {
    const res = await getBioList({ week: '1' }, granted);

    expect(mockHasPermission).toHaveBeenCalledWith(requestor, 'requestBio');
    expect(res.status).toHaveBeenCalledWith(status);
  });

  it('answers 403 before checking the week, and reads no report data', async () => {
    const res = await getBioList({ week: '9' }, ['getWeeklySummaries']);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.send).toHaveBeenCalledWith({ error: 'You are not authorized to view the bio list' });
    expect(mockWeeklySummaries).not.toHaveBeenCalled();
  });

  it.each(['0', '1', '2', '3'])('reads only week %s of the report', async (week) => {
    await getBioList({ week });

    expect(mockWeeklySummaries).toHaveBeenCalledWith(Number(week), Number(week));
  });

  it.each([undefined, '', '-1', '4', '1.5', '01', 'abc', ['1', '2']])(
    'responds 400 for week %p',
    async (week) => {
      const res = await getBioList({ week });

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith({ error: 'week must be 0, 1, 2 or 3' });
      expect(mockWeeklySummaries).not.toHaveBeenCalled();
    },
  );

  it('sends only bio-eligible people, sorted by name, with four fields each', async () => {
    mockWeeklySummaries.mockResolvedValue([
      reportRow({ _id: 'zoe', firstName: 'Zoe', lastName: 'Adams' }),
      reportRow({ _id: 'posted', bioPosted: 'posted' }),
      reportRow({ _id: 'low-hours', totalTangibleHrs: 79.99 }),
      reportRow({ _id: 'few-summaries', weeklySummariesCount: 7 }),
      reportRow({ _id: 'ana', bioPosted: 'requested' }),
      reportRow({ _id: 'cy', firstName: 'Cy', lastName: 'Ng', weeklySummariesCount: '8' }),
    ]);

    const res = await getBioList({ week: '2' });

    expect(res.status).toHaveBeenCalledWith(200);
    const [bioList] = res.send.mock.calls[0];
    expect(bioList).toEqual([
      { _id: 'ana', firstName: 'Ana', lastName: 'Lee', bioPosted: 'requested' },
      { _id: 'cy', firstName: 'Cy', lastName: 'Ng', bioPosted: 'default' },
      { _id: 'zoe', firstName: 'Zoe', lastName: 'Adams', bioPosted: 'default' },
    ]);
    bioList.forEach((person) => {
      expect(Object.keys(person)).toEqual(['_id', 'firstName', 'lastName', 'bioPosted']);
    });
  });

  it.each([undefined, null, ''])('sends "default" for a bio status of %p', async (bioPosted) => {
    mockWeeklySummaries.mockResolvedValue([reportRow({ bioPosted })]);

    const res = await getBioList({ week: '0' });

    expect(res.send).toHaveBeenCalledWith([expect.objectContaining({ bioPosted: 'default' })]);
  });

  it('sends an empty list when nobody is eligible', async () => {
    mockWeeklySummaries.mockResolvedValue([reportRow({ totalTangibleHrs: 10 })]);

    const res = await getBioList({ week: '3' });

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith([]);
  });

  it('does not use the shared report cache or cache headers', async () => {
    mockWeeklySummaries.mockResolvedValue([reportRow()]);

    const res = await getBioList({ week: '1' });

    expect(mockCache.hasCache).not.toHaveBeenCalled();
    expect(mockCache.getCache).not.toHaveBeenCalled();
    expect(mockCache.setCache).not.toHaveBeenCalled();
    expect(res.set).not.toHaveBeenCalled();
  });

  it('responds 500 when the report query fails', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockWeeklySummaries.mockRejectedValue(new Error('query failed'));

    const res = await getBioList({ week: '1' });

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.send).toHaveBeenCalledWith({
      error: 'An error occurred while fetching the bio list.',
    });
    consoleError.mockRestore();
  });
});

describe('getWeeklySummaries access', () => {
  it.each([
    { granted: ['requestBio'], status: 403 },
    { granted: ['getWeeklySummaries'], status: 200 },
    { granted: ['requestBio', 'getWeeklySummaries'], status: 200 },
  ])('responds $status when the user has $granted', async ({ granted, status }) => {
    const res = await callHandler(
      'getWeeklySummaries',
      { week: '1', forceRefresh: 'true' },
      granted,
    );

    expect(res.status).toHaveBeenCalledWith(status);
  });
});
