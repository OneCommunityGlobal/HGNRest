jest.mock('../../utilities/permissions', () => ({ hasPermission: jest.fn() }));

const WeeklySummariesFilter = require('../../models/weeklySummariesFilter');
const UserProfile = require('../../models/userProfile');
const { hasPermission } = require('../../utilities/permissions');
const weeklySummariesFilterController = require('../weeklySummariesFilterController');

const FILTER_ID = '507f1f77bcf86cd799439011';
const NO_PERMISSION = { error: 'You do not have permission to perform this action.' };

const makeRes = () => {
  const res = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

const owner = { requestorId: 'u1', role: 'Owner' };
const admin = { requestorId: 'u2', role: 'Administrator' };
const volunteer = { requestorId: 'u3', role: 'Volunteer' };

// A filter document as the controller sees it: plain arrays plus a save() spy.
const filterDoc = (fields) => ({
  selectedCodes: [],
  selectedExtraMembers: [],
  save: jest.fn().mockResolvedValue(),
  ...fields,
});

describe('weeklySummariesFilterController', () => {
  let controller;
  let res;
  let consoleError;

  beforeEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
    hasPermission.mockResolvedValue(false);
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    controller = weeklySummariesFilterController();
    res = makeRes();
  });

  describe('getFilters', () => {
    it('returns all filters sorted by name, newest name first', async () => {
      const filters = [{ filterName: 'B' }, { filterName: 'A' }];
      const sort = jest.fn().mockResolvedValue(filters);
      const find = jest.spyOn(WeeklySummariesFilter, 'find').mockReturnValue({ sort });

      await controller.getFilters({}, res);

      expect(find).toHaveBeenCalledWith();
      expect(sort).toHaveBeenCalledWith({ filterName: -1 });
      expect(res.json).toHaveBeenCalledWith(filters);
      expect(res.status).not.toHaveBeenCalled();
    });

    it('returns 500 when the query fails', async () => {
      const sort = jest.fn().mockRejectedValue(new Error('db down'));
      jest.spyOn(WeeklySummariesFilter, 'find').mockReturnValue({ sort });

      await controller.getFilters({}, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'db down' });
    });
  });

  describe('permission check (shared by create, replace, update and delete)', () => {
    const protectedCalls = [
      ['createFilter', { body: { filterName: 'abc' } }],
      ['replaceFilter', { params: { id: FILTER_ID }, body: { filterName: 'abc' } }],
      ['updateFilter', { params: { id: FILTER_ID }, body: { filterName: 'abc' } }],
      ['deleteFilter', { params: { id: FILTER_ID }, body: {} }],
    ];

    it.each(protectedCalls)('%s returns 401 when there is no requestor', async (name, req) => {
      await controller[name](req, res);

      expect(hasPermission).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith(NO_PERMISSION);
    });

    it.each(protectedCalls)(
      '%s returns 401 for a user without manageSummariesFilters',
      async (name, req) => {
        const save = jest.spyOn(WeeklySummariesFilter.prototype, 'save');
        const update = jest.spyOn(WeeklySummariesFilter, 'findByIdAndUpdate');
        const remove = jest.spyOn(WeeklySummariesFilter, 'findByIdAndDelete');

        await controller[name]({ ...req, body: { ...req.body, requestor: volunteer } }, res);

        expect(hasPermission).toHaveBeenCalledWith(volunteer, 'manageSummariesFilters');
        expect(save).not.toHaveBeenCalled();
        expect(update).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.json).toHaveBeenCalledWith(NO_PERMISSION);
      },
    );

    it('lets Owners in without checking permissions', async () => {
      jest.spyOn(WeeklySummariesFilter, 'findByIdAndDelete').mockResolvedValue({ _id: FILTER_ID });

      await controller.deleteFilter({ params: { id: FILTER_ID }, body: { requestor: owner } }, res);

      expect(hasPermission).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith({ message: 'Filter deleted successfully' });
    });

    it('lets Administrators in without checking permissions', async () => {
      jest.spyOn(WeeklySummariesFilter, 'findByIdAndDelete').mockResolvedValue({ _id: FILTER_ID });

      await controller.deleteFilter({ params: { id: FILTER_ID }, body: { requestor: admin } }, res);

      expect(hasPermission).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith({ message: 'Filter deleted successfully' });
    });

    it('lets in other roles that have manageSummariesFilters', async () => {
      hasPermission.mockResolvedValue(true);
      jest.spyOn(WeeklySummariesFilter, 'findByIdAndDelete').mockResolvedValue({ _id: FILTER_ID });

      await controller.deleteFilter(
        { params: { id: FILTER_ID }, body: { requestor: volunteer } },
        res,
      );

      expect(hasPermission).toHaveBeenCalledWith(volunteer, 'manageSummariesFilters');
      expect(res.json).toHaveBeenCalledWith({ message: 'Filter deleted successfully' });
    });
  });

  describe('createFilter', () => {
    it('saves a new filter and returns 201', async () => {
      const save = jest
        .spyOn(WeeklySummariesFilter.prototype, 'save')
        .mockImplementation(function saved() {
          return Promise.resolve(this);
        });

      await controller.createFilter(
        { body: { requestor: owner, filterName: 'Team A', selectedCodes: ['A1'] } },
        res,
      );

      expect(save).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(201);
      const saved = res.json.mock.calls[0][0];
      expect(saved.filterName).toBe('Team A');
      expect([...saved.selectedCodes]).toEqual(['A1']);
      // the requestor added by the auth middleware is not stored on the filter
      expect(saved.requestor).toBeUndefined();
    });

    it('accepts a name of exactly 7 characters', async () => {
      jest.spyOn(WeeklySummariesFilter.prototype, 'save').mockImplementation(function saved() {
        return Promise.resolve(this);
      });

      await controller.createFilter({ body: { requestor: owner, filterName: '1234567' } }, res);

      expect(res.status).toHaveBeenCalledWith(201);
    });

    it('returns 400 when the name is missing', async () => {
      const save = jest.spyOn(WeeklySummariesFilter.prototype, 'save');

      await controller.createFilter({ body: { requestor: owner } }, res);

      expect(save).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'Filter name is required' });
    });

    it('returns 400 when the name is longer than 7 characters', async () => {
      const save = jest.spyOn(WeeklySummariesFilter.prototype, 'save');

      await controller.createFilter({ body: { requestor: owner, filterName: '12345678' } }, res);

      expect(save).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Filter name must not exceed 7 characters',
      });
    });

    it('returns 400 with the error message when saving fails', async () => {
      jest
        .spyOn(WeeklySummariesFilter.prototype, 'save')
        .mockRejectedValue(new Error('validation failed'));

      await controller.createFilter({ body: { requestor: owner, filterName: 'abc' } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'validation failed' });
    });

    it('returns 400 when the permission lookup fails', async () => {
      hasPermission.mockRejectedValue(new Error('roles unavailable'));

      await controller.createFilter({ body: { requestor: volunteer, filterName: 'abc' } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'roles unavailable' });
    });
  });

  describe('getFilterById', () => {
    it('returns the filter', async () => {
      const filter = { _id: FILTER_ID, filterName: 'abc' };
      const findById = jest.spyOn(WeeklySummariesFilter, 'findById').mockResolvedValue(filter);

      await controller.getFilterById({ params: { id: FILTER_ID } }, res);

      expect(findById).toHaveBeenCalledWith(FILTER_ID);
      expect(res.json).toHaveBeenCalledWith(filter);
    });

    it('returns 404 when the filter does not exist', async () => {
      jest.spyOn(WeeklySummariesFilter, 'findById').mockResolvedValue(null);

      await controller.getFilterById({ params: { id: FILTER_ID } }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Filter not found' });
    });

    it('returns 500 when the lookup fails', async () => {
      jest.spyOn(WeeklySummariesFilter, 'findById').mockRejectedValue(new Error('Cast error'));

      await controller.getFilterById({ params: { id: 'bad-id' } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'Cast error' });
    });
  });

  describe('replaceFilter', () => {
    const req = (body = { filterName: 'new' }) => ({
      params: { id: FILTER_ID },
      body: { requestor: owner, ...body },
    });

    it('replaces the filter with validators on and returns the new version', async () => {
      const updated = { _id: FILTER_ID, filterName: 'new' };
      const update = jest
        .spyOn(WeeklySummariesFilter, 'findByIdAndUpdate')
        .mockResolvedValue(updated);

      await controller.replaceFilter(req(), res);

      expect(update).toHaveBeenCalledWith(
        FILTER_ID,
        { requestor: owner, filterName: 'new' },
        { new: true, runValidators: true },
      );
      expect(res.json).toHaveBeenCalledWith(updated);
    });

    it('returns 404 when the filter does not exist', async () => {
      jest.spyOn(WeeklySummariesFilter, 'findByIdAndUpdate').mockResolvedValue(null);

      await controller.replaceFilter(req(), res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Filter not found' });
    });

    it('returns 400 when the update fails', async () => {
      jest
        .spyOn(WeeklySummariesFilter, 'findByIdAndUpdate')
        .mockRejectedValue(new Error('Cast to Boolean failed'));

      await controller.replaceFilter(req({ selectedTrophies: 'maybe' }), res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'Cast to Boolean failed' });
    });
  });

  describe('updateFilter', () => {
    const req = (body = { selectedCodes: ['B2'] }) => ({
      params: { id: FILTER_ID },
      body: { requestor: owner, ...body },
    });

    it('updates only the given fields with $set', async () => {
      const updated = { _id: FILTER_ID, selectedCodes: ['B2'] };
      const update = jest
        .spyOn(WeeklySummariesFilter, 'findByIdAndUpdate')
        .mockResolvedValue(updated);

      await controller.updateFilter(req(), res);

      expect(update).toHaveBeenCalledWith(
        FILTER_ID,
        { $set: { requestor: owner, selectedCodes: ['B2'] } },
        { new: true, runValidators: true },
      );
      expect(res.json).toHaveBeenCalledWith(updated);
    });

    it('returns 404 when the filter does not exist', async () => {
      jest.spyOn(WeeklySummariesFilter, 'findByIdAndUpdate').mockResolvedValue(null);

      await controller.updateFilter(req(), res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Filter not found' });
    });

    it('returns 400 when the update fails', async () => {
      jest
        .spyOn(WeeklySummariesFilter, 'findByIdAndUpdate')
        .mockRejectedValue(new Error('update failed'));

      await controller.updateFilter(req(), res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'update failed' });
    });
  });

  describe('deleteFilter', () => {
    const req = { params: { id: FILTER_ID }, body: { requestor: owner } };

    it('deletes the filter', async () => {
      const remove = jest
        .spyOn(WeeklySummariesFilter, 'findByIdAndDelete')
        .mockResolvedValue({ _id: FILTER_ID });

      await controller.deleteFilter(req, res);

      expect(remove).toHaveBeenCalledWith(FILTER_ID);
      expect(res.json).toHaveBeenCalledWith({ message: 'Filter deleted successfully' });
    });

    it('returns 404 when the filter does not exist', async () => {
      jest.spyOn(WeeklySummariesFilter, 'findByIdAndDelete').mockResolvedValue(null);

      await controller.deleteFilter(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Filter not found' });
    });

    it('returns 500 when the delete fails', async () => {
      jest
        .spyOn(WeeklySummariesFilter, 'findByIdAndDelete')
        .mockRejectedValue(new Error('db down'));

      await controller.deleteFilter(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'db down' });
    });
  });

  describe('updateFilterWithIndividualCodeChange', () => {
    const body = { oldTeamCode: 'A1', newTeamCode: 'B2', userId: 'user-7' };

    it.each(['oldTeamCode', 'newTeamCode', 'userId'])(
      'returns 400 when %s is missing',
      async (field) => {
        const find = jest.spyOn(WeeklySummariesFilter, 'find');

        await controller.updateFilterWithIndividualCodeChange(
          { body: { ...body, [field]: undefined } },
          res,
        );

        expect(find).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({ error: 'Missing required fields' });
      },
    );

    it('removes the user from extra members in filters that already include the new team', async () => {
      const first = filterDoc({ selectedExtraMembers: ['user-7', 'user-8'] });
      const second = filterDoc({ selectedExtraMembers: ['user-9', 'user-7'] });
      const find = jest.spyOn(WeeklySummariesFilter, 'find').mockResolvedValue([first, second]);

      await controller.updateFilterWithIndividualCodeChange({ body }, res);

      expect(find).toHaveBeenCalledWith({ selectedExtraMembers: 'user-7', selectedCodes: 'B2' });
      expect(first.selectedExtraMembers).toEqual(['user-8']);
      expect(second.selectedExtraMembers).toEqual(['user-9']);
      expect(first.save).toHaveBeenCalled();
      expect(second.save).toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith({
        message: 'Filters updated successfully',
        updatedCount: 2,
      });
    });

    it('reports 0 updates when no filter matches', async () => {
      jest.spyOn(WeeklySummariesFilter, 'find').mockResolvedValue([]);

      await controller.updateFilterWithIndividualCodeChange({ body }, res);

      expect(res.json).toHaveBeenCalledWith({
        message: 'Filters updated successfully',
        updatedCount: 0,
      });
    });

    it('returns 500 and logs when a save fails', async () => {
      const error = new Error('save failed');
      const doc = filterDoc({ selectedExtraMembers: ['user-7'] });
      doc.save.mockRejectedValue(error);
      jest.spyOn(WeeklySummariesFilter, 'find').mockResolvedValue([doc]);

      await controller.updateFilterWithIndividualCodeChange({ body }, res);

      expect(consoleError).toHaveBeenCalledWith('Update failed:', error);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'Update failed', details: 'save failed' });
    });
  });

  describe('updateFiltersWithReplacedTeamCode', () => {
    it.each([
      ['oldTeamCodes', { newTeamCode: 'NEW' }],
      ['newTeamCode', { oldTeamCodes: ['OLD'] }],
    ])('returns 400 when %s is missing', async (_field, body) => {
      const find = jest.spyOn(UserProfile, 'find');

      await controller.updateFiltersWithReplacedTeamCode({ body }, res);

      expect(find).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'Missing required fields' });
    });

    it('replaces old team codes with the new one and drops members of those teams', async () => {
      const userFind = jest
        .spyOn(UserProfile, 'find')
        .mockResolvedValue([{ _id: { toString: () => 'm1' } }, { _id: { toString: () => 'm2' } }]);
      const filter = filterDoc({
        selectedCodes: ['OLD1', 'KEEP', 'OLD2'],
        selectedExtraMembers: ['m1', 'm3', 'm2'],
      });
      const filterFind = jest.spyOn(WeeklySummariesFilter, 'find').mockResolvedValue([filter]);

      await controller.updateFiltersWithReplacedTeamCode(
        { body: { oldTeamCodes: [' OLD1 ', 'OLD2'], newTeamCode: 'NEW' } },
        res,
      );

      const codes = ['OLD1', 'OLD2', 'NEW'];
      expect(userFind).toHaveBeenCalledWith({ teamCode: { $in: codes } }, { _id: 1 });
      expect(filterFind).toHaveBeenCalledWith({ selectedCodes: { $in: codes } });
      expect(filter.selectedCodes).toEqual(['KEEP', 'NEW']);
      expect(filter.selectedExtraMembers).toEqual(['m3']);
      expect(filter.save).toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith({
        message: 'Filters updated successfully',
        updatedCount: 1,
      });
    });

    it('keeps a single copy of the new team code when a filter already has it', async () => {
      jest.spyOn(UserProfile, 'find').mockResolvedValue([]);
      const filter = filterDoc({ selectedCodes: ['NEW', 'OLD'], selectedExtraMembers: ['m9'] });
      jest.spyOn(WeeklySummariesFilter, 'find').mockResolvedValue([filter]);

      await controller.updateFiltersWithReplacedTeamCode(
        { body: { oldTeamCodes: ['OLD'], newTeamCode: 'NEW' } },
        res,
      );

      expect(filter.selectedCodes).toEqual(['NEW']);
      expect(filter.selectedExtraMembers).toEqual(['m9']);
    });

    it('trims the old codes but saves the new code exactly as sent', async () => {
      jest.spyOn(UserProfile, 'find').mockResolvedValue([]);
      const plain = filterDoc({ selectedCodes: ['NEW'] });
      const padded = filterDoc({ selectedCodes: ['OLD', ' NEW '] });
      jest.spyOn(WeeklySummariesFilter, 'find').mockResolvedValue([plain, padded]);

      await controller.updateFiltersWithReplacedTeamCode(
        { body: { oldTeamCodes: ['OLD'], newTeamCode: ' NEW ' } },
        res,
      );

      // "NEW" is matched as an old code and replaced by the untrimmed " NEW "
      expect(plain.selectedCodes).toEqual([' NEW ']);
      // a filter that already has " NEW " is not given a second copy
      expect(padded.selectedCodes).toEqual([' NEW ']);
    });

    it('returns 500 and logs when the user lookup fails', async () => {
      const error = new Error('db down');
      jest.spyOn(UserProfile, 'find').mockRejectedValue(error);
      const filterFind = jest.spyOn(WeeklySummariesFilter, 'find');

      await controller.updateFiltersWithReplacedTeamCode(
        { body: { oldTeamCodes: ['OLD'], newTeamCode: 'NEW' } },
        res,
      );

      expect(filterFind).not.toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalledWith('Update failed:', error);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'Update failed', details: 'db down' });
    });

    it('throws without answering when oldTeamCodes is not a list', async () => {
      // The .map() runs before the try block, so Express 4 never sends a response.
      await expect(
        controller.updateFiltersWithReplacedTeamCode(
          { body: { oldTeamCodes: 'OLD', newTeamCode: 'NEW' } },
          res,
        ),
      ).rejects.toThrow(TypeError);
      expect(res.status).not.toHaveBeenCalled();
      expect(res.json).not.toHaveBeenCalled();
    });
  });
});
