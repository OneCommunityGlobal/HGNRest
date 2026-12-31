jest.mock('../models/helpRequest');
jest.mock('../models/helpFeedback');
jest.mock('../helpers/helpRequestEligibility', () => ({
  getHelpRequestEligibility: jest.fn(),
}));

const HelpRequest = require('../models/helpRequest');
const HelpFeedback = require('../models/helpFeedback');
const { getHelpRequestEligibility } = require('../helpers/helpRequestEligibility');
const {
  createHelpRequest,
  checkHelpRequestEligibility,
  checkIfModalShouldShow,
} = require('./helpRequestController');

const makeRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

describe('helpRequestController', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('createHelpRequest', () => {
    it('creates the help request for an authenticated, eligible caller (201)', async () => {
      getHelpRequestEligibility.mockResolvedValue({ eligible: true, questionnaireCompleted: true });
      const savedRequest = { _id: 'hr1', userId: 'authenticatedUser1', topic: 'HTML Semantics' };
      HelpRequest.mockImplementation(() => ({
        ...savedRequest,
        save: jest.fn().mockResolvedValue(savedRequest),
      }));

      const req = {
        user: { requestorId: 'authenticatedUser1' },
        body: { topic: 'HTML Semantics', description: 'desc' },
      };
      const res = makeRes();

      await createHelpRequest(req, res);

      expect(getHelpRequestEligibility).toHaveBeenCalledWith('authenticatedUser1');
      expect(HelpRequest).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'authenticatedUser1' }),
      );
      expect(res.status).toHaveBeenCalledWith(201);
    });

    it('rejects an authenticated but ineligible caller with 403 and does not create a request', async () => {
      getHelpRequestEligibility.mockResolvedValue({
        eligible: false,
        questionnaireCompleted: false,
      });

      const req = {
        user: { requestorId: 'ineligibleCallerId' },
        body: { topic: 'HTML Semantics', description: 'desc' },
      };
      const res = makeRes();

      await createHelpRequest(req, res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.any(String) }),
      );
      expect(HelpRequest).not.toHaveBeenCalled();
    });

    it('ignores a spoofed body.userId: eligibility is checked only for the authenticated caller', async () => {
      getHelpRequestEligibility.mockResolvedValue({ eligible: true, questionnaireCompleted: true });
      HelpRequest.mockImplementation(() => ({ save: jest.fn().mockResolvedValue({}) }));

      const req = {
        user: { requestorId: 'ineligibleCallerId' },
        body: { userId: 'eligibleVictimId', topic: 'HTML Semantics', description: 'desc' },
      };
      const res = makeRes();

      await createHelpRequest(req, res);

      expect(getHelpRequestEligibility).toHaveBeenCalledWith('ineligibleCallerId');
      expect(getHelpRequestEligibility).not.toHaveBeenCalledWith('eligibleVictimId');
    });

    it('ignores a spoofed body.userId when saving: HelpRequest.userId is the authenticated caller', async () => {
      getHelpRequestEligibility.mockResolvedValue({ eligible: true, questionnaireCompleted: true });
      HelpRequest.mockImplementation(() => ({ save: jest.fn().mockResolvedValue({}) }));

      const req = {
        user: { requestorId: 'authenticatedUser1' },
        body: { userId: 'eligibleVictimId', topic: 'HTML Semantics', description: 'desc' },
      };
      const res = makeRes();

      await createHelpRequest(req, res);

      expect(HelpRequest).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'authenticatedUser1' }),
      );
      expect(HelpRequest).not.toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'eligibleVictimId' }),
      );
    });

    it('treats a missing authenticated identity as ineligible rather than trusting the request body', async () => {
      getHelpRequestEligibility.mockResolvedValue({
        eligible: false,
        questionnaireCompleted: false,
      });

      const req = {
        user: undefined,
        body: { userId: 'eligibleVictimId', topic: 'HTML Semantics' },
      };
      const res = makeRes();

      await createHelpRequest(req, res);

      expect(getHelpRequestEligibility).toHaveBeenCalledWith(undefined);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(HelpRequest).not.toHaveBeenCalled();
    });
  });

  describe('checkHelpRequestEligibility', () => {
    it('returns the eligibility result for the authenticated caller', async () => {
      getHelpRequestEligibility.mockResolvedValue({ eligible: true, questionnaireCompleted: true });

      const req = { user: { requestorId: 'authenticatedUser1' } };
      const res = makeRes();

      await checkHelpRequestEligibility(req, res);

      expect(getHelpRequestEligibility).toHaveBeenCalledWith('authenticatedUser1');
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ eligible: true, questionnaireCompleted: true });
    });

    it("cannot be used to query another user's eligibility via the request", async () => {
      getHelpRequestEligibility.mockResolvedValue({
        eligible: false,
        questionnaireCompleted: false,
      });

      // No :userId param exists on this route anymore; only req.user is consulted.
      const req = {
        user: { requestorId: 'authenticatedUser1' },
        params: { userId: 'otherUserId' },
      };
      const res = makeRes();

      await checkHelpRequestEligibility(req, res);

      expect(getHelpRequestEligibility).toHaveBeenCalledWith('authenticatedUser1');
      expect(getHelpRequestEligibility).not.toHaveBeenCalledWith('otherUserId');
    });
  });

  describe('checkIfModalShouldShow', () => {
    // The :userId in the URL names someone else; req.user is the signed-in user
    const req = { user: { requestorId: 'authenticatedUser1' }, params: { userId: 'otherUserId' } };
    const sorted = (doc) => ({ sort: jest.fn().mockResolvedValue(doc) });

    beforeEach(() => {
      jest.spyOn(console, 'log').mockImplementation(() => {});
    });
    afterEach(() => {
      console.log.mockRestore();
    });

    it('looks up the signed-in user, not the id in the URL', async () => {
      HelpFeedback.findOne.mockResolvedValue(null);
      HelpRequest.findOne.mockReturnValue(sorted(null));
      const res = makeRes();

      await checkIfModalShouldShow(req, res);

      expect(HelpFeedback.findOne).toHaveBeenCalledWith({
        userId: 'authenticatedUser1',
        closedPermanently: true,
      });
      expect(HelpRequest.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'authenticatedUser1', feedbackSubmitted: false }),
      );
      expect(res.json).toHaveBeenCalledWith({ shouldShow: false });
    });

    it('never falls back to the id in the URL', async () => {
      HelpFeedback.findOne.mockResolvedValue(null);
      HelpRequest.findOne.mockReturnValue(sorted(null));

      await checkIfModalShouldShow({ params: { userId: 'otherUserId' } }, makeRes());

      expect(HelpFeedback.findOne).not.toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'otherUserId' }),
      );
      expect(HelpRequest.findOne).not.toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'otherUserId' }),
      );
    });

    it('stays hidden after the user closed it permanently', async () => {
      HelpFeedback.findOne.mockResolvedValue({ _id: 'f1' });
      const res = makeRes();

      await checkIfModalShouldShow(req, res);

      expect(res.json).toHaveBeenCalledWith({ shouldShow: false });
      expect(HelpRequest.findOne).not.toHaveBeenCalled();
    });

    it('shows for a week-old request of the signed-in user without feedback', async () => {
      const requestedAt = new Date('2026-01-01T00:00:00Z');
      HelpFeedback.findOne.mockResolvedValue(null);
      HelpRequest.findOne.mockReturnValue(sorted({ _id: 'hr1', requestedAt }));
      const res = makeRes();

      await checkIfModalShouldShow(req, res);

      expect(HelpRequest.findOne).toHaveBeenCalledWith({
        userId: 'authenticatedUser1',
        requestedAt: { $lte: expect.any(Date) },
        feedbackSubmitted: false,
      });
      expect(res.json).toHaveBeenCalledWith({
        shouldShow: true,
        helpRequestId: 'hr1',
        requestedAt,
      });
    });
  });
});
