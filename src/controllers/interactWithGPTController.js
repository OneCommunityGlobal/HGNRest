const UserProfile = require('../models/userProfile');
const logger = require('../startup/logger');
const { generateDraft } = require('../services/interactWithGPTService');

const MAX_PROMPT_LENGTH = 20000;

// firstName comes from the authenticated user's own profile, never from the request body.
const getRequestorFirstName = async (requestorId) => {
  try {
    const profile = await UserProfile.findById(requestorId).select('firstName').lean();
    return typeof profile?.firstName === 'string' ? profile.firstName.trim() : '';
  } catch (error) {
    // A failed lookup should not block drafting; fall back to a generic greeting.
    logger.logException(error, 'interactWithGPT: failed to load requestor firstName');
    return '';
  }
};

const interactWithGPT = async (req, res) => {
  const body = req.body || {};
  const requestorId = body.requestor?.requestorId;

  if (!requestorId) {
    return res.status(401).json({ error: 'Authentication required.' });
  }

  if (typeof body.prompt !== 'string' || !body.prompt.trim()) {
    return res.status(400).json({ error: 'prompt is required and must be a non-empty string.' });
  }

  if (body.prompt.length > MAX_PROMPT_LENGTH) {
    return res
      .status(400)
      .json({ error: `prompt must not exceed ${MAX_PROMPT_LENGTH} characters.` });
  }

  try {
    const firstName = await getRequestorFirstName(requestorId);
    const text = await generateDraft({ prompt: body.prompt.trim(), firstName });
    return res.status(200).json({ text });
  } catch (error) {
    const statusCode = Number.isInteger(error.statusCode) ? error.statusCode : 500;
    return res.status(statusCode).json({ error: error.message || 'Draft generation failed.' });
  }
};

module.exports = { interactWithGPT, MAX_PROMPT_LENGTH };
