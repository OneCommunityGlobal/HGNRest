jest.mock('../models/hgnform', () => {
  const Question = jest.fn();
  Question.countDocuments = jest.fn();
  Question.insertMany = jest.fn();
  Question.find = jest.fn();
  Question.findByIdAndUpdate = jest.fn();
  Question.findByIdAndDelete = jest.fn();
  return Question;
});

const Question = require('../models/hgnform');
const formQuestions = require('../utilities/hgnformQuestions');
const hgnFormController = require('./hgnFormController');

const makeRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

const body = { text: 'How comfortable are you with React?', page: 2, title: 'Frontend' };

describe('hgnFormController', () => {
  let controller;
  let res;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    Question.countDocuments.mockResolvedValue(5);
    Question.find.mockResolvedValue([body]);
    controller = hgnFormController();
    res = makeRes();
  });

  afterEach(() => jest.restoreAllMocks());

  describe('getQuestions', () => {
    it('returns all questions when no filter is given', async () => {
      await controller.getQuestions({ query: {} }, res);

      expect(Question.find).toHaveBeenCalledWith({});
      expect(res.json).toHaveBeenCalledWith([body]);
      expect(Question.insertMany).not.toHaveBeenCalled();
    });

    it('filters by page as a number and by title', async () => {
      await controller.getQuestions({ query: { page: '2', title: 'Frontend' } }, res);

      expect(Question.find).toHaveBeenCalledWith({ page: 2, title: 'Frontend' });
    });

    it('fills an empty collection with the default questions first', async () => {
      Question.countDocuments.mockResolvedValue(0);

      await controller.getQuestions({ query: {} }, res);

      expect(Question.insertMany).toHaveBeenCalledWith(formQuestions);
      expect(Question.insertMany.mock.invocationCallOrder[0]).toBeLessThan(
        Question.find.mock.invocationCallOrder[0],
      );
    });

    it('still returns questions when filling the collection fails', async () => {
      const error = new Error('count failed');
      Question.countDocuments.mockRejectedValue(error);

      await controller.getQuestions({ query: {} }, res);

      expect(console.error).toHaveBeenCalledWith('Error checking or inserting data:', error);
      expect(res.json).toHaveBeenCalledWith([body]);
    });

    it('returns 500 when the query fails', async () => {
      Question.find.mockRejectedValue(new Error('find failed'));

      await controller.getQuestions({ query: {} }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'find failed' });
    });
  });

  describe('createQuestion', () => {
    it.each(['text', 'page', 'title'])('returns 400 when %s is missing', async (field) => {
      await controller.createQuestion({ body: { ...body, [field]: undefined } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'All fields (text, page, title) are required',
      });
      expect(Question).not.toHaveBeenCalled();
    });

    it('saves the question and returns 201', async () => {
      const save = jest.fn().mockResolvedValue();
      Question.mockImplementation((data) => ({ ...data, save }));

      await controller.createQuestion({ body }, res);

      expect(Question).toHaveBeenCalledWith(body);
      expect(save).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining(body));
    });

    it('returns 500 when saving fails', async () => {
      Question.mockImplementation(() => ({
        save: jest.fn().mockRejectedValue(new Error('save failed')),
      }));

      await controller.createQuestion({ body }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'Failed to create question: save failed' });
    });
  });

  describe('updateQuestion', () => {
    const req = { params: { id: 'q1' }, body };

    it('updates the question and returns the new version', async () => {
      Question.findByIdAndUpdate.mockResolvedValue({ _id: 'q1', ...body });

      await controller.updateQuestion(req, res);

      expect(Question.findByIdAndUpdate).toHaveBeenCalledWith('q1', body, { new: true });
      expect(res.json).toHaveBeenCalledWith({ _id: 'q1', ...body });
    });

    it('returns 404 when the question does not exist', async () => {
      Question.findByIdAndUpdate.mockResolvedValue(null);

      await controller.updateQuestion(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Question not found' });
    });

    it('returns 500 when the update fails', async () => {
      Question.findByIdAndUpdate.mockRejectedValue(new Error('update failed'));

      await controller.updateQuestion(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Failed to update question: update failed',
      });
    });
  });

  describe('deleteQuestion', () => {
    const req = { params: { id: 'q1' } };

    it('deletes the question', async () => {
      Question.findByIdAndDelete.mockResolvedValue({ _id: 'q1' });

      await controller.deleteQuestion(req, res);

      expect(Question.findByIdAndDelete).toHaveBeenCalledWith('q1');
      expect(res.json).toHaveBeenCalledWith({ message: 'Question deleted successfully' });
    });

    it('returns 404 when the question does not exist', async () => {
      Question.findByIdAndDelete.mockResolvedValue(null);

      await controller.deleteQuestion(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Question not found' });
    });

    it('returns 500 when the delete fails', async () => {
      Question.findByIdAndDelete.mockRejectedValue(new Error('delete failed'));

      await controller.deleteQuestion(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Failed to delete question: delete failed',
      });
    });
  });
});
