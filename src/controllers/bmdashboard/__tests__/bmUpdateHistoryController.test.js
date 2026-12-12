jest.mock('../../../models/bmdashboard/updateHistory', () => ({ find: jest.fn() }));

const UpdateHistory = require('../../../models/bmdashboard/updateHistory');
const bmUpdateHistoryController = require('../bmUpdateHistoryController');

// Builds the find().populate().sort().limit() chain used by the controller
const mockFindChain = (result) => {
  const chain = {
    populate: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockResolvedValue(result),
  };
  UpdateHistory.find.mockReturnValue(chain);
  return chain;
};

describe('bmUpdateHistoryController - getConsumablesUpdateHistory', () => {
  let controller;
  let res;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = bmUpdateHistoryController();
    res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  });

  it('queries consumable history, newest first, limited to 500 records', async () => {
    const chain = mockFindChain([]);

    await controller.getConsumablesUpdateHistory({}, res);

    expect(UpdateHistory.find).toHaveBeenCalledWith({ itemType: 'consumable' });
    expect(chain.populate).toHaveBeenCalledWith('modifiedBy', 'firstName lastName _id');
    expect(chain.sort).toHaveBeenCalledWith({ date: -1 });
    expect(chain.limit).toHaveBeenCalledWith(500);
  });

  it('returns 200 with only the fields the frontend needs', async () => {
    const modifiedBy = { _id: 'user1', firstName: 'Ada', lastName: 'Lovelace' };
    const date = new Date('2026-12-01T10:00:00Z');
    mockFindChain([
      {
        _id: 'history1',
        date,
        itemName: 'Cement',
        projectName: 'Building 1',
        changes: { stockUsed: { old: 5, new: 8 } },
        modifiedBy,
        itemType: 'consumable',
        itemId: 'item1',
        __v: 0,
      },
    ]);

    await controller.getConsumablesUpdateHistory({}, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith([
      {
        _id: 'history1',
        date,
        itemName: 'Cement',
        projectName: 'Building 1',
        changes: { stockUsed: { old: 5, new: 8 } },
        modifiedBy,
      },
    ]);
  });

  it('returns an empty list when there is no history', async () => {
    mockFindChain([]);

    await controller.getConsumablesUpdateHistory({}, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith([]);
  });

  it('returns 500 with the error message when the query fails', async () => {
    const chain = mockFindChain([]);
    chain.limit.mockRejectedValue(new Error('Database down'));

    await controller.getConsumablesUpdateHistory({}, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      message: 'Error fetching update history',
      error: 'Database down',
    });
  });
});
