jest.mock('../../../models/bmdashboard/buildingExternalTeam', () => jest.fn());

const ExternalTeam = require('../../../models/bmdashboard/buildingExternalTeam');
const { createExternalTeam } = require('../bmExternalTeamController');

describe('bmExternalTeamController - createExternalTeam', () => {
  let res;
  let save;
  let consoleErrorSpy;

  const body = { name: 'Ada Lovelace', role: 'Electrician', team: 'Acme Electric' };

  beforeEach(() => {
    jest.clearAllMocks();
    save = jest.fn();
    ExternalTeam.mockImplementation(() => ({ save }));
    res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it('creates the team member from the request body', async () => {
    save.mockResolvedValue({ _id: 'member1', ...body });

    await createExternalTeam({ body }, res);

    expect(ExternalTeam).toHaveBeenCalledWith(body);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('returns 201 with the saved team member', async () => {
    const saved = { _id: 'member1', ...body };
    save.mockResolvedValue(saved);

    await createExternalTeam({ body }, res);

    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: saved });
  });

  it('returns 500 and logs the error when saving fails', async () => {
    const error = new Error('Validation failed');
    save.mockRejectedValue(error);

    await createExternalTeam({ body }, res);

    expect(consoleErrorSpy).toHaveBeenCalledWith('Error creating team member:', error);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: 'Failed to create external team member',
    });
  });

  it('returns 500 when building the model throws', async () => {
    ExternalTeam.mockImplementation(() => {
      throw new Error('Cast error');
    });

    await createExternalTeam({ body }, res);

    expect(save).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: 'Failed to create external team member',
    });
  });
});
