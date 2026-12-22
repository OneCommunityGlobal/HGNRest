const mongoose = require('mongoose');
const SavedFilter = require('../../models/savedFilter');
const savedFilterController = require('../savedFilterController');

const NOW = 1765000000000;

const makeResponse = () => ({
  status: jest.fn().mockReturnThis(),
  send: jest.fn().mockReturnThis(),
});

const id = () => new mongoose.Types.ObjectId().toString();

const owner = () => ({ requestorId: id(), role: 'Owner' });
const admin = () => ({ requestorId: id(), role: 'Administrator' });
const volunteer = () => ({ requestorId: id(), role: 'Volunteer' });

// A mongoose-like query: it can be awaited directly or chained with .populate()/.sort().
const query = (result) => {
  const settle = () => (result instanceof Error ? Promise.reject(result) : Promise.resolve(result));
  const q = {
    populate: jest.fn(() => q),
    sort: jest.fn(() => settle()),
    then: (onFulfilled, onRejected) => settle().then(onFulfilled, onRejected),
  };
  return q;
};

// A saved filter document with its own save(), as returned by find()
const filterDoc = (selectedCodes) => {
  const doc = { _id: id(), filterConfig: { selectedCodes }, updatedAt: 0 };
  doc.save = jest.fn().mockResolvedValue(doc);
  return doc;
};

const duplicateKeyError = () => Object.assign(new Error('E11000 duplicate key'), { code: 11000 });

