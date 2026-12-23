jest.mock('../../utilities/jobFormPermissions', () => ({
  canAccessJobFormManagement: jest.fn(),
  canCreateFormQuestions: jest.fn(),
  canEditFormQuestions: jest.fn(),
  canDeleteFormQuestions: jest.fn(),
}));

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const permissions = require('../../utilities/jobFormPermissions');
const QuestionSet = require('../../models/questionSet');
const JobForm = require('../../models/JobFormsModel');
const UserProfile = require('../../models/userProfile');
const controller = require('../questionSetController');

const ANN = new mongoose.Types.ObjectId();
const BOB = new mongoose.Types.ObjectId();
const MISSING_ID = String(new mongoose.Types.ObjectId());
const questions = [{ questionText: 'Why this role?', questionType: 'textarea' }];

// Runs a handler as Ann and returns the response the way a client would see it.
const call = async (handler, { params = {}, query = {}, body = {} } = {}) => {
  const result = {};
  const res = {
    status: (code) => {
      result.status = code;
      return res;
    },
    json: (data) => {
      result.body = JSON.parse(JSON.stringify(data));
      return res;
    },
  };
  const requestor = { requestorId: String(ANN), role: 'Manager' };
  await controller[handler]({ params, query, body: { requestor, ...body } }, res);
  return result;
};

const seed = (fields = {}) =>
  QuestionSet.create({ name: 'Set', category: 'General', questions, createdBy: ANN, ...fields });

const defaultsIn = async (category) => {
  const sets = await QuestionSet.find({ category, isDefault: true }).sort({ name: 1 });
  return sets.map((set) => set.name);
};

const namesOf = ({ body }) => body.questionSets.map((set) => set.name);

