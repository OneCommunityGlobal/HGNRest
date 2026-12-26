const MIN_RATING = 1;
const MAX_RATING = 5;
const MAX_RATING_REQUIRING_COMMENT = 3;
const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i;

const isValidRating = (rating) =>
  Number.isInteger(Number(rating)) && Number(rating) >= MIN_RATING && Number(rating) <= MAX_RATING;

const validateEventFeedback = ({ rating, comment, comments, eventId } = {}) => {
  const errors = {};
  const normalizedRating = Number(rating);
  const feedbackComments = comment ?? comments;
  const normalizedComments = typeof feedbackComments === 'string' ? feedbackComments.trim() : '';

  if (!isValidRating(rating)) {
    errors.rating = 'Rating must be an integer from 1 to 5.';
  }

  if (
    normalizedRating >= MIN_RATING &&
    normalizedRating <= MAX_RATING_REQUIRING_COMMENT &&
    !normalizedComments
  ) {
    errors.comments = 'Comments are required for ratings of 1 to 3 stars.';
  }

  if (typeof eventId !== 'string' || !OBJECT_ID_PATTERN.test(eventId)) {
    errors.eventId = 'A valid event ID is required.';
  }

  return errors;
};

module.exports = { isValidRating, validateEventFeedback };
