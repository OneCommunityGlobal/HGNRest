jest.mock('../../models/subject', () => {
  const Subject = jest.fn();
  Subject.find = jest.fn();
  Subject.findById = jest.fn();
  Subject.findOne = jest.fn();
  Subject.findByIdAndUpdate = jest.fn();
  Subject.findByIdAndDelete = jest.fn();
  return Subject;
});

jest.mock('../../models/atom', () => ({
  find: jest.fn(),
  findById: jest.fn(),
}));

const Subject = require('../../models/subject');
const Atom = require('../../models/atom');
const subjectController = require('../subjectController');

const makeRes = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
});

const makePopulateQuery = (value) => ({
  populate: jest.fn().mockResolvedValue(value),
});

describe('subjectController', () => {
  let controller;

  beforeEach(() => {
    jest.resetAllMocks();
    controller = subjectController();
  });

  describe('getSubjects', () => {
    it('returns subjects populated with atoms and ordered by sequence', async () => {
      const subjects = [{ _id: 'subject-1', name: 'Math' }];
      const query = {
        populate: jest.fn().mockReturnThis(),
        sort: jest.fn().mockResolvedValue(subjects),
      };
      Subject.find.mockReturnValue(query);
      const res = makeRes();

      await controller.getSubjects({}, res);

      expect(Subject.find).toHaveBeenCalledWith({});
      expect(query.populate).toHaveBeenCalledWith('atomIds', 'name description difficulty');
      expect(query.sort).toHaveBeenCalledWith({ sequence: 1 });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(subjects);
    });

    it('returns a server error when loading subjects fails', async () => {
      Subject.find.mockImplementation(() => {
        throw new Error('database unavailable');
      });
      const res = makeRes();

      await controller.getSubjects({}, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'database unavailable' });
    });
  });

  describe('getSubjectById', () => {
    it('returns the populated subject when found', async () => {
      const subject = { _id: 'subject-1', name: 'Math' };
      const query = makePopulateQuery(subject);
      Subject.findById.mockReturnValue(query);
      const res = makeRes();

      await controller.getSubjectById({ params: { id: 'subject-1' } }, res);

      expect(Subject.findById).toHaveBeenCalledWith('subject-1');
      expect(query.populate).toHaveBeenCalledWith('atomIds', 'name description difficulty');
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(subject);
    });

    it('returns 404 when the subject does not exist', async () => {
      Subject.findById.mockReturnValue(makePopulateQuery(null));
      const res = makeRes();

      await controller.getSubjectById({ params: { id: 'missing' } }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Subject not found' });
    });
  });

  describe('createSubject', () => {
    it('creates a subject with a default sequence of zero', async () => {
      const savedSubject = { _id: 'subject-1', name: 'Math', sequence: 0 };
      const save = jest.fn().mockResolvedValue(savedSubject);
      Subject.findOne.mockResolvedValue(null);
      Subject.mockImplementation(() => ({ save }));
      const res = makeRes();

      await controller.createSubject(
        { body: { name: 'Math', iconUrl: '/math.svg', description: 'Numbers' } },
        res,
      );

      expect(Subject.findOne).toHaveBeenCalledWith({ name: 'Math' });
      expect(Subject).toHaveBeenCalledWith({
        name: 'Math',
        iconUrl: '/math.svg',
        sequence: 0,
        description: 'Numbers',
      });
      expect(save).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith(savedSubject);
    });

    it('rejects a duplicate subject name', async () => {
      Subject.findOne.mockResolvedValue({ _id: 'existing', name: 'Math' });
      const res = makeRes();

      await controller.createSubject({ body: { name: 'Math' } }, res);

      expect(Subject).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Subject with this name already exists',
      });
    });
  });

  describe('updateSubject', () => {
    it('updates and returns the subject with populated atoms', async () => {
      const subject = { _id: 'subject-1', name: 'Math' };
      const updatedSubject = { ...subject, name: 'Mathematics' };
      const query = makePopulateQuery(updatedSubject);
      Subject.findById.mockResolvedValue(subject);
      Subject.findOne.mockResolvedValue(null);
      Subject.findByIdAndUpdate.mockReturnValue(query);
      const body = {
        name: 'Mathematics',
        iconUrl: '/math.svg',
        sequence: 2,
        description: 'Numbers',
        atomIds: ['atom-1'],
      };
      const res = makeRes();

      await controller.updateSubject({ params: { id: 'subject-1' }, body }, res);

      expect(Subject.findOne).toHaveBeenCalledWith({
        name: 'Mathematics',
        _id: { $ne: 'subject-1' },
      });
      expect(Subject.findByIdAndUpdate).toHaveBeenCalledWith('subject-1', body, {
        new: true,
        runValidators: true,
      });
      expect(query.populate).toHaveBeenCalledWith('atomIds', 'name description difficulty');
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(updatedSubject);
    });

    it('returns 404 when the subject does not exist', async () => {
      Subject.findById.mockResolvedValue(null);
      const res = makeRes();

      await controller.updateSubject({ params: { id: 'missing' }, body: {} }, res);

      expect(Subject.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Subject not found' });
    });

    it('rejects a name already used by another subject', async () => {
      Subject.findById.mockResolvedValue({ _id: 'subject-1', name: 'Math' });
      Subject.findOne.mockResolvedValue({ _id: 'subject-2', name: 'Science' });
      const res = makeRes();

      await controller.updateSubject(
        { params: { id: 'subject-1' }, body: { name: 'Science' } },
        res,
      );

      expect(Subject.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Subject with this name already exists',
      });
    });
  });

  describe('deleteSubject', () => {
    it('prevents deleting a subject that still has atoms', async () => {
      Atom.find.mockResolvedValue([{ _id: 'atom-1' }]);
      const res = makeRes();

      await controller.deleteSubject({ params: { id: 'subject-1' } }, res);

      expect(Subject.findByIdAndDelete).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Cannot delete subject that has atoms. Please remove all atoms first.',
      });
    });

    it('deletes a subject with no atoms', async () => {
      Atom.find.mockResolvedValue([]);
      Subject.findByIdAndDelete.mockResolvedValue({ _id: 'subject-1' });
      const res = makeRes();

      await controller.deleteSubject({ params: { id: 'subject-1' } }, res);

      expect(Atom.find).toHaveBeenCalledWith({ subjectId: 'subject-1' });
      expect(Subject.findByIdAndDelete).toHaveBeenCalledWith('subject-1');
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ message: 'Subject deleted successfully' });
    });

    it('returns 404 when the subject to delete does not exist', async () => {
      Atom.find.mockResolvedValue([]);
      Subject.findByIdAndDelete.mockResolvedValue(null);
      const res = makeRes();

      await controller.deleteSubject({ params: { id: 'missing' } }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Subject not found' });
    });
  });

  describe('addAtomToSubject', () => {
    it('adds an atom and returns the populated subject', async () => {
      const subject = { atomIds: [], save: jest.fn().mockResolvedValue(undefined) };
      const updatedSubject = { atomIds: ['atom-1'] };
      Subject.findById
        .mockResolvedValueOnce(subject)
        .mockReturnValueOnce(makePopulateQuery(updatedSubject));
      Atom.findById.mockResolvedValue({ _id: 'atom-1' });
      const res = makeRes();

      await controller.addAtomToSubject(
        { params: { subjectId: 'subject-1', atomId: 'atom-1' } },
        res,
      );

      expect(subject.atomIds).toEqual(['atom-1']);
      expect(subject.save).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(updatedSubject);
    });

    it('returns 404 when the subject does not exist', async () => {
      Subject.findById.mockResolvedValue(null);
      const res = makeRes();

      await controller.addAtomToSubject(
        { params: { subjectId: 'missing', atomId: 'atom-1' } },
        res,
      );

      expect(Atom.findById).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Subject not found' });
    });

    it('rejects an atom already associated with the subject', async () => {
      Subject.findById.mockResolvedValue({ atomIds: ['atom-1'] });
      Atom.findById.mockResolvedValue({ _id: 'atom-1' });
      const res = makeRes();

      await controller.addAtomToSubject(
        { params: { subjectId: 'subject-1', atomId: 'atom-1' } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'Atom already exists in this subject' });
    });
  });

  describe('removeAtomFromSubject', () => {
    it('removes an existing atom and returns the populated subject', async () => {
      const subject = {
        atomIds: ['atom-1', 'atom-2'],
        save: jest.fn().mockResolvedValue(undefined),
      };
      const updatedSubject = { atomIds: ['atom-2'] };
      Subject.findById
        .mockResolvedValueOnce(subject)
        .mockReturnValueOnce(makePopulateQuery(updatedSubject));
      const res = makeRes();

      await controller.removeAtomFromSubject(
        { params: { subjectId: 'subject-1', atomId: 'atom-1' } },
        res,
      );

      expect(subject.atomIds).toEqual(['atom-2']);
      expect(subject.save).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(updatedSubject);
    });

    it('returns 404 when the atom is not associated with the subject', async () => {
      Subject.findById.mockResolvedValue({ atomIds: ['atom-2'] });
      const res = makeRes();

      await controller.removeAtomFromSubject(
        { params: { subjectId: 'subject-1', atomId: 'atom-1' } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Atom not found in this subject' });
    });
  });
});