// Queries run against a private in-memory MongoDB, never a shared database.
describe('questionSetController', () => {
  let mongo;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create({ instance: { ip: '127.0.0.1' } });
    await mongoose.connect(mongo.getUri(), { useNewUrlParser: true, useUnifiedTopology: true });
    await UserProfile.collection.insertMany([
      { _id: ANN, firstName: 'Ann', lastName: 'Lee', email: 'ann@example.com' },
      { _id: BOB, firstName: 'Bob', lastName: 'Ray', email: 'bob@example.com' },
    ]);
  });

  beforeEach(() => {
    Object.values(permissions).forEach((check) => check.mockReset().mockResolvedValue(true));
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await Promise.all([QuestionSet.deleteMany({}), JobForm.collection.deleteMany({})]);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
  });

  describe('permission checks', () => {
    it.each([
      ['getAllQuestionSets', 'canAccessJobFormManagement', 'view'],
      ['getQuestionSetById', 'canAccessJobFormManagement', 'view'],
      ['getQuestionSetsByCategory', 'canAccessJobFormManagement', 'view'],
      ['createQuestionSet', 'canCreateFormQuestions', 'create'],
      ['cloneQuestionSet', 'canCreateFormQuestions', 'clone'],
      ['updateQuestionSet', 'canEditFormQuestions', 'edit'],
      ['deleteQuestionSet', 'canDeleteFormQuestions', 'delete'],
    ])('%s returns 403 when %s says no', async (handler, check, action) => {
      const set = await seed();
      permissions[check].mockResolvedValue(false);

      const result = await call(handler, {
        params: { id: String(set._id), category: 'General' },
        body: { name: 'Changed', category: 'General', questions },
      });

      expect(permissions[check]).toHaveBeenCalledWith({
        requestorId: String(ANN),
        role: 'Manager',
      });
      expect(result).toEqual({
        status: 403,
        body: { message: `You are not authorized to ${action} question sets.` },
      });
      const stored = await QuestionSet.find();
      expect(stored.map(({ name }) => name)).toEqual(['Set']);
    });
  });

  describe('id checks', () => {
    const handlers = [
      'getQuestionSetById',
      'updateQuestionSet',
      'deleteQuestionSet',
      'cloneQuestionSet',
    ];

    it.each(handlers)('%s returns 400 for an invalid id', async (handler) => {
      expect(await call(handler, { params: { id: 'not-an-id' } })).toEqual({
        status: 400,
        body: { message: 'Invalid question set id.' },
      });
    });

    it.each(handlers)('%s returns 404 when the set does not exist', async (handler) => {
      expect(await call(handler, { params: { id: MISSING_ID } })).toEqual({
        status: 404,
        body: { message: 'Question set not found' },
      });
    });
  });

  describe('getAllQuestionSets', () => {
    it('lists defaults first, then newest first, with the creator and editor names', async () => {
      await seed({ name: 'Old', createdAt: new Date('2026-01-01') });
      await seed({ name: 'New', createdAt: new Date('2026-03-01'), lastModifiedBy: BOB });
      await seed({ name: 'Default', createdAt: new Date('2025-01-01'), isDefault: true });

      const result = await call('getAllQuestionSets');

      expect(result.status).toBe(200);
      expect(namesOf(result)).toEqual(['Default', 'New', 'Old']);
      expect(result.body.questionSets[1]).toMatchObject({
        createdBy: { _id: String(ANN), firstName: 'Ann', lastName: 'Lee' },
        lastModifiedBy: { _id: String(BOB), firstName: 'Bob', lastName: 'Ray' },
      });
      expect(result.body.questionSets[1].createdBy.email).toBeUndefined();
    });

    it.each([
      ['category', { category: 'Design' }, ['Design set']],
      ['target role', { targetRole: 'Chef' }, ['Chef set']],
      ['isActive=true', { isActive: 'true' }, ['Bob set', 'Chef set', 'Design set']],
      ['isActive=false', { isActive: 'false' }, ['Retired set']],
      ['creator', { createdBy: String(BOB) }, ['Bob set']],
      ['two filters together', { category: 'General', isActive: 'false' }, ['Retired set']],
    ])('filters by %s', async (_name, query, expected) => {
      await seed({ name: 'Design set', category: 'Design' });
      await seed({ name: 'Chef set', targetRole: 'Chef' });
      await seed({ name: 'Retired set', isActive: false });
      await seed({ name: 'Bob set', createdBy: BOB });

      expect(namesOf(await call('getAllQuestionSets', { query })).sort()).toEqual(expected);
    });

    it('ignores filters that are not valid, including query operators', async () => {
      await seed();

      const result = await call('getAllQuestionSets', {
        query: {
          category: 'Nope',
          targetRole: { $ne: 'General' },
          isActive: 'maybe',
          createdBy: 'bad-id',
        },
      });

      expect(namesOf(result)).toEqual(['Set']);
    });
  });

  describe('getQuestionSetById', () => {
    it('returns the set with the creator and editor names', async () => {
      const set = await seed({ lastModifiedBy: BOB });

      const result = await call('getQuestionSetById', { params: { id: String(set._id) } });

      expect(result.status).toBe(200);
      expect(result.body.questionSet).toMatchObject({
        name: 'Set',
        createdBy: { firstName: 'Ann', lastName: 'Lee' },
        lastModifiedBy: { firstName: 'Bob', lastName: 'Ray' },
      });
    });
  });

  describe('getQuestionSetsByCategory', () => {
    it('returns 400 for an unknown category', async () => {
      expect(await call('getQuestionSetsByCategory', { params: { category: 'Nope' } })).toEqual({
        status: 400,
        body: { message: 'Invalid category.' },
      });
    });

    it('returns only active sets in the category, defaults first, then by name', async () => {
      await seed({ name: 'B' });
      await seed({ name: 'A' });
      await seed({ name: 'Z', isDefault: true });
      await seed({ name: 'Retired', isActive: false });
      await seed({ name: 'Other', category: 'Design' });

      const result = await call('getQuestionSetsByCategory', { params: { category: 'General' } });

      expect(result.status).toBe(200);
      expect(namesOf(result)).toEqual(['Z', 'A', 'B']);
      expect(result.body.questionSets[0].createdBy.firstName).toBe('Ann');
    });
  });

  describe('createQuestionSet', () => {
    const valid = { name: 'Intro', category: 'General', questions };

    it.each([
      ['no name', { name: '' }],
      ['an unknown category', { category: 'Nope' }],
      ['no questions field', { questions: undefined }],
      ['an empty question list', { questions: [] }],
    ])('returns 400 with %s', async (_name, change) => {
      const result = await call('createQuestionSet', { body: { ...valid, ...change } });

      expect(result).toEqual({
        status: 400,
        body: { message: 'Name, category, and at least one question are required.' },
      });
      expect(await QuestionSet.countDocuments()).toBe(0);
    });

    it('saves the set as the requestor, for the General role and not default', async () => {
      const result = await call('createQuestionSet', { body: { ...valid, description: 'Hi' } });

      expect(result.status).toBe(201);
      expect(result.body.message).toBe('Question set created successfully');
      const stored = await QuestionSet.findById(result.body.questionSet._id);
      expect(stored).toMatchObject({
        name: 'Intro',
        description: 'Hi',
        category: 'General',
        targetRole: 'General',
        isDefault: false,
        isActive: true,
      });
      expect(stored.questions[0].questionText).toBe('Why this role?');
      expect(String(stored.createdBy)).toBe(String(ANN));
      expect(String(stored.lastModifiedBy)).toBe(String(ANN));
    });

    it('keeps the given target role', async () => {
      const result = await call('createQuestionSet', { body: { ...valid, targetRole: ' Chef ' } });

      expect(result.body.questionSet.targetRole).toBe('Chef');
    });

    it('replaces the default in its own category only', async () => {
      await seed({ name: 'Old default', isDefault: true });
      await seed({ name: 'Design default', category: 'Design', isDefault: true });

      await call('createQuestionSet', { body: { ...valid, isDefault: true } });

      expect(await defaultsIn('General')).toEqual(['Intro']);
      expect(await defaultsIn('Design')).toEqual(['Design default']);
    });

    // Known problem: the old default is cleared before the new set is validated.
    it('leaves the category without a default when the new default fails to save', async () => {
      await seed({ name: 'Old default', isDefault: true });
      const bad = [{ questionText: 'x', questionType: 'nope' }];

      const result = await call('createQuestionSet', {
        body: { ...valid, questions: bad, isDefault: true },
      });

      expect(result.status).toBe(500);
      expect(result.body.message).toBe('Error creating question set');
      expect(await defaultsIn('General')).toEqual([]);
    });

    // Known problem: Mongoose 5 needs execPopulate() to populate a document.
    it('returns the creator as an id, not a name', async () => {
      const result = await call('createQuestionSet', { body: valid });

      expect(result.body.questionSet.createdBy).toBe(String(ANN));
    });
  });

  describe('updateQuestionSet', () => {
    const update = (set, body) =>
      call('updateQuestionSet', { params: { id: String(set._id) }, body });

    it('updates every field that is sent and records the editor', async () => {
      const set = await seed({ createdBy: BOB, lastModifiedBy: BOB });
      const newQuestions = [{ questionText: 'Start date?', questionType: 'date' }];

      const result = await update(set, {
        name: 'Renamed',
        description: 'New text',
        category: 'Design',
        targetRole: 'Chef',
        questions: newQuestions,
        isActive: false,
      });

      expect(result.status).toBe(200);
      expect(result.body.message).toBe('Question set updated successfully');
      const stored = await QuestionSet.findById(set._id);
      expect(stored).toMatchObject({
        name: 'Renamed',
        description: 'New text',
        category: 'Design',
        targetRole: 'Chef',
        isActive: false,
      });
      expect(stored.questions).toHaveLength(1);
      expect(stored.questions[0].questionText).toBe('Start date?');
      expect(String(stored.createdBy)).toBe(String(BOB));
      expect(String(stored.lastModifiedBy)).toBe(String(ANN));
    });

    it('leaves fields alone when they are not sent', async () => {
      const set = await seed({ description: 'Keep', targetRole: 'Chef', isDefault: true });

      await update(set, {});

      const stored = await QuestionSet.findById(set._id);
      expect(stored).toMatchObject({
        name: 'Set',
        description: 'Keep',
        category: 'General',
        targetRole: 'Chef',
        isDefault: true,
        isActive: true,
      });
      expect(stored.questions).toHaveLength(1);
    });

    it('keeps the old target role when the new one is blank', async () => {
      const set = await seed({ targetRole: 'Chef' });

      const result = await update(set, { targetRole: '  ' });

      expect(result.body.questionSet.targetRole).toBe('Chef');
    });

    it('returns 400 and saves nothing for an unknown category', async () => {
      const set = await seed();

      const result = await update(set, { category: 'Nope', name: 'Renamed' });

      expect(result).toEqual({ status: 400, body: { message: 'Invalid category.' } });
      expect((await QuestionSet.findById(set._id)).name).toBe('Set');
    });

    it('replaces the old default when a set becomes the default', async () => {
      await seed({ name: 'Old default', isDefault: true });
      const set = await seed({ name: 'Next' });

      await update(set, { isDefault: true });

      expect(await defaultsIn('General')).toEqual(['Next']);
    });

    it('replaces the default of the new category when a default set moves there', async () => {
      await seed({ name: 'Design default', category: 'Design', isDefault: true });
      const set = await seed({ name: 'Moving', isDefault: true });

      await update(set, { category: 'Design', isDefault: true });

      expect(await defaultsIn('Design')).toEqual(['Moving']);
      expect(await defaultsIn('General')).toEqual([]);
    });

    it('does not touch other sets when the set is already the default', async () => {
      const set = await seed({ isDefault: true });
      const updateMany = jest.spyOn(mongoose.Query.prototype, 'updateMany');

      await update(set, { isDefault: true });

      expect(updateMany).not.toHaveBeenCalled();
      expect(await defaultsIn('General')).toEqual(['Set']);
    });

    it('can turn the default off', async () => {
      const set = await seed({ isDefault: true });

      await update(set, { isDefault: false });

      expect(await defaultsIn('General')).toEqual([]);
    });

    // Known problem: other defaults are only cleared when isDefault is sent as true.
    it.each([
      [
        'a default set moves in without isDefault',
        { category: 'Design', isDefault: true },
        { category: 'General' },
      ],
      ['isDefault is sent as text', {}, { isDefault: 'true' }],
    ])('leaves two defaults in a category when %s', async (_name, fields, body) => {
      await seed({ name: 'First', isDefault: true });
      const set = await seed({ name: 'Second', ...fields });

      const result = await update(set, body);

      expect(result.status).toBe(200);
      expect(await defaultsIn('General')).toEqual(['First', 'Second']);
    });

    // Known problem: create needs at least one question, but update does not check.
    it('accepts an empty question list', async () => {
      const set = await seed();

      const result = await update(set, { questions: [] });

      expect(result.status).toBe(200);
      expect(result.body.questionSet.questions).toEqual([]);
    });

    it('returns 500 when the new values fail validation', async () => {
      const set = await seed();

      const result = await update(set, { name: '' });

      expect(result.status).toBe(500);
      expect(result.body.message).toBe('Error updating question set');
      expect(result.body.error).toMatch(/name/);
    });
  });

  describe('deleteQuestionSet', () => {
    it('deletes only the requested set', async () => {
      const set = await seed({ name: 'Remove' });
      await seed({ name: 'Keep' });

      const result = await call('deleteQuestionSet', { params: { id: String(set._id) } });

      expect(result).toEqual({
        status: 200,
        body: { message: 'Question set deleted successfully' },
      });
      expect((await QuestionSet.find()).map(({ name }) => name)).toEqual(['Keep']);
    });

    it('returns 400 and keeps the set while forms are using it', async () => {
      const set = await seed();
      const uses = { questionSets: [{ questionSetId: set._id }] };
      const usesAnother = { questionSets: [{ questionSetId: new mongoose.Types.ObjectId() }] };
      await JobForm.collection.insertMany([uses, { ...uses }, usesAnother]);

      const result = await call('deleteQuestionSet', { params: { id: String(set._id) } });

      expect(result).toEqual({
        status: 400,
        body: {
          message: 'Cannot delete question set. It is currently being used by one or more forms.',
          formsCount: 2,
        },
      });
      expect(await QuestionSet.countDocuments()).toBe(1);
    });
  });

  describe('cloneQuestionSet', () => {
    it('copies the set as the requestor, never as a default', async () => {
      const set = await seed({
        description: 'Text',
        category: 'Design',
        targetRole: 'Chef',
        isDefault: true,
        createdBy: BOB,
      });

      const result = await call('cloneQuestionSet', { params: { id: String(set._id) } });

      expect(result.status).toBe(201);
      expect(result.body.message).toBe('Question set cloned successfully');
      const clone = await QuestionSet.findById(result.body.questionSet._id);
      expect(String(clone._id)).not.toBe(String(set._id));
      expect(clone).toMatchObject({
        name: 'Set (Copy)',
        description: 'Text',
        category: 'Design',
        targetRole: 'Chef',
        isDefault: false,
      });
      expect(clone.questions[0].questionText).toBe('Why this role?');
      expect(String(clone.createdBy)).toBe(String(ANN));
      expect(await defaultsIn('Design')).toEqual(['Set']);
    });

    it('uses the new name when one is given', async () => {
      const set = await seed();

      const result = await call('cloneQuestionSet', {
        params: { id: String(set._id) },
        body: { newName: 'My copy' },
      });

      expect(result.body.questionSet.name).toBe('My copy');
    });

    // Known problem: the questions are copied together with their _id values.
    it('gives the copied questions the same ids as the originals', async () => {
      const set = await seed();

      const result = await call('cloneQuestionSet', { params: { id: String(set._id) } });

      expect(result.body.questionSet.questions[0]._id).toBe(String(set.questions[0]._id));
    });
  });

  describe('unexpected errors', () => {
    it.each([
      ['getAllQuestionSets', 'find', 'Error fetching question sets'],
      ['getQuestionSetsByCategory', 'find', 'Error fetching question sets'],
      ['getQuestionSetById', 'findById', 'Error fetching question set'],
      ['updateQuestionSet', 'findById', 'Error updating question set'],
      ['deleteQuestionSet', 'findById', 'Error deleting question set'],
      ['cloneQuestionSet', 'findById', 'Error cloning question set'],
    ])('%s returns 500 and logs when the database fails', async (handler, method, message) => {
      jest.spyOn(QuestionSet, method).mockImplementation(() => {
        throw new Error('db down');
      });

      const result = await call(handler, { params: { id: MISSING_ID, category: 'General' } });

      expect(result).toEqual({ status: 500, body: { message, error: 'db down' } });
      expect(console.error).toHaveBeenCalled();
    });
  });
});