describe('savedFilterController', () => {
  let controller;

  beforeEach(() => {
    jest.restoreAllMocks();
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    jest.spyOn(SavedFilter, 'find');
    jest.spyOn(SavedFilter, 'findOne');
    jest.spyOn(SavedFilter, 'findById');
    jest.spyOn(SavedFilter, 'findByIdAndUpdate');
    jest.spyOn(SavedFilter, 'findByIdAndDelete');
    jest.spyOn(SavedFilter.prototype, 'save');
    controller = savedFilterController();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('getAllSavedFilters', () => {
    it.each([
      ['a Volunteer', volunteer()],
      ['a requestor with no role', { requestorId: id() }],
      ['no requestor at all', undefined],
    ])('returns 403 and reads nothing for %s', async (_label, requestor) => {
      const res = makeResponse();

      await controller.getAllSavedFilters({ body: { requestor } }, res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.send).toHaveBeenCalledWith(
        expect.stringContaining('Only Owners and Administrators can access saved filters'),
      );
      expect(SavedFilter.find).not.toHaveBeenCalled();
    });

    it.each([
      ['an Owner', owner()],
      ['an Administrator', admin()],
    ])(
      'returns every filter, newest first, with the creator name, for %s',
      async (_label, requestor) => {
        const filters = [{ name: 'Team A' }, { name: 'Team B' }];
        const q = query(filters);
        SavedFilter.find.mockReturnValue(q);
        const res = makeResponse();

        await controller.getAllSavedFilters({ body: { requestor } }, res);

        expect(SavedFilter.find).toHaveBeenCalledWith({});
        expect(q.populate).toHaveBeenCalledWith('createdBy', 'firstName lastName');
        expect(q.sort).toHaveBeenCalledWith({ createdAt: -1 });
        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.send).toHaveBeenCalledWith(filters);
      },
    );

    it('returns 500 when the lookup fails', async () => {
      SavedFilter.find.mockReturnValue(query(new Error('db down')));
      const res = makeResponse();

      await controller.getAllSavedFilters({ body: { requestor: owner() } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith('Internal Error: db down');
    });
  });

  describe('createSavedFilter', () => {
    const request = (body) => ({ body: { requestor: owner(), ...body } });

    it('returns 403 and touches nothing for a non-admin', async () => {
      const res = makeResponse();

      await controller.createSavedFilter(
        { body: { requestor: volunteer(), name: 'Team', filterConfig: {} } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.send).toHaveBeenCalledWith(
        expect.stringContaining('Only Owners and Administrators can create saved filters'),
      );
      expect(SavedFilter.findOne).not.toHaveBeenCalled();
      expect(SavedFilter.prototype.save).not.toHaveBeenCalled();
    });

    it.each([
      ['missing', undefined],
      ['empty', ''],
      ['longer than 7 characters', 'Eight888'],
    ])('returns 400 when the name is %s', async (_label, name) => {
      const res = makeResponse();

      await controller.createSavedFilter(request({ name, filterConfig: {} }), res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('Filter name must be 7 characters or less.');
      expect(SavedFilter.findOne).not.toHaveBeenCalled();
    });

    it('returns 400 when a filter with the same name already exists', async () => {
      SavedFilter.findOne.mockResolvedValue({ _id: id(), name: 'Team' });
      const res = makeResponse();

      await controller.createSavedFilter(request({ name: '  Team  ', filterConfig: {} }), res);

      expect(SavedFilter.findOne).toHaveBeenCalledWith({ name: 'Team' });
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('Filter name already exists.');
      expect(SavedFilter.prototype.save).not.toHaveBeenCalled();
    });

    it('saves the trimmed name, the config and the creator, then returns the populated filter', async () => {
      const requestor = owner();
      const filterConfig = { selectedCodes: ['A1', 'B2'] };
      let savedDoc;
      SavedFilter.findOne.mockResolvedValue(null);
      SavedFilter.prototype.save.mockImplementation(function save() {
        savedDoc = this;
        return Promise.resolve(this);
      });
      const populated = { name: 'Seven77', createdBy: { firstName: 'Ana', lastName: 'Lee' } };
      const q = query(populated);
      SavedFilter.findById.mockReturnValue(q);
      const res = makeResponse();

      // seven characters once the spaces are trimmed is the longest allowed name
      await controller.createSavedFilter(
        { body: { requestor, name: '  Seven77  ', filterConfig } },
        res,
      );

      expect(savedDoc.name).toBe('Seven77');
      expect([...savedDoc.filterConfig.selectedCodes]).toEqual(['A1', 'B2']);
      expect(savedDoc.createdBy.toString()).toBe(requestor.requestorId);
      expect(SavedFilter.findById).toHaveBeenCalledWith(savedDoc._id);
      expect(q.populate).toHaveBeenCalledWith('createdBy', 'firstName lastName');
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.send).toHaveBeenCalledWith(populated);
    });

    it('returns 400 when two requests race and the database rejects the duplicate name', async () => {
      SavedFilter.findOne.mockResolvedValue(null);
      SavedFilter.prototype.save.mockRejectedValue(duplicateKeyError());
      const res = makeResponse();

      await controller.createSavedFilter(request({ name: 'Team', filterConfig: {} }), res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('Filter name already exists.');
    });

    it('returns 500 for any other error', async () => {
      SavedFilter.findOne.mockRejectedValue(new Error('db down'));
      const res = makeResponse();

      await controller.createSavedFilter(request({ name: 'Team', filterConfig: {} }), res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith('Internal Error: db down');
    });
  });

  describe('deleteSavedFilter', () => {
    const request = (filterId, requestor = owner()) => ({
      body: { requestor },
      params: { filterId },
    });

    it('returns 403 and touches nothing for a non-admin', async () => {
      const res = makeResponse();

      await controller.deleteSavedFilter(request(id(), volunteer()), res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.send).toHaveBeenCalledWith(
        expect.stringContaining('Only Owners and Administrators can delete saved filters'),
      );
      expect(SavedFilter.findById).not.toHaveBeenCalled();
      expect(SavedFilter.findByIdAndDelete).not.toHaveBeenCalled();
    });

    it('returns 400 for an id that is not a valid ObjectId', async () => {
      const res = makeResponse();

      await controller.deleteSavedFilter(request('not-an-id'), res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('Invalid filter ID.');
      expect(SavedFilter.findById).not.toHaveBeenCalled();
    });

    it('returns 404 when the filter does not exist', async () => {
      SavedFilter.findById.mockResolvedValue(null);
      const res = makeResponse();

      await controller.deleteSavedFilter(request(id()), res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.send).toHaveBeenCalledWith('Filter not found.');
      expect(SavedFilter.findByIdAndDelete).not.toHaveBeenCalled();
    });

    it('deletes the filter and returns 200', async () => {
      const filterId = id();
      SavedFilter.findById.mockResolvedValue({ _id: filterId, name: 'Team' });
      SavedFilter.findByIdAndDelete.mockResolvedValue({ _id: filterId });
      const res = makeResponse();

      await controller.deleteSavedFilter(request(filterId, admin()), res);

      expect(SavedFilter.findByIdAndDelete).toHaveBeenCalledWith(filterId);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith('Filter deleted successfully.');
    });

    it('returns 500 when the delete fails', async () => {
      SavedFilter.findById.mockResolvedValue({ name: 'Team' });
      SavedFilter.findByIdAndDelete.mockRejectedValue(new Error('db down'));
      const res = makeResponse();

      await controller.deleteSavedFilter(request(id()), res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith('Internal Error: db down');
    });
  });

  describe('updateSavedFilter', () => {
    const request = (filterId, body = {}, requestor = owner()) => ({
      body: { requestor, ...body },
      params: { filterId },
    });

    const mockUpdate = (result) => {
      const q = query(result);
      SavedFilter.findByIdAndUpdate.mockReturnValue(q);
      return q;
    };

    it('returns 403 and touches nothing for a non-admin', async () => {
      const res = makeResponse();

      await controller.updateSavedFilter(request(id(), { name: 'New' }, volunteer()), res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.send).toHaveBeenCalledWith(
        expect.stringContaining('Only Owners and Administrators can update saved filters'),
      );
      expect(SavedFilter.findById).not.toHaveBeenCalled();
    });

    it('returns 400 for an id that is not a valid ObjectId', async () => {
      const res = makeResponse();

      await controller.updateSavedFilter(request('bad-id', { name: 'New' }), res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('Invalid filter ID.');
      expect(SavedFilter.findById).not.toHaveBeenCalled();
    });

    it('returns 404 when the filter does not exist', async () => {
      SavedFilter.findById.mockResolvedValue(null);
      const res = makeResponse();

      await controller.updateSavedFilter(request(id(), { name: 'New' }), res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.send).toHaveBeenCalledWith('Filter not found.');
      expect(SavedFilter.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('returns 400 when the new name is longer than 7 characters', async () => {
      SavedFilter.findById.mockResolvedValue({ name: 'Old' });
      const res = makeResponse();

      await controller.updateSavedFilter(request(id(), { name: 'TooLong8' }), res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('Filter name must be 7 characters or less.');
      expect(SavedFilter.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('returns 400 when another filter already uses the new name', async () => {
      SavedFilter.findById.mockResolvedValue({ name: 'Old' });
      SavedFilter.findOne.mockResolvedValue({ _id: id(), name: 'Taken' });
      const res = makeResponse();

      await controller.updateSavedFilter(request(id(), { name: ' Taken ' }), res);

      expect(SavedFilter.findOne).toHaveBeenCalledWith({ name: 'Taken' });
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('Filter name already exists.');
      expect(SavedFilter.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('renames the filter, updates the config and returns the populated result', async () => {
      const filterId = id();
      const filterConfig = { selectedCodes: ['C3'] };
      const updated = { name: 'New', filterConfig };
      SavedFilter.findById.mockResolvedValue({ name: 'Old' });
      SavedFilter.findOne.mockResolvedValue(null);
      const q = mockUpdate(updated);
      const res = makeResponse();

      await controller.updateSavedFilter(request(filterId, { name: ' New ', filterConfig }), res);

      expect(SavedFilter.findByIdAndUpdate).toHaveBeenCalledWith(
        filterId,
        { name: 'New', filterConfig, updatedAt: NOW },
        { new: true },
      );
      expect(q.populate).toHaveBeenCalledWith('createdBy', 'firstName lastName');
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(updated);
    });

    it('does not look for duplicates when the name is unchanged', async () => {
      const filterId = id();
      SavedFilter.findById.mockResolvedValue({ name: 'Same' });
      mockUpdate({ name: 'Same' });
      const res = makeResponse();

      await controller.updateSavedFilter(request(filterId, { name: 'Same' }), res);

      expect(SavedFilter.findOne).not.toHaveBeenCalled();
      expect(SavedFilter.findByIdAndUpdate).toHaveBeenCalledWith(
        filterId,
        { name: 'Same', updatedAt: NOW },
        { new: true },
      );
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('updates only the config and the timestamp when no name is sent', async () => {
      const filterId = id();
      const filterConfig = { selectedCodes: ['D4'] };
      SavedFilter.findById.mockResolvedValue({ name: 'Keep' });
      mockUpdate({ name: 'Keep', filterConfig });
      const res = makeResponse();

      await controller.updateSavedFilter(request(filterId, { filterConfig }), res);

      expect(SavedFilter.findOne).not.toHaveBeenCalled();
      expect(SavedFilter.findByIdAndUpdate).toHaveBeenCalledWith(
        filterId,
        { filterConfig, updatedAt: NOW },
        { new: true },
      );
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('returns 400 when the database rejects a duplicate name', async () => {
      SavedFilter.findById.mockResolvedValue({ name: 'Old' });
      SavedFilter.findOne.mockResolvedValue(null);
      SavedFilter.findByIdAndUpdate.mockReturnValue(query(duplicateKeyError()));
      const res = makeResponse();

      await controller.updateSavedFilter(request(id(), { name: 'Raced' }), res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith('Filter name already exists.');
    });

    it('returns 500 for any other error', async () => {
      SavedFilter.findById.mockRejectedValue(new Error('db down'));
      const res = makeResponse();

      await controller.updateSavedFilter(request(id(), { name: 'New' }), res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith('Internal Error: db down');
    });
  });

  describe('updateSavedFiltersForTeamCodeChange', () => {
    it.each([
      ['oldTeamCodes is missing', { newTeamCode: 'N1' }],
      ['oldTeamCodes is not an array', { oldTeamCodes: 'A1', newTeamCode: 'N1' }],
      ['newTeamCode is missing', { oldTeamCodes: ['A1'] }],
    ])('returns 400 when %s', async (_label, body) => {
      const res = makeResponse();

      await controller.updateSavedFiltersForTeamCodeChange({ body }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith(
        'Invalid request: oldTeamCodes array and newTeamCode are required.',
      );
      expect(SavedFilter.find).not.toHaveBeenCalled();
    });

    it('returns 200 with a message when no filter uses the old codes', async () => {
      SavedFilter.find.mockResolvedValue([]);
      const res = makeResponse();

      await controller.updateSavedFiltersForTeamCodeChange(
        { body: { oldTeamCodes: ['A1', 'B2'], newTeamCode: 'N1' } },
        res,
      );

      expect(SavedFilter.find).toHaveBeenCalledWith({
        'filterConfig.selectedCodes': { $in: ['A1', 'B2'] },
      });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith({
        message: 'No saved filters found with the specified team codes.',
      });
    });

    it('replaces the old codes with the new one, removes duplicates and saves each filter', async () => {
      const first = filterDoc(['A1', 'X9', 'B2']);
      const second = filterDoc(['B2', 'N1']);
      SavedFilter.find.mockResolvedValue([first, second]);
      const res = makeResponse();

      await controller.updateSavedFiltersForTeamCodeChange(
        { body: { oldTeamCodes: ['A1', 'B2'], newTeamCode: 'N1' } },
        res,
      );

      expect(first.filterConfig.selectedCodes).toEqual(['N1', 'X9']);
      expect(second.filterConfig.selectedCodes).toEqual(['N1']);
      expect(first.updatedAt).toBe(NOW);
      expect(first.save).toHaveBeenCalledTimes(1);
      expect(second.save).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith({
        message: 'Updated 2 saved filters with new team code.',
        updatedFilters: 2,
      });
    });

    it('returns 500 when a save fails', async () => {
      const doc = filterDoc(['A1']);
      doc.save.mockRejectedValue(new Error('write failed'));
      SavedFilter.find.mockResolvedValue([doc]);
      const res = makeResponse();

      await controller.updateSavedFiltersForTeamCodeChange(
        { body: { oldTeamCodes: ['A1'], newTeamCode: 'N1' } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith('Internal Error: write failed');
    });

    it('returns 500 when the lookup fails', async () => {
      SavedFilter.find.mockRejectedValue(new Error('db down'));
      const res = makeResponse();

      await controller.updateSavedFiltersForTeamCodeChange(
        { body: { oldTeamCodes: ['A1'], newTeamCode: 'N1' } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith('Internal Error: db down');
    });
  });

  describe('updateSavedFiltersForIndividualTeamCodeChange', () => {
    const body = { oldTeamCode: 'A1', newTeamCode: 'N1', userId: id() };

    it.each(['oldTeamCode', 'newTeamCode', 'userId'])(
      'returns 400 when %s is missing',
      async (field) => {
        const res = makeResponse();

        await controller.updateSavedFiltersForIndividualTeamCodeChange(
          { body: { ...body, [field]: undefined } },
          res,
        );

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.send).toHaveBeenCalledWith(
          'Invalid request: oldTeamCode, newTeamCode, and userId are required.',
        );
        expect(SavedFilter.find).not.toHaveBeenCalled();
      },
    );

    it('returns 200 with a message when no filter uses the old code', async () => {
      SavedFilter.find.mockResolvedValue([]);
      const res = makeResponse();

      await controller.updateSavedFiltersForIndividualTeamCodeChange({ body }, res);

      expect(SavedFilter.find).toHaveBeenCalledWith({ 'filterConfig.selectedCodes': 'A1' });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith({
        message: 'No saved filters found with the specified team code.',
      });
    });

    it('adds the new code next to the old one without duplicates and saves each filter', async () => {
      const first = filterDoc(['A1', 'X9']);
      const second = filterDoc(['A1', 'N1']);
      SavedFilter.find.mockResolvedValue([first, second]);
      const res = makeResponse();

      await controller.updateSavedFiltersForIndividualTeamCodeChange({ body }, res);

      expect(first.filterConfig.selectedCodes).toEqual(['A1', 'X9', 'N1']);
      expect(second.filterConfig.selectedCodes).toEqual(['A1', 'N1']);
      expect(second.updatedAt).toBe(NOW);
      expect(first.save).toHaveBeenCalledTimes(1);
      expect(second.save).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith({
        message: 'Updated 2 saved filters with new team code.',
        updatedFilters: 2,
      });
    });

    it('returns 500 when the lookup fails', async () => {
      SavedFilter.find.mockRejectedValue(new Error('db down'));
      const res = makeResponse();

      await controller.updateSavedFiltersForIndividualTeamCodeChange({ body }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith('Internal Error: db down');
    });
  });
});
