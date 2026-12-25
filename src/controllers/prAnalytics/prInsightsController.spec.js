const createController = require('./prInsightsController');

const validInput = (overrides = {}) => ({
  teamCode: 'TestTeam',
  reviewDate: '2026-12-02T10:30:00.000Z',
  actionTaken: 'Approved',
  qualityLevel: 'Exceptional',
  ...overrides,
});

let Insight;
let userProfile;
let save;
let controller;
let req;
let res;

beforeEach(() => {
  save = jest.fn().mockResolvedValue(undefined);
  Insight = jest.fn().mockImplementation(function (data) {
    Object.assign(this, data);
    this.save = save;
  });
  Insight.aggregate = jest.fn().mockResolvedValue([]);
  userProfile = { countDocuments: jest.fn().mockResolvedValue(0) };
  controller = createController(Insight, userProfile);
  req = { query: {}, body: validInput() };
  res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());
const response = () => res.json.mock.calls[0][0];

describe('postPRReviewInsights — required input and persistence contracts', () => {
  test.each(['teamCode', 'reviewDate', 'actionTaken', 'qualityLevel'])(
    'rejects missing %s before constructing or saving a record',
    async (field) => {
      delete req.body[field];
      await controller.postPRReviewInsights(req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(response()).toEqual({ error: 'Missing required fields' });
      expect(Insight).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
    },
  );

  test.each(['teamCode', 'reviewDate', 'actionTaken', 'qualityLevel'])(
    'rejects empty %s without a write',
    async (field) => {
      req.body[field] = '';
      await controller.postPRReviewInsights(req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(response()).toEqual({ error: 'Missing required fields' });
      expect(save).not.toHaveBeenCalled();
    },
  );

  test('saves the submitted fields with a parsed date and returns the created document', async () => {
    req.body.extra = 'not a model field';
    await controller.postPRReviewInsights(req, res);
    expect(Insight).toHaveBeenCalledTimes(1);
    expect(Insight).toHaveBeenCalledWith({
      teamCode: 'TestTeam',
      reviewDate: new Date('2026-12-02T10:30:00.000Z'),
      actionTaken: 'Approved',
      qualityLevel: 'Exceptional',
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(response()).toEqual({
      message: 'PR review insight saved successfully',
      data: Insight.mock.instances[0],
    });
  });

  test('does not report success until the save completes', async () => {
    let finishSave;
    save.mockReturnValue(
      new Promise((resolve) => {
        finishSave = resolve;
      }),
    );
    const pending = controller.postPRReviewInsights(req, res);
    expect(save).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
    finishSave();
    await pending;
    expect(res.status).toHaveBeenCalledWith(201);
  });

  test.each(['Approved', 'Changes Requested', 'Commented'])(
    'accepts the supported action %s',
    async (actionTaken) => {
      req.body.actionTaken = actionTaken;
      await controller.postPRReviewInsights(req, res);
      expect(res.status).toHaveBeenCalledWith(201);
      expect(response().data.actionTaken).toBe(actionTaken);
    },
  );

  test.each(['Not approved', 'Low Quality', 'Sufficient', 'Exceptional'])(
    'accepts the supported quality level %s',
    async (qualityLevel) => {
      req.body.qualityLevel = qualityLevel;
      await controller.postPRReviewInsights(req, res);
      expect(res.status).toHaveBeenCalledWith(201);
      expect(response().data.qualityLevel).toBe(qualityLevel);
    },
  );

  test.each(['approved', 'Merged', ' Approved '])(
    'rejects unsupported action %s before saving',
    async (actionTaken) => {
      req.body.actionTaken = actionTaken;
      await controller.postPRReviewInsights(req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(response()).toEqual({ error: 'Invalid actionTaken value' });
      expect(Insight).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
    },
  );

  test.each(['exceptional', 'Excellent', 'Sufficient '])(
    'rejects unsupported quality level %s before saving',
    async (qualityLevel) => {
      req.body.qualityLevel = qualityLevel;
      await controller.postPRReviewInsights(req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(response()).toEqual({ error: 'Invalid qualityLevel value' });
      expect(Insight).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
    },
  );

  test('returns a generic 500 response when saving fails', async () => {
    save.mockRejectedValue(new Error('database credentials must not be exposed'));
    await controller.postPRReviewInsights(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(response()).toEqual({ error: 'Internal server error' });
    expect(res.json).toHaveBeenCalledTimes(1);
  });

  test('returns a generic 500 response if model construction throws', async () => {
    Insight.mockImplementation(() => {
      throw new Error('model error');
    });
    await controller.postPRReviewInsights(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(response()).toEqual({ error: 'Internal server error' });
    expect(save).not.toHaveBeenCalled();
  });
});

describe('getPRReviewInsights — baseline analytics responses', () => {
  test('returns an empty team list without membership lookups when no insights exist', async () => {
    await controller.getPRReviewInsights(req, res);
    expect(Insight.aggregate).toHaveBeenCalledTimes(1);
    expect(Insight.aggregate.mock.calls[0][0][0]).toEqual({ $match: {} });
    expect(userProfile.countDocuments).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(response()).toEqual({ teams: [] });
  });

  test('accepts allTime without adding a review-date restriction', async () => {
    req.query.duration = 'allTime';
    await controller.getPRReviewInsights(req, res);
    expect(Insight.aggregate.mock.calls[0][0][0]).toEqual({ $match: {} });
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test('adds active member counts to every team and preserves their action and quality summaries', async () => {
    const teams = [
      {
        _id: 'TeamA',
        actionSummary: [{ actionTaken: 'Approved', count: 2 }],
        qualityDistribution: [{ qualityLevel: 'Exceptional', count: 2 }],
      },
      {
        _id: 'TeamB',
        actionSummary: [{ actionTaken: 'Changes Requested', count: 1 }],
        qualityDistribution: [{ qualityLevel: 'Sufficient', count: 1 }],
      },
    ];
    Insight.aggregate.mockResolvedValue(teams);
    userProfile.countDocuments.mockImplementation(({ teamCode }) =>
      Promise.resolve(teamCode === 'TeamA' ? 3 : 0),
    );
    await controller.getPRReviewInsights(req, res);
    expect(userProfile.countDocuments).toHaveBeenCalledTimes(2);
    expect(userProfile.countDocuments).toHaveBeenCalledWith({ teamCode: 'TeamA', isActive: true });
    expect(userProfile.countDocuments).toHaveBeenCalledWith({ teamCode: 'TeamB', isActive: true });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(response()).toEqual({
      teams: [
        { ...teams[0], memberCount: 3 },
        { ...teams[1], memberCount: 0 },
      ],
    });
    expect(teams.every((team) => !Object.prototype.hasOwnProperty.call(team, 'memberCount'))).toBe(
      true,
    );
  });
});

describe('getPRReviewInsights — duration filters, teams and failures', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-02-15T12:00:00.000Z'));
  });
  afterEach(() => jest.useRealTimers());

  test.each(['lastYear', 'LASTWEEK', ['allTime'], { value: 'allTime' }])(
    'rejects unsupported duration %j before querying either model',
    async (duration) => {
      req.query.duration = duration;
      await controller.getPRReviewInsights(req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(response()).toEqual({ error: 'Invalid duration parameter' });
      expect(Insight.aggregate).not.toHaveBeenCalled();
      expect(userProfile.countDocuments).not.toHaveBeenCalled();
    },
  );

  test.each([
    ['lastWeek', '2026-02-08T12:00:00.000Z'],
    ['last2weeks', '2026-02-01T12:00:00.000Z'],
    ['lastMonth', '2026-01-15T12:00:00.000Z'],
  ])('applies the %s lower bound at the current time of day', async (duration, expected) => {
    req.query.duration = duration;
    await controller.getPRReviewInsights(req, res);
    expect(Insight.aggregate.mock.calls[0][0][0]).toEqual({
      $match: { reviewDate: { $gte: new Date(expected) } },
    });
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test('treats an empty duration as no date filter', async () => {
    req.query.duration = '';
    await controller.getPRReviewInsights(req, res);
    expect(Insight.aggregate.mock.calls[0][0][0]).toEqual({ $match: {} });
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test.each([
    ['TeamA', ['TeamA']],
    ['TeamA,TeamB', ['TeamA', 'TeamB']],
    ['', undefined],
  ])('constructs the team filter for %j', async (teams, expected) => {
    req.query.teams = teams;
    await controller.getPRReviewInsights(req, res);
    const match = expected ? { teamCode: { $in: expected } } : {};
    expect(Insight.aggregate.mock.calls[0][0][0]).toEqual({ $match: match });
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test('combines duration and team filters in the same match stage', async () => {
    req.query = { duration: 'lastWeek', teams: 'TeamA,TeamB' };
    await controller.getPRReviewInsights(req, res);
    expect(Insight.aggregate.mock.calls[0][0][0]).toEqual({
      $match: {
        reviewDate: { $gte: new Date('2026-02-08T12:00:00.000Z') },
        teamCode: { $in: ['TeamA', 'TeamB'] },
      },
    });
  });

  test('handles aggregation failures without querying memberships or exposing details', async () => {
    Insight.aggregate.mockRejectedValue(new Error('private database details'));
    await controller.getPRReviewInsights(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(response()).toEqual({ error: 'Internal server error' });
    expect(userProfile.countDocuments).not.toHaveBeenCalled();
  });

  test('returns an error rather than partial team data if a membership query fails', async () => {
    Insight.aggregate.mockResolvedValue([{ _id: 'TeamA' }, { _id: 'TeamB' }]);
    userProfile.countDocuments.mockImplementation(({ teamCode }) =>
      teamCode === 'TeamA' ? Promise.resolve(2) : Promise.reject(new Error('membership failed')),
    );
    await controller.getPRReviewInsights(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(response()).toEqual({ error: 'Internal server error' });
    expect(res.json).toHaveBeenCalledTimes(1);
  });
});
