jest.mock('../../models/promotionDetail', () => ({
  findOne: jest.fn(),
}));

const mongoose = require('mongoose');
const PromotionDetail = require('../../models/promotionDetail');
const { promotionDetails } = require('../promotionDetailsController')();

const createRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

const mockFindOneResult = (value) => {
  const lean = jest.fn().mockResolvedValue(value);
  PromotionDetail.findOne.mockReturnValue({ lean });
  return lean;
};

describe('promotionDetailsController - promotionDetails', () => {
  const reviewerId = new mongoose.Types.ObjectId().toString();
  let consoleErrorSpy;

  beforeEach(() => {
    jest.clearAllMocks();
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it('returns 400 for an invalid reviewer ID without querying the database', async () => {
    const res = createRes();

    await promotionDetails({ params: { reviewerId: 'not-an-id' } }, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Invalid reviewer ID' });
    expect(PromotionDetail.findOne).not.toHaveBeenCalled();
  });

  it('returns 404 when no promotion details are found', async () => {
    const lean = mockFindOneResult(null);
    const res = createRes();

    await promotionDetails({ params: { reviewerId } }, res);

    expect(PromotionDetail.findOne).toHaveBeenCalledWith({ _id: reviewerId });
    expect(lean).toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ error: 'Promotion details not found' });
  });

  it('returns 200 without _id and __v, and removes _id from each weekly PR', async () => {
    mockFindOneResult({
      _id: reviewerId,
      __v: 0,
      reviewerName: 'Alex',
      weeklyPRs: [
        { _id: 'pr1', prNumbers: '101', prCount: 1 },
        { _id: 'pr2', prNumbers: '102, 103', prCount: 2 },
      ],
    });
    const res = createRes();

    await promotionDetails({ params: { reviewerId } }, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      reviewerName: 'Alex',
      weeklyPRs: [
        { prNumbers: '101', prCount: 1 },
        { prNumbers: '102, 103', prCount: 2 },
      ],
    });
  });

  it('returns 200 and leaves the data as is when weeklyPRs is not an array', async () => {
    mockFindOneResult({ _id: reviewerId, __v: 0, reviewerName: 'Alex' });
    const res = createRes();

    await promotionDetails({ params: { reviewerId } }, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ reviewerName: 'Alex' });
  });

  it('returns 500 and logs the error when the query fails', async () => {
    const error = new Error('Database down');
    PromotionDetail.findOne.mockReturnValue({ lean: jest.fn().mockRejectedValue(error) });
    const res = createRes();

    await promotionDetails({ params: { reviewerId } }, res);

    expect(consoleErrorSpy).toHaveBeenCalledWith('Error fetching promotion details:', error);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'Internal server error' });
  });
});
