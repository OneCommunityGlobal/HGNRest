const mongoose = require('mongoose');
const FAQ = require('../models/faqs');
const Event = require('../models/event');
const { getRequestor, canManageEvent } = require('../utilities/communityEventAuthorization');

const MAX_QUESTION_LENGTH = 500;
const MAX_ANSWER_LENGTH = 5000;
const MAX_CATEGORY_LENGTH = 50;

const cleanText = (value) => (typeof value === 'string' ? value.trim() : '');

const validateFaqInput = ({ question, answer, category }, { partial = false } = {}) => {
  if (!partial || question !== undefined) {
    if (!cleanText(question)) return 'question is required';
    if (cleanText(question).length > MAX_QUESTION_LENGTH) return 'question is too long';
  }
  if (!partial || answer !== undefined) {
    if (!cleanText(answer)) return 'answer is required';
    if (cleanText(answer).length > MAX_ANSWER_LENGTH) return 'answer is too long';
  }
  if (category !== undefined && cleanText(category).length > MAX_CATEGORY_LENGTH) {
    return 'category is too long';
  }
  return null;
};

const toResponse = (faq) => ({
  _id: faq._id,
  eventId: faq.eventId,
  question: faq.question,
  answer: faq.answer,
  category: faq.category || 'General',
  createdAt: faq.createdAt,
  updatedAt: faq.updatedAt,
});

/**
 * GET /events/:eventId/faqs — any signed-in portal user (participants) can read an event's FAQs.
 * `canManage` tells the page whether to show the organizer's edit controls; the write routes
 * check ownership again on their own.
 */
const getEventFaqs = async (req, res) => {
  try {
    const { eventId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(eventId)) {
      return res.status(400).json({ error: 'Invalid event id' });
    }
    const event = await Event.findById(eventId).select('createdBy').lean();
    if (!event) {
      return res.status(404).json({ error: 'Event not found' });
    }
    const [faqs, canManage] = await Promise.all([
      FAQ.find({ eventId }).sort({ createdAt: 1 }).lean(),
      canManageEvent(getRequestor(req), event),
    ]);
    return res
      .status(200)
      .json({ eventId, canManage: Boolean(canManage), faqs: faqs.map(toResponse) });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to fetch event FAQs', details: error.message });
  }
};

/** POST /events/:eventId/faqs — route guarded by requireEventManager('eventId'). */
const createEventFaq = async (req, res) => {
  try {
    const validationError = validateFaqInput(req.body || {});
    if (validationError) {
      return res.status(400).json({ error: validationError });
    }
    const { requestorId } = getRequestor(req);
    const faq = await FAQ.create({
      eventId: req.communityEvent._id,
      question: cleanText(req.body.question),
      answer: cleanText(req.body.answer),
      category: cleanText(req.body.category) || 'General',
      createdBy: requestorId,
      changeHistory: [],
    });
    return res.status(201).json(toResponse(faq));
  } catch (error) {
    return res.status(500).json({ error: 'Failed to create event FAQ', details: error.message });
  }
};

/**
 * Finds the FAQ only within the event in the URL, so an organizer cannot reach another event's
 * FAQ by pairing their own event id with a foreign FAQ id.
 */
const findFaqInEvent = async (req, res) => {
  const { faqId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(faqId)) {
    res.status(400).json({ error: 'Invalid FAQ id' });
    return null;
  }
  const faq = await FAQ.findOne({ _id: faqId, eventId: req.communityEvent._id });
  if (!faq) {
    res.status(404).json({ error: 'FAQ not found for this event' });
    return null;
  }
  return faq;
};

/** PUT /events/:eventId/faqs/:faqId — route guarded by requireEventManager('eventId'). */
const updateEventFaq = async (req, res) => {
  try {
    const body = req.body || {};
    const validationError = validateFaqInput(body, { partial: true });
    if (validationError) {
      return res.status(400).json({ error: validationError });
    }
    const faq = await findFaqInEvent(req, res);
    if (!faq) return undefined;

    const { requestorId } = getRequestor(req);
    const nextQuestion = body.question !== undefined ? cleanText(body.question) : faq.question;
    const nextAnswer = body.answer !== undefined ? cleanText(body.answer) : faq.answer;

    faq.changeHistory.push({
      updatedBy: requestorId,
      updatedAt: new Date(),
      previousQuestion: faq.question,
      previousAnswer: faq.answer,
      updatedQuestion: nextQuestion,
      updatedAnswer: nextAnswer,
    });
    faq.question = nextQuestion;
    faq.answer = nextAnswer;
    if (body.category !== undefined) faq.category = cleanText(body.category) || 'General';
    faq.updatedBy = requestorId;
    faq.updatedAt = new Date();
    await faq.save();
    return res.status(200).json(toResponse(faq));
  } catch (error) {
    return res.status(500).json({ error: 'Failed to update event FAQ', details: error.message });
  }
};

/** DELETE /events/:eventId/faqs/:faqId — route guarded by requireEventManager('eventId'). */
const deleteEventFaq = async (req, res) => {
  try {
    const faq = await findFaqInEvent(req, res);
    if (!faq) return undefined;
    await FAQ.deleteOne({ _id: faq._id });
    return res.status(200).json({ message: 'FAQ deleted' });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to delete event FAQ', details: error.message });
  }
};

module.exports = {
  getEventFaqs,
  createEventFaq,
  updateEventFaq,
  deleteEventFaq,
};
