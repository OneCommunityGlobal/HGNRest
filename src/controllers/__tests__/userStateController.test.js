const mongoose = require('mongoose');
const UserStateCatalog = require('../../models/userStateCatalog');
const UserStateSelection = require('../../models/userStateSelection');
const {
  listCatalog,
  createCatalog,
  reorderCatalog,
  updateCatalog,
  getCatalogItemUsage,
  getUserSelections,
  setUserSelections,
  getBatchUserSelections,
} = require('../userStateController');

const USER_ID = '507f1f77bcf86cd799439011';
const owner = { requestorId: 'u1', role: 'Owner', permissions: {} };
const admin = { requestorId: 'u2', role: 'Administrator', permissions: {} };
const volunteer = { requestorId: 'u3', role: 'Volunteer', permissions: {} };
const FORBIDDEN = { error: 'Forbidden' };

const makeRes = () => {
  const res = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

// Query chain: .sort() and .lean() return the chain, and awaiting it gives `result`.
const chain = (result) => {
  const q = Promise.resolve(result);
  q.sort = jest.fn(() => q);
  q.lean = jest.fn(() => q);
  return q;
};
const failingChain = (error) => {
  const q = Promise.reject(error);
  q.catch(() => {});
  q.sort = jest.fn(() => q);
  q.lean = jest.fn(() => q);
  return q;
};

const catalog = [
  { key: 'busy-ab12', label: 'Busy', order: 0, isActive: true },
  { key: 'away-cd34', label: 'Away', order: 1, isActive: true },
  { key: 'new-ef56', label: 'New', order: 2, isActive: true },
];

describe('userStateController', () => {
  let res;

  beforeEach(() => {
    jest.restoreAllMocks();
    res = makeRes();
  });

  describe('permission check (create, reorder, update, usage, set selections)', () => {
    const managed = [
      ['createCatalog', createCatalog, { body: { label: 'Busy' } }],
      ['reorderCatalog', reorderCatalog, { body: { orderedKeys: [] } }],
      ['updateCatalog', updateCatalog, { params: { key: 'busy-ab12' }, body: {} }],
      ['getCatalogItemUsage', getCatalogItemUsage, { params: { key: 'busy-ab12' }, body: {} }],
      ['setUserSelections', setUserSelections, { params: { userId: USER_ID }, body: {} }],
    ];

    it.each(managed)('%s returns 403 without a requestor', async (_name, handler, req) => {
      const findOne = jest.spyOn(UserStateCatalog, 'findOne');

      await handler(req, res);

      expect(findOne).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith(FORBIDDEN);
    });

    it.each(managed)('%s returns 403 for a Volunteer', async (_name, handler, req) => {
      await handler({ ...req, body: { ...req.body, requestor: volunteer } }, res);

      expect(res.status).toHaveBeenCalledWith(403);
    });

    it('lets Administrators in', async () => {
      jest.spyOn(UserStateSelection, 'countDocuments').mockResolvedValue(4);

      await getCatalogItemUsage({ params: { key: 'busy-ab12' }, body: { requestor: admin } }, res);

      expect(res.json).toHaveBeenCalledWith({ key: 'busy-ab12', count: 4 });
    });

    it('lets in a requestor whose permissions list includes manage_user_state_indicator', async () => {
      jest.spyOn(UserStateSelection, 'countDocuments').mockResolvedValue(0);
      const requestor = { role: 'Manager', permissions: ['manage_user_state_indicator'] };

      await getCatalogItemUsage({ params: { key: 'busy-ab12' }, body: { requestor } }, res);

      expect(res.status).not.toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith({ key: 'busy-ab12', count: 0 });
    });

    it('still forbids a user granted the permission, because the login token holds permissions as an object', async () => {
      // The auth middleware copies user.permissions, which is
      // { frontPermissions, backPermissions, ... }, not an array.
      const requestor = {
        role: 'Manager',
        permissions: { frontPermissions: ['manage_user_state_indicator'], backPermissions: [] },
      };

      await getCatalogItemUsage({ params: { key: 'busy-ab12' }, body: { requestor } }, res);

      expect(res.status).toHaveBeenCalledWith(403);
    });
  });

  describe('listCatalog', () => {
    it('returns active items sorted by order', async () => {
      const q = chain(catalog);
      const find = jest.spyOn(UserStateCatalog, 'find').mockReturnValue(q);

      await listCatalog({}, res);

      expect(find).toHaveBeenCalledWith({ isActive: true });
      expect(q.sort).toHaveBeenCalledWith({ order: 1 });
      expect(res.json).toHaveBeenCalledWith({ items: catalog });
    });

    it('returns 500 when the query fails', async () => {
      jest.spyOn(UserStateCatalog, 'find').mockReturnValue(failingChain(new Error('db down')));

      await listCatalog({}, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'db error', details: 'db down' });
    });
  });

  describe('createCatalog', () => {
    const req = (body) => ({ body: { requestor: owner, ...body } });

    const mockNoClash = (maxOrderDoc = { order: 4 }) => {
      jest
        .spyOn(UserStateCatalog, 'findOne')
        .mockReturnValueOnce(chain(maxOrderDoc))
        .mockReturnValueOnce(chain(null));
    };

    it.each([undefined, '', 42])('returns 400 when the label is %p', async (label) => {
      await createCatalog(req({ label }), res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'label is required' });
    });

    it('returns 400 when the label is longer than 30 characters', async () => {
      await createCatalog(req({ label: 'x'.repeat(31) }), res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'label must be ≤ 30 chars' });
    });

    it('creates the item after the last one, with a slug key, the chosen color and the emoji', async () => {
      jest.spyOn(Math, 'random').mockReturnValue(0.5);
      const suffix = (0.5).toString(36).slice(2, 6);
      mockNoClash({ order: 4 });
      const create = jest
        .spyOn(UserStateCatalog, 'create')
        .mockImplementation(async (doc) => ({ _id: 'id1', ...doc }));

      await createCatalog(req({ label: 'On Leave! 🌴', color: '#e74c3c', emoji: '🌴x' }), res);

      expect(create).toHaveBeenCalledWith({
        key: `on-leave-${suffix}`,
        label: 'On Leave! 🌴',
        emoji: '🌴',
        color: '#e74c3c',
        order: 5,
        isActive: true,
      });
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json.mock.calls[0][0].item.key).toBe(`on-leave-${suffix}`);
    });

    it('uses order 0, a color from the palette and no emoji for the first item', async () => {
      mockNoClash(null);
      const create = jest.spyOn(UserStateCatalog, 'create').mockResolvedValue({});

      await createCatalog(req({ label: 'Busy', color: 'not-a-color' }), res);

      const doc = create.mock.calls[0][0];
      expect(doc.order).toBe(0);
      expect(doc.color).toBe('#3498db');
      expect(doc.emoji).toBe('');
    });

    it('uses only the random suffix as the key when the label has no letters or numbers', async () => {
      jest.spyOn(Math, 'random').mockReturnValue(0.5);
      mockNoClash();
      const create = jest.spyOn(UserStateCatalog, 'create').mockResolvedValue({});

      await createCatalog(req({ label: '🌴🌴' }), res);

      expect(create.mock.calls[0][0].key).toBe((0.5).toString(36).slice(2, 6));
    });

    it('strips control characters from the label', async () => {
      mockNoClash();
      const create = jest.spyOn(UserStateCatalog, 'create').mockResolvedValue({});

      await createCatalog(req({ label: 'Bu\u0007sy\u007f' }), res);

      expect(create.mock.calls[0][0].label).toBe('Busy');
    });

    it('checks for a clash case-insensitively with regex characters escaped', async () => {
      const findOne = jest
        .spyOn(UserStateCatalog, 'findOne')
        .mockReturnValueOnce(chain({ order: 0 }))
        .mockReturnValueOnce(chain({ _id: 'existing' }));
      const create = jest.spyOn(UserStateCatalog, 'create');

      await createCatalog(req({ label: 'A+B (x)', emoji: '🔥' }), res);

      expect(findOne).toHaveBeenLastCalledWith({
        label: { $regex: String.raw`^A\+B \(x\)$`, $options: 'i' },
        emoji: '🔥',
        isActive: true,
      });
      expect(create).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith({
        error: 'A state with this label and emoji already exists',
      });
    });

    it('returns 500 when saving fails', async () => {
      mockNoClash();
      jest.spyOn(UserStateCatalog, 'create').mockRejectedValue(new Error('duplicate key'));

      await createCatalog(req({ label: 'Busy' }), res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'db error', details: 'duplicate key' });
    });

    it('returns 500, not 400, for a label of only spaces, because the model rejects it after trimming', async () => {
      mockNoClash();
      // use the real model validation for this one
      jest.spyOn(UserStateCatalog, 'create').mockImplementation(async (doc) => {
        const error = new UserStateCatalog(doc).validateSync();
        if (error) throw error;
        return doc;
      });

      await createCatalog(req({ label: '   ' }), res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json.mock.calls[0][0].details).toMatch(/label/);
    });
  });

  describe('reorderCatalog', () => {
    const req = (orderedKeys) => ({ body: { requestor: owner, orderedKeys } });

    it('returns 400 when orderedKeys is not a list', async () => {
      await reorderCatalog(req('busy-ab12'), res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'orderedKeys must be array' });
    });

    it('returns 400 when the number of keys does not match the catalog', async () => {
      jest.spyOn(UserStateCatalog, 'countDocuments').mockResolvedValue(3);

      await reorderCatalog(req(['busy-ab12']), res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'orderedKeys must match catalog keys' });
    });

    it('returns 400 when a key is not in the catalog', async () => {
      jest.spyOn(UserStateCatalog, 'countDocuments').mockResolvedValue(3);
      jest.spyOn(UserStateCatalog, 'find').mockReturnValue(chain(catalog));
      const bulkWrite = jest.spyOn(UserStateCatalog, 'bulkWrite');

      await reorderCatalog(req(['busy-ab12', 'away-cd34', 'gone-zz99']), res);

      expect(bulkWrite).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('saves the new order and returns the sorted catalog', async () => {
      jest.spyOn(UserStateCatalog, 'countDocuments').mockResolvedValue(3);
      const sorted = [catalog[2], catalog[0], catalog[1]];
      const find = jest
        .spyOn(UserStateCatalog, 'find')
        .mockReturnValueOnce(chain(catalog))
        .mockReturnValueOnce(chain(sorted));
      const bulkWrite = jest.spyOn(UserStateCatalog, 'bulkWrite').mockResolvedValue({});

      await reorderCatalog(req(['new-ef56', 'busy-ab12', 'away-cd34']), res);

      expect(find).toHaveBeenNthCalledWith(1, { isActive: true }, 'key');
      expect(bulkWrite).toHaveBeenCalledWith([
        { updateOne: { filter: { key: { $eq: 'new-ef56' } }, update: { $set: { order: 0 } } } },
        { updateOne: { filter: { key: { $eq: 'busy-ab12' } }, update: { $set: { order: 1 } } } },
        { updateOne: { filter: { key: { $eq: 'away-cd34' } }, update: { $set: { order: 2 } } } },
      ]);
      expect(res.json).toHaveBeenCalledWith({ items: sorted });
    });

    it('accepts a repeated key in place of a missing one, so that item keeps its old order', async () => {
      jest.spyOn(UserStateCatalog, 'countDocuments').mockResolvedValue(3);
      jest.spyOn(UserStateCatalog, 'find').mockReturnValue(chain(catalog));
      const bulkWrite = jest.spyOn(UserStateCatalog, 'bulkWrite').mockResolvedValue({});

      await reorderCatalog(req(['busy-ab12', 'busy-ab12', 'away-cd34']), res);

      const keys = bulkWrite.mock.calls[0][0].map((op) => op.updateOne.filter.key.$eq);
      expect(keys).toEqual(['busy-ab12', 'busy-ab12', 'away-cd34']);
      expect(keys).not.toContain('new-ef56');
    });

    it('returns 500 when the update fails', async () => {
      jest.spyOn(UserStateCatalog, 'countDocuments').mockRejectedValue(new Error('db down'));

      await reorderCatalog(req([]), res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'db error', details: 'db down' });
    });
  });

  describe('updateCatalog', () => {
    const item = (fields = {}) => ({
      _id: 'item1',
      key: 'busy-ab12',
      label: 'Busy',
      emoji: '🔥',
      color: '#3498db',
      isActive: true,
      save: jest.fn().mockResolvedValue(),
      ...fields,
    });
    const req = (body, key = 'busy-ab12') => ({
      params: { key },
      body: { requestor: owner, ...body },
    });

    it.each(['ÄÖÜ', 123])('returns 400 for the key %p', async (key) => {
      await updateCatalog(req({}, key), res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'invalid key' });
    });

    it('returns 404 when the item does not exist', async () => {
      const findOne = jest.spyOn(UserStateCatalog, 'findOne').mockResolvedValue(null);

      await updateCatalog(req({}, 'Busy-AB12'), res);

      // capital letters are removed by the key sanitizer before the lookup
      expect(findOne).toHaveBeenCalledWith({ key: { $eq: 'usy-12' } });
      expect(res.status).toHaveBeenCalledWith(404);
    });

    it('updates the label, color and emoji', async () => {
      const doc = item();
      jest
        .spyOn(UserStateCatalog, 'findOne')
        .mockResolvedValueOnce(doc)
        .mockReturnValue(chain(null));

      await updateCatalog(req({ label: '  Very busy ', color: '#27ae60', emoji: '✅' }), res);

      expect(doc.label).toBe('Very busy');
      expect(doc.color).toBe('#27ae60');
      expect(doc.emoji).toBe('✅');
      expect(doc.save).toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith({ item: doc });
    });

    it('checks the label clash against the current emoji when no emoji is sent', async () => {
      const doc = item();
      const findOne = jest
        .spyOn(UserStateCatalog, 'findOne')
        .mockResolvedValueOnce(doc)
        .mockReturnValueOnce(chain(null));

      await updateCatalog(req({ label: 'Away' }), res);

      expect(findOne).toHaveBeenLastCalledWith({
        _id: { $ne: 'item1' },
        label: { $regex: '^Away$', $options: 'i' },
        emoji: '🔥',
        isActive: true,
      });
    });

    it('ignores a color that is not in the palette', async () => {
      const doc = item();
      jest.spyOn(UserStateCatalog, 'findOne').mockResolvedValue(doc);

      await updateCatalog(req({ color: '#000000' }), res);

      expect(doc.color).toBe('#3498db');
    });

    it.each([
      ['   ', 'label cannot be empty'],
      ['x'.repeat(31), 'label must be ≤ 30 chars'],
    ])('returns 400 for the label %p', async (label, error) => {
      const doc = item();
      jest.spyOn(UserStateCatalog, 'findOne').mockResolvedValue(doc);

      await updateCatalog(req({ label }), res);

      expect(doc.save).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error });
    });

    it('returns 409 when another active item has the same label and emoji', async () => {
      const doc = item();
      jest
        .spyOn(UserStateCatalog, 'findOne')
        .mockResolvedValueOnce(doc)
        .mockReturnValueOnce(chain({ _id: 'other' }));

      await updateCatalog(req({ label: 'Away', emoji: '🔥' }), res);

      expect(doc.save).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(409);
    });

    it('removes the state from every user when it is turned off', async () => {
      const doc = item();
      jest.spyOn(UserStateCatalog, 'findOne').mockResolvedValue(doc);
      const updateMany = jest.spyOn(UserStateSelection, 'updateMany').mockResolvedValue({});

      await updateCatalog(req({ isActive: false }), res);

      expect(doc.isActive).toBe(false);
      expect(updateMany).toHaveBeenCalledWith(
        { 'stateIndicators.key': 'busy-ab12' },
        { $pull: { stateIndicators: { key: 'busy-ab12' } } },
      );
      expect(doc.save).toHaveBeenCalled();
    });

    it('turns a state back on without touching user selections', async () => {
      const doc = item({ isActive: false });
      jest.spyOn(UserStateCatalog, 'findOne').mockResolvedValue(doc);
      const updateMany = jest.spyOn(UserStateSelection, 'updateMany');

      await updateCatalog(req({ isActive: true }), res);

      expect(doc.isActive).toBe(true);
      expect(updateMany).not.toHaveBeenCalled();
    });

    it('returns 500 when saving fails', async () => {
      const doc = item({ save: jest.fn().mockRejectedValue(new Error('save failed')) });
      jest.spyOn(UserStateCatalog, 'findOne').mockResolvedValue(doc);

      await updateCatalog(req({}), res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'db error', details: 'save failed' });
    });
  });

  describe('getCatalogItemUsage', () => {
    it('returns 400 without a key', async () => {
      await getCatalogItemUsage({ params: {}, body: { requestor: owner } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'key is required' });
    });

    it('counts the users who have the state selected', async () => {
      const count = jest.spyOn(UserStateSelection, 'countDocuments').mockResolvedValue(7);

      await getCatalogItemUsage({ params: { key: 'busy-ab12' }, body: { requestor: owner } }, res);

      expect(count).toHaveBeenCalledWith({ 'stateIndicators.key': 'busy-ab12' });
      expect(res.json).toHaveBeenCalledWith({ key: 'busy-ab12', count: 7 });
    });

    it('returns 500 when the count fails', async () => {
      jest.spyOn(UserStateSelection, 'countDocuments').mockRejectedValue(new Error('db down'));

      await getCatalogItemUsage({ params: { key: 'busy-ab12' }, body: { requestor: owner } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
    });
  });

  describe('getUserSelections', () => {
    it('returns 400 for an invalid user id', async () => {
      await getUserSelections({ params: { userId: 'nope' } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'invalid userId' });
    });

    it("returns the user's selected states", async () => {
      const indicators = [{ key: 'busy-ab12', selectedAt: '2026-12-01' }];
      const findOne = jest
        .spyOn(UserStateSelection, 'findOne')
        .mockReturnValue(chain({ stateIndicators: indicators }));

      await getUserSelections({ params: { userId: USER_ID } }, res);

      const filter = findOne.mock.calls[0][0];
      expect(String(filter.userId.$eq)).toBe(USER_ID);
      expect(res.json.mock.calls[0][0].stateIndicators).toEqual(indicators);
    });

    it('returns an empty list when the user has no selections', async () => {
      jest.spyOn(UserStateSelection, 'findOne').mockReturnValue(chain(null));

      await getUserSelections({ params: { userId: USER_ID } }, res);

      expect(res.json.mock.calls[0][0].stateIndicators).toEqual([]);
    });

    it('returns 500 when the query fails', async () => {
      jest.spyOn(UserStateSelection, 'findOne').mockReturnValue(failingChain(new Error('db down')));

      await getUserSelections({ params: { userId: USER_ID } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
    });
  });

  describe('setUserSelections', () => {
    const req = (selectedKeys, userId = USER_ID) => ({
      params: { userId },
      body: { requestor: owner, selectedKeys },
    });

    it('returns 400 for an invalid user id', async () => {
      await setUserSelections(req([], 'nope'), res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'invalid userId' });
    });

    it('returns 400 when selectedKeys is not a list', async () => {
      await setUserSelections(req('busy-ab12'), res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'selectedKeys must be array' });
    });

    it('returns 400 for an unknown or inactive key', async () => {
      jest.spyOn(UserStateCatalog, 'find').mockReturnValue(chain(catalog));
      const update = jest.spyOn(UserStateSelection, 'findOneAndUpdate');

      await setUserSelections(req(['busy-ab12', 'retired-zz00']), res);

      expect(update).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'invalid or inactive key: retired-zz00' });
    });

    it('returns 400 for more than 10 selections', async () => {
      const many = Array.from({ length: 11 }, (_, i) => ({ key: `s-${i}`, order: i }));
      jest.spyOn(UserStateCatalog, 'find').mockReturnValue(chain(many));

      await setUserSelections(req(many.map((c) => c.key)), res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'too many selections (max 10)' });
    });

    it('saves the selections in catalog order and keeps the old selected dates', async () => {
      const oldDate = new Date('2026-11-01T00:00:00Z');
      jest.spyOn(UserStateCatalog, 'find').mockReturnValue(chain([...catalog].reverse()));
      jest
        .spyOn(UserStateSelection, 'findOne')
        .mockReturnValue(chain({ stateIndicators: [{ key: 'away-cd34', selectedAt: oldDate }] }));
      const update = jest
        .spyOn(UserStateSelection, 'findOneAndUpdate')
        .mockImplementation((_filter, change) =>
          chain({ stateIndicators: change.$set.stateIndicators }),
        );

      await setUserSelections(req(['new-ef56', 'away-cd34']), res);

      const [filter, change, options] = update.mock.calls[0];
      expect(String(filter.userId.$eq)).toBe(USER_ID);
      expect(options).toEqual({ new: true, upsert: true });
      const saved = change.$set.stateIndicators;
      expect(saved.map((s) => s.key)).toEqual(['away-cd34', 'new-ef56']);
      expect(saved[0].selectedAt).toBe(oldDate);
      expect(saved[1].selectedAt).toBeInstanceOf(Date);
      expect(res.json.mock.calls[0][0].stateIndicators).toEqual(saved);
    });

    it('creates the selection for a user who had none', async () => {
      jest.spyOn(UserStateCatalog, 'find').mockReturnValue(chain(catalog));
      jest.spyOn(UserStateSelection, 'findOne').mockReturnValue(chain(null));
      const update = jest
        .spyOn(UserStateSelection, 'findOneAndUpdate')
        .mockReturnValue(chain({ stateIndicators: [] }));

      await setUserSelections(req([]), res);

      expect(update.mock.calls[0][1]).toEqual({ $set: { stateIndicators: [] } });
      expect(res.json.mock.calls[0][0].stateIndicators).toEqual([]);
    });

    it('returns 500 when the update fails', async () => {
      jest.spyOn(UserStateCatalog, 'find').mockReturnValue(failingChain(new Error('db down')));

      await setUserSelections(req([]), res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'db error', details: 'db down' });
    });
  });

  describe('getBatchUserSelections', () => {
    it.each([[undefined], [[]], ['abc']])('returns 400 when userIds is %p', async (userIds) => {
      await getBatchUserSelections({ body: { userIds } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'userIds must be a non-empty array' });
    });

    it('returns 400 when the request has no body', async () => {
      await getBatchUserSelections({}, res);

      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('allows up to 3000 ids even though the message says max 300', async () => {
      const ids = Array.from({ length: 3001 }, () => USER_ID);

      await getBatchUserSelections({ body: { userIds: ids } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'too many userIds (max 300), received: 3001',
      });
    });

    it('returns 400 when no id is a valid ObjectId', async () => {
      await getBatchUserSelections({ body: { userIds: ['a', 'b'] } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'no valid userIds provided' });
    });

    it('returns selections keyed by user id and skips invalid ids', async () => {
      const otherId = new mongoose.Types.ObjectId();
      const find = jest.spyOn(UserStateSelection, 'find').mockReturnValue(
        chain([
          { userId: USER_ID, stateIndicators: [{ key: 'busy-ab12' }] },
          { userId: otherId, stateIndicators: undefined },
        ]),
      );

      await getBatchUserSelections({ body: { userIds: [USER_ID, 'bad', String(otherId)] } }, res);

      const [filter, fields] = find.mock.calls[0];
      expect(filter.userId.$in.map(String)).toEqual([USER_ID, String(otherId)]);
      expect(fields).toBe('userId stateIndicators');
      expect(res.json).toHaveBeenCalledWith({
        selections: { [USER_ID]: [{ key: 'busy-ab12' }], [String(otherId)]: [] },
      });
    });

    it('returns 500 when the query fails', async () => {
      jest.spyOn(UserStateSelection, 'find').mockReturnValue(failingChain(new Error('db down')));

      await getBatchUserSelections({ body: { userIds: [USER_ID] } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'db error', details: 'db down' });
    });
  });
});
