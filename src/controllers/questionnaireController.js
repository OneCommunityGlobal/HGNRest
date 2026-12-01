const FormResponse = require('../models/hgnFormResponse');

const questionnaireController = () => {
  const getQuestionnaireStatus = async (req, res) => {
    try {
      const requestorId = req.user?.requestorId;

      if (!requestorId) {
        return res.status(401).json({
          error: 'User not authenticated',
        });
      }

      const userId = req.query.userId || requestorId;

      if (typeof userId !== 'string' || userId !== requestorId) {
        return res.status(403).json({
          error: 'Not authorized to view this questionnaire status',
        });
      }

      const response = await FormResponse.findOne({
        user_id: requestorId,
      });

      return res.status(200).json({
        completed: Boolean(response),
      });
    } catch (error) {
      console.error('Questionnaire status error:', error);

      return res.status(500).json({
        error: 'Unable to check questionnaire status',
      });
    }
  };

  return { getQuestionnaireStatus };
};

module.exports = questionnaireController;
