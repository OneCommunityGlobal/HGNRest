jest.mock('../../models/helpFeedback', () => {
  const HelpFeedback = jest.fn();
  HelpFeedback.deleteMany = jest.fn();
  return HelpFeedback;
});
jest.mock('../../models/helpRequest', () => ({
  findByIdAndUpdate: jest.fn(),
}));

const HelpFeedback = require('../../models/helpFeedback');
const HelpRequest = require('../../models/helpRequest');
const {
  submitFeedback,
  closePermanently,
  deleteClosePermanently,
} = require('../helpFeedbackController');

const createRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

describe('helpFeedbackController', () => {
  let consoleErrorSpy;
  let saveMock;

  beforeEach(() => {
    jest.clearAllMocks();
    saveMock = jest.fn().mockResolvedValue();
    // Works with `new HelpFeedback(data)`
    HelpFeedback.mockImplementation(function (data) {
      Object.assign(this, data);
      this.save = saveMock;
    });
    HelpRequest.findByIdAndUpdate.mockResolvedValue({});
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  describe('submitFeedback', () => {
    const validBody = {
      userId: 'user1',
      helpRequestId: 'request1',
      receivedHelp: 'yes',
      activeMembers: ['a'],
      inactiveMembers: ['b'],
      comments: 'Thanks!',
    };

    it('saves the feedback, marks the help request and returns 201', async () => {
      const res = createRes();

      await submitFeedback({ body: validBody, user: { requestorId: 'user1' } }, res);

      expect(HelpFeedback).toHaveBeenCalledWith(validBody);
      expect(saveMock).toHaveBeenCalledTimes(1);
      expect(HelpRequest.findByIdAndUpdate).toHaveBeenCalledWith('request1', {
        feedbackSubmitted: true,
      });
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Feedback submitted successfully',
        feedback: expect.objectContaining(validBody),
      });
    });

    it('does not update a help request when helpRequestId is not given', async () => {
      const res = createRes();

      await submitFeedback(
        { body: { userId: 'user1', receivedHelp: 'no' }, user: { requestorId: 'user1' } },
        res,
      );

      expect(saveMock).toHaveBeenCalledTimes(1);
      expect(HelpRequest.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(201);
    });

    it.each(['userId', 'receivedHelp'])('returns 400 when %s is missing', async (field) => {
      const res = createRes();
      const body = { ...validBody };
      delete body[field];

      await submitFeedback({ body }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'userId and receivedHelp are required' });
      expect(HelpFeedback).not.toHaveBeenCalled();
    });

    it('returns 500 and logs the error when saving fails', async () => {
      const error = new Error('Database down');
      saveMock.mockRejectedValue(error);
      const res = createRes();

      await submitFeedback({ body: validBody, user: { requestorId: 'user1' } }, res);

      expect(consoleErrorSpy).toHaveBeenCalledWith('Error submitting feedback:', error);
      expect(HelpRequest.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'Failed to submit feedback' });
    });

    it('returns 500 when updating the help request fails', async () => {
      HelpRequest.findByIdAndUpdate.mockRejectedValue(new Error('Update failed'));
      const res = createRes();

      await submitFeedback({ body: validBody, user: { requestorId: 'user1' } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'Failed to submit feedback' });
    });
  });

  describe('closePermanently', () => {
    it('saves a closed-permanently record and returns 200', async () => {
      const res = createRes();

      await closePermanently({ body: { userId: 'user1' }, user: { requestorId: 'user1' } }, res);

      expect(HelpFeedback).toHaveBeenCalledWith({
        userId: 'user1',
        receivedHelp: 'no',
        closedPermanently: true,
        submittedAt: expect.any(Date),
      });
      expect(saveMock).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Modal closed permanently for this user',
      });
    });

    it('returns 400 when userId is missing', async () => {
      const res = createRes();

      await closePermanently({ body: {} }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'userId is required' });
      expect(HelpFeedback).not.toHaveBeenCalled();
    });

    it('returns 500 and logs the error when saving fails', async () => {
      const error = new Error('Database down');
      saveMock.mockRejectedValue(error);
      const res = createRes();

      await closePermanently({ body: { userId: 'user1' }, user: { requestorId: 'user1' } }, res);

      expect(consoleErrorSpy).toHaveBeenCalledWith('Error closing permanently:', error);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'Failed to close permanently' });
    });
  });

  describe('deleteClosePermanently', () => {
    it('deletes all closed-permanently records for the user and returns 200 with the count', async () => {
      const result = { acknowledged: true, deletedCount: 2 };
      HelpFeedback.deleteMany.mockResolvedValue(result);
      const res = createRes();

      await deleteClosePermanently(
        { body: { userId: 'user1' }, user: { requestorId: 'user1' } },
        res,
      );

      expect(HelpFeedback.deleteMany).toHaveBeenCalledWith({
        userId: 'user1',
        closedPermanently: true,
      });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Deleted 2 close permanently record(s)',
        result,
      });
    });

    it('returns 200 with a count of 0 when there is nothing to delete', async () => {
      HelpFeedback.deleteMany.mockResolvedValue({ acknowledged: true, deletedCount: 0 });
      const res = createRes();

      await deleteClosePermanently({ body: { userId: 'user1' } }, res);

      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Deleted 0 close permanently record(s)' }),
      );
    });

    it('returns 500 with the error message when the delete fails', async () => {
      HelpFeedback.deleteMany.mockRejectedValue(new Error('Delete failed'));
      const res = createRes();

      await deleteClosePermanently({ body: { userId: 'user1' } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'Delete failed' });
    });
  });
});
