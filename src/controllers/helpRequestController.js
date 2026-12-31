const HelpRequest = require('../models/helpRequest');
const HelpFeedback = require('../models/helpFeedback');
const { getHelpRequestEligibility } = require('../helpers/helpRequestEligibility');

const createHelpRequest = async (req, res) => {
  try {
    const { topic, description } = req.body;
    const userId = req.user?.requestorId;

    const { eligible } = await getHelpRequestEligibility(userId);

    if (!eligible) {
      return res.status(403).json({
        message: 'Please complete the HGN Skills Questionnaire before submitting a help request.',
      });
    }

    const helpRequest = new HelpRequest({
      userId,
      topic,
      description,
    });

    await helpRequest.save();

    return res.status(201).json(helpRequest);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
};

const checkHelpRequestEligibility = async (req, res) => {
  try {
    const userId = req.user?.requestorId;
    const result = await getHelpRequestEligibility(userId);
    res.status(200).json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const checkIfModalShouldShow = async (req, res) => {
  try {
    // Signed-in user from the login check; the :userId in the URL is not used for the lookup
    const userId = req.user?.requestorId;

    console.log('=== CHECK MODAL DEBUG ===');
    console.log('userId from params:', req.params.userId);

    // FIX ISSUE #5: Check if user has closed permanently
    const permanentlyClosed = await HelpFeedback.findOne({
      userId, // USE STRING DIRECTLY, NOT OBJECTID
      closedPermanently: true,
    });

    console.log('permanentlyClosed:', permanentlyClosed);

    if (permanentlyClosed) {
      return res.status(200).json({ shouldShow: false });
    }

    const oneWeekAgo = new Date();
    oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);

    console.log('oneWeekAgo:', oneWeekAgo);

    const helpRequest = await HelpRequest.findOne({
      userId, // USE STRING DIRECTLY, NOT OBJECTID
      requestedAt: { $lte: oneWeekAgo },
      feedbackSubmitted: false,
    }).sort({ requestedAt: -1 });

    console.log('helpRequest found:', helpRequest);

    if (helpRequest) {
      return res.status(200).json({
        shouldShow: true,
        helpRequestId: helpRequest._id,
        requestedAt: helpRequest.requestedAt,
      });
    }

    res.status(200).json({ shouldShow: false });
  } catch (error) {
    console.error('Error in checkIfModalShouldShow:', error);
    res.status(500).json({ error: error.message });
  }
};
const updateRequestDate = async (req, res) => {
  try {
    const { helpRequestId, requestedAt } = req.body;

    const updated = await HelpRequest.findByIdAndUpdate(
      helpRequestId,
      { requestedAt: new Date(requestedAt) },
      { new: true },
    );

    res.status(200).json(updated);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
const getAllHelpRequests = async (req, res) => {
  try {
    const requests = await HelpRequest.find({});
    res.status(200).json(requests);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

module.exports = {
  createHelpRequest,
  checkIfModalShouldShow,
  updateRequestDate,
  getAllHelpRequests,
  checkHelpRequestEligibility,
};
