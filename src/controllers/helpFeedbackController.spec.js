jest.mock('../models/helpFeedback');
jest.mock('../models/helpRequest');

const HelpFeedback = require('../models/helpFeedback');
const HelpRequest = require('../models/helpRequest');
const {
  submitFeedback,
  closePermanently,
  deleteClosePermanently,
} = require('./helpFeedbackController');

const ownId = '64a000000000000000000001';
const otherId = '64a000000000000000000002';

const makeRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};
// A request as the login check leaves it: req.user is the signed-in user
const signedIn = (body = {}) => ({ user: { requestorId: ownId }, body });

describe('helpFeedbackController', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    HelpFeedback.mockImplementation((doc) => ({ ...doc, save: jest.fn().mockResolvedValue() }));
  });

  describe('submitFeedback', () => {
    it('saves the feedback for the signed-in user, not the userId in the body', async () => {
      const res = makeRes();
      await submitFeedback(signedIn({ userId: otherId, receivedHelp: 'yes' }), res);
      expect(HelpFeedback).toHaveBeenCalledWith(expect.objectContaining({ userId: ownId }));
      expect(HelpFeedback).not.toHaveBeenCalledWith(expect.objectContaining({ userId: otherId }));
      expect(res.status).toHaveBeenCalledWith(201);
    });

    it('never falls back to the userId in the body', async () => {
      const res = makeRes();
      await submitFeedback({ body: { userId: otherId, receivedHelp: 'yes' } }, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(HelpFeedback).not.toHaveBeenCalled();
    });

    it('still needs receivedHelp', async () => {
      const res = makeRes();
      await submitFeedback(signedIn(), res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(HelpFeedback).not.toHaveBeenCalled();
    });

    it('marks the linked help request as answered', async () => {
      HelpRequest.findByIdAndUpdate.mockResolvedValue({});
      await submitFeedback(signedIn({ receivedHelp: 'yes', helpRequestId: 'hr1' }), makeRes());
      expect(HelpRequest.findByIdAndUpdate).toHaveBeenCalledWith('hr1', {
        feedbackSubmitted: true,
      });
    });
  });

  describe('closePermanently', () => {
    it('records the close for the signed-in user, not the userId in the body', async () => {
      const res = makeRes();
      await closePermanently(signedIn({ userId: otherId }), res);
      expect(HelpFeedback).toHaveBeenCalledWith(
        expect.objectContaining({ userId: ownId, closedPermanently: true }),
      );
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('never falls back to the userId in the body', async () => {
      const res = makeRes();
      await closePermanently({ body: { userId: otherId } }, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(HelpFeedback).not.toHaveBeenCalled();
    });
  });

  describe('deleteClosePermanently', () => {
    it('deletes only the close records of the signed-in user', async () => {
      HelpFeedback.deleteMany.mockResolvedValue({ deletedCount: 1 });
      const res = makeRes();
      await deleteClosePermanently(signedIn({ userId: otherId }), res);
      expect(HelpFeedback.deleteMany).toHaveBeenCalledWith({
        userId: ownId,
        closedPermanently: true,
      });
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });
});
