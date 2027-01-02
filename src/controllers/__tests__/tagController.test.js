jest.mock('../../utilities/nodeCache', () => {
  const mockCache = {
    hasCache: jest.fn(),
    getCache: jest.fn(),
    setCache: jest.fn(),
    clearByPrefix: jest.fn(),
    setKeyTimeToLive: jest.fn(),
  };
  return () => mockCache;
});
jest.mock('../../startup/logger', () => ({ logException: jest.fn() }));

const Tag = require('../../models/tag');
const Project = require('../../models/project');
const cache = require('../../utilities/nodeCache')();
const logger = require('../../startup/logger');
const tagController = require('../tagController');

const PROJECT_ID = '507f1f77bcf86cd799439011';
const OBJECT_ID = '507f191e810c19729de860ea';

const makeRes = () => {
  const res = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

const makeReq = ({ query = {}, params = {}, body = {} } = {}) => ({ query, params, body });

// Tag.find(...).sort(...).skip(...).limit(...)
const findChain = (result) => {
  const chain = {
    sort: jest.fn(() => chain),
    skip: jest.fn(() => chain),
    limit: jest.fn(() => Promise.resolve(result)),
    distinct: jest.fn(() => Promise.resolve(result)),
  };
  return chain;
};

describe('tagController', () => {
  let controller;
  let res;

  beforeEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
    cache.hasCache.mockReturnValue(false);
    controller = tagController();
    res = makeRes();
  });

  describe('getFrequentTags', () => {
    it('returns cached data without querying the database', async () => {
      const cached = { data: [{ tag: 'cached', frequency: 9 }] };
      cache.hasCache.mockReturnValue(true);
      cache.getCache.mockReturnValue(cached);
      const aggregate = jest.spyOn(Tag, 'aggregate');

      await controller.getFrequentTags(makeReq(), res);

      expect(cache.hasCache).toHaveBeenCalledWith('frequent_tags:all:::20');
      expect(aggregate).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(cached);
    });

    it('aggregates with an empty match and default limit 20 when no filters are given', async () => {
      const tags = [{ tag: 'react', frequency: 5 }];
      const aggregate = jest.spyOn(Tag, 'aggregate').mockResolvedValue(tags);

      await controller.getFrequentTags(makeReq(), res);

      const pipeline = aggregate.mock.calls[0][0];
      expect(pipeline[0]).toEqual({ $match: {} });
      expect(pipeline[1]).toEqual({
        $group: { _id: '$tagName', frequency: { $sum: '$frequency' } },
      });
      expect(pipeline[2]).toEqual({ $project: { _id: 0, tag: '$_id', frequency: 1 } });
      // $project renames tagName to tag, so ties are sorted by tag
      expect(pipeline[3]).toEqual({ $sort: { frequency: -1, tag: 1 } });
      expect(pipeline[4]).toEqual({ $limit: 20 });
      expect(cache.setCache).toHaveBeenCalledWith('frequent_tags:all:::20', { data: tags });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ data: tags });
    });

    it('filters by project and both dates', async () => {
      const aggregate = jest.spyOn(Tag, 'aggregate').mockResolvedValue([]);
      const req = makeReq({
        query: {
          projectId: PROJECT_ID,
          startDate: '2026-01-01',
          endDate: '2026-02-01',
          limit: '5',
        },
      });

      await controller.getFrequentTags(req, res);

      expect(aggregate.mock.calls[0][0][0]).toEqual({
        $match: {
          projectId: PROJECT_ID,
          createdAt: { $gte: new Date('2026-01-01'), $lte: new Date('2026-02-01') },
        },
      });
      expect(aggregate.mock.calls[0][0][4]).toEqual({ $limit: 5 });
      expect(cache.setCache).toHaveBeenCalledWith(
        `frequent_tags:${PROJECT_ID}:2026-01-01:2026-02-01:5`,
        { data: [] },
      );
    });

    it('uses only $gte when just a start date is given', async () => {
      const aggregate = jest.spyOn(Tag, 'aggregate').mockResolvedValue([]);

      await controller.getFrequentTags(makeReq({ query: { startDate: '2026-03-01' } }), res);

      expect(aggregate.mock.calls[0][0][0].$match).toEqual({
        createdAt: { $gte: new Date('2026-03-01') },
      });
    });

    it('uses only $lte when just an end date is given', async () => {
      const aggregate = jest.spyOn(Tag, 'aggregate').mockResolvedValue([]);

      await controller.getFrequentTags(makeReq({ query: { endDate: '2026-03-31' } }), res);

      expect(aggregate.mock.calls[0][0][0].$match).toEqual({
        createdAt: { $lte: new Date('2026-03-31') },
      });
    });

    it.each([
      ['500', 100],
      ['0', 1],
      ['-7', 1],
      ['42', 42],
      ['abc', 20],
    ])('turns limit %s into %i', async (limit, expected) => {
      const aggregate = jest.spyOn(Tag, 'aggregate').mockResolvedValue([]);

      await controller.getFrequentTags(makeReq({ query: { limit } }), res);

      expect(aggregate.mock.calls[0][0][4]).toEqual({ $limit: expected });
    });

    it('returns 500 and logs when the aggregate fails', async () => {
      const error = new Error('db down');
      jest.spyOn(Tag, 'aggregate').mockRejectedValue(error);

      await controller.getFrequentTags(makeReq(), res);

      expect(logger.logException).toHaveBeenCalledWith(error);
      expect(cache.setCache).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Failed to fetch frequent tags',
        details: 'db down',
      });
    });
  });

  describe('getTagsByProject', () => {
    const req = (query = {}) => makeReq({ params: { projectId: PROJECT_ID }, query });

    it('returns cached data without touching the database', async () => {
      const cached = { tags: [], pagination: {} };
      cache.hasCache.mockReturnValue(true);
      cache.getCache.mockReturnValue(cached);
      const findById = jest.spyOn(Project, 'findById');

      await controller.getTagsByProject(req(), res);

      expect(cache.hasCache).toHaveBeenCalledWith(`tags_project:${PROJECT_ID}:1:20`);
      expect(findById).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(cached);
    });

    it('returns 400 when the project does not exist', async () => {
      jest.spyOn(Project, 'findById').mockResolvedValue(null);
      const count = jest.spyOn(Tag, 'countDocuments');

      await controller.getTagsByProject(req(), res);

      expect(Project.findById).toHaveBeenCalledWith(PROJECT_ID);
      expect(count).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'Invalid project' });
    });

    it('returns the first page with default paging', async () => {
      const tags = [{ tagName: 'a' }, { tagName: 'b' }];
      jest.spyOn(Project, 'findById').mockResolvedValue({ _id: PROJECT_ID });
      jest.spyOn(Tag, 'countDocuments').mockResolvedValue(45);
      const chain = findChain(tags);
      const find = jest.spyOn(Tag, 'find').mockReturnValue(chain);

      await controller.getTagsByProject(req(), res);

      expect(Tag.countDocuments).toHaveBeenCalledWith({ projectId: PROJECT_ID });
      expect(find).toHaveBeenCalledWith({ projectId: PROJECT_ID });
      expect(chain.sort).toHaveBeenCalledWith({ frequency: -1 });
      expect(chain.skip).toHaveBeenCalledWith(0);
      expect(chain.limit).toHaveBeenCalledWith(20);
      const expected = {
        tags,
        pagination: {
          totalTags: 45,
          totalPages: 3,
          currentPage: 1,
          limit: 20,
          hasNextPage: true,
          hasPreviousPage: false,
        },
      };
      expect(cache.setCache).toHaveBeenCalledWith(`tags_project:${PROJECT_ID}:1:20`, expected);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(expected);
    });

    it('skips earlier pages and reports the last page correctly', async () => {
      jest.spyOn(Project, 'findById').mockResolvedValue({ _id: PROJECT_ID });
      jest.spyOn(Tag, 'countDocuments').mockResolvedValue(25);
      const chain = findChain([{ tagName: 'z' }]);
      jest.spyOn(Tag, 'find').mockReturnValue(chain);

      await controller.getTagsByProject(req({ page: '3', limit: '10' }), res);

      expect(chain.skip).toHaveBeenCalledWith(20);
      expect(chain.limit).toHaveBeenCalledWith(10);
      expect(res.json.mock.calls[0][0].pagination).toEqual({
        totalTags: 25,
        totalPages: 3,
        currentPage: 3,
        limit: 10,
        hasNextPage: false,
        hasPreviousPage: true,
      });
    });

    it('clamps page below 1 and limit above 100', async () => {
      jest.spyOn(Project, 'findById').mockResolvedValue({ _id: PROJECT_ID });
      jest.spyOn(Tag, 'countDocuments').mockResolvedValue(0);
      const chain = findChain([]);
      jest.spyOn(Tag, 'find').mockReturnValue(chain);

      await controller.getTagsByProject(req({ page: '-4', limit: '1000' }), res);

      expect(chain.skip).toHaveBeenCalledWith(0);
      expect(chain.limit).toHaveBeenCalledWith(100);
      expect(res.json.mock.calls[0][0].pagination).toEqual({
        totalTags: 0,
        totalPages: 0,
        currentPage: 1,
        limit: 100,
        hasNextPage: false,
        hasPreviousPage: false,
      });
    });

    it('uses the defaults when page and limit are not numbers', async () => {
      jest.spyOn(Project, 'findById').mockResolvedValue({ _id: PROJECT_ID });
      jest.spyOn(Tag, 'countDocuments').mockResolvedValue(0);
      const chain = findChain([]);
      jest.spyOn(Tag, 'find').mockReturnValue(chain);

      await controller.getTagsByProject(req({ page: 'abc', limit: 'abc' }), res);

      expect(chain.skip).toHaveBeenCalledWith(0);
      expect(chain.limit).toHaveBeenCalledWith(20);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('returns 500 and logs when the lookup fails', async () => {
      const error = new Error('cast failed');
      jest.spyOn(Project, 'findById').mockRejectedValue(error);

      await controller.getTagsByProject(req(), res);

      expect(logger.logException).toHaveBeenCalledWith(error);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Failed to fetch tags for project',
        details: 'cast failed',
      });
    });
  });

  describe('upsertTag', () => {
    const body = { tagId: 't-1', tagName: 'frontend', projectId: PROJECT_ID };

    it.each([
      ['tagId', { tagName: 'x', projectId: PROJECT_ID }],
      ['tagName', { tagId: 't-1', projectId: PROJECT_ID }],
      ['projectId', { tagId: 't-1', tagName: 'x' }],
    ])('returns 400 when %s is missing', async (_field, partial) => {
      const findById = jest.spyOn(Project, 'findById');

      await controller.upsertTag(makeReq({ body: partial }), res);

      expect(findById).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Tag ID, tag name, and project ID are all required',
      });
    });

    it('returns 400 when the project does not exist', async () => {
      jest.spyOn(Project, 'findById').mockResolvedValue(null);
      const update = jest.spyOn(Tag, 'findOneAndUpdate');

      await controller.upsertTag(makeReq({ body }), res);

      expect(update).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'Invalid project' });
    });

    it('upserts the tag, bumps its frequency and clears related caches', async () => {
      const saved = { ...body, frequency: 1 };
      jest.spyOn(Project, 'findById').mockResolvedValue({ _id: PROJECT_ID });
      const update = jest.spyOn(Tag, 'findOneAndUpdate').mockResolvedValue(saved);

      await controller.upsertTag(makeReq({ body }), res);

      const [filter, change, options] = update.mock.calls[0];
      expect(filter).toEqual({ tagId: 't-1', projectId: PROJECT_ID });
      expect(change.tagName).toBe('frontend');
      expect(change.$inc).toEqual({ frequency: 1 });
      expect(change.$setOnInsert.createdAt).toBeInstanceOf(Date);
      expect(options).toEqual({ new: true, upsert: true });
      expect(cache.clearByPrefix.mock.calls.map(([prefix]) => prefix)).toEqual([
        `frequent_tags:${PROJECT_ID}:`,
        'frequent_tags:all:',
        `tags_project:${PROJECT_ID}:`,
        'tag_suggestions:',
      ]);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(saved);
    });

    it('returns 500 and logs when the update fails', async () => {
      const error = new Error('duplicate key');
      jest.spyOn(Project, 'findById').mockResolvedValue({ _id: PROJECT_ID });
      jest.spyOn(Tag, 'findOneAndUpdate').mockRejectedValue(error);

      await controller.upsertTag(makeReq({ body }), res);

      expect(logger.logException).toHaveBeenCalledWith(error);
      expect(cache.clearByPrefix).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Failed to create or update tag',
        details: 'duplicate key',
      });
    });
  });

  describe('getTagSuggestions', () => {
    it('returns cached suggestions without querying', async () => {
      const cached = { limitedSuggestions: ['api'] };
      cache.hasCache.mockReturnValue(true);
      cache.getCache.mockReturnValue(cached);
      const find = jest.spyOn(Tag, 'find');

      await controller.getTagSuggestions(makeReq({ query: { query: 'ap' } }), res);

      expect(cache.hasCache).toHaveBeenCalledWith('tag_suggestions:ap:all');
      expect(find).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(cached);
    });

    it('matches every tag name when no query is given', async () => {
      const chain = findChain(['a', 'b']);
      const find = jest.spyOn(Tag, 'find').mockReturnValue(chain);

      await controller.getTagSuggestions(makeReq(), res);

      expect(find).toHaveBeenCalledWith({ tagName: { $regex: '', $options: 'i' } });
      expect(chain.distinct).toHaveBeenCalledWith('tagName');
      expect(cache.setCache).toHaveBeenCalledWith('tag_suggestions::all', {
        limitedSuggestions: ['a', 'b'],
      });
    });

    it('filters by project, keeps only 10 results and caches them for 5 minutes', async () => {
      const names = Array.from({ length: 15 }, (_, i) => `tag${i}`);
      const find = jest.spyOn(Tag, 'find').mockReturnValue(findChain(names));
      const key = `tag_suggestions:ta:${PROJECT_ID}`;

      await controller.getTagSuggestions(
        makeReq({ query: { query: 'ta', projectId: PROJECT_ID } }),
        res,
      );

      expect(find).toHaveBeenCalledWith({
        tagName: { $regex: 'ta', $options: 'i' },
        projectId: PROJECT_ID,
      });
      const expected = { limitedSuggestions: names.slice(0, 10) };
      expect(cache.setCache).toHaveBeenCalledWith(key, expected);
      expect(cache.setKeyTimeToLive).toHaveBeenCalledWith(key, 300);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(expected);
    });

    it('returns 500 and logs when the query fails', async () => {
      const error = new Error('Invalid regular expression');
      const chain = findChain();
      chain.distinct.mockRejectedValue(error);
      jest.spyOn(Tag, 'find').mockReturnValue(chain);

      await controller.getTagSuggestions(makeReq({ query: { query: '(' } }), res);

      expect(logger.logException).toHaveBeenCalledWith(error);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Failed to fetch tag suggestions',
        details: 'Invalid regular expression',
      });
    });
  });

  describe('getTagById', () => {
    it('finds a tag by its Mongo id', async () => {
      const tag = { _id: OBJECT_ID, tagName: 'db' };
      const findById = jest.spyOn(Tag, 'findById').mockResolvedValue(tag);
      const findOne = jest.spyOn(Tag, 'findOne');

      await controller.getTagById(makeReq({ params: { tagId: OBJECT_ID } }), res);

      expect(findById).toHaveBeenCalledWith(OBJECT_ID);
      expect(findOne).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(tag);
    });

    it('falls back to the custom tagId when the Mongo id finds nothing', async () => {
      const tag = { tagId: OBJECT_ID };
      jest.spyOn(Tag, 'findById').mockResolvedValue(null);
      const findOne = jest.spyOn(Tag, 'findOne').mockResolvedValue(tag);

      await controller.getTagById(makeReq({ params: { tagId: OBJECT_ID } }), res);

      expect(findOne).toHaveBeenCalledWith({ tagId: OBJECT_ID });
      expect(res.json).toHaveBeenCalledWith(tag);
    });

    it('skips findById for a custom tagId that is not an ObjectId', async () => {
      const tag = { tagId: 'custom-7' };
      const findById = jest.spyOn(Tag, 'findById');
      jest.spyOn(Tag, 'findOne').mockResolvedValue(tag);

      await controller.getTagById(makeReq({ params: { tagId: 'custom-7' } }), res);

      expect(findById).not.toHaveBeenCalled();
      expect(Tag.findOne).toHaveBeenCalledWith({ tagId: 'custom-7' });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(tag);
    });

    it('returns 404 when no tag matches', async () => {
      jest.spyOn(Tag, 'findOne').mockResolvedValue(null);

      await controller.getTagById(makeReq({ params: { tagId: 'missing' } }), res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Tag not found' });
    });

    it('returns 500 and logs when the lookup fails', async () => {
      const error = new Error('db down');
      jest.spyOn(Tag, 'findOne').mockRejectedValue(error);

      await controller.getTagById(makeReq({ params: { tagId: 'custom-7' } }), res);

      expect(logger.logException).toHaveBeenCalledWith(error);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'Failed to fetch tag', details: 'db down' });
    });
  });

  describe('deleteTag', () => {
    const tagDoc = (overrides = {}) => ({
      projectId: PROJECT_ID,
      remove: jest.fn().mockResolvedValue(),
      ...overrides,
    });

    it('deletes a tag found by Mongo id and clears its caches', async () => {
      const tag = tagDoc();
      jest.spyOn(Tag, 'findById').mockResolvedValue(tag);
      const findOne = jest.spyOn(Tag, 'findOne');

      await controller.deleteTag(makeReq({ params: { tagId: OBJECT_ID } }), res);

      expect(findOne).not.toHaveBeenCalled();
      expect(tag.remove).toHaveBeenCalled();
      expect(cache.clearByPrefix.mock.calls.map(([prefix]) => prefix)).toEqual([
        `frequent_tags:${PROJECT_ID}:`,
        'frequent_tags:all:',
        `tags_project:${PROJECT_ID}:`,
        'tag_suggestions:',
      ]);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ message: 'Tag deleted successfully' });
    });

    it('falls back to the custom tagId when the Mongo id finds nothing', async () => {
      const tag = tagDoc();
      jest.spyOn(Tag, 'findById').mockResolvedValue(null);
      jest.spyOn(Tag, 'findOne').mockResolvedValue(tag);

      await controller.deleteTag(makeReq({ params: { tagId: OBJECT_ID } }), res);

      expect(Tag.findOne).toHaveBeenCalledWith({ tagId: OBJECT_ID });
      expect(tag.remove).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('looks up a custom tagId directly', async () => {
      const tag = tagDoc();
      const findById = jest.spyOn(Tag, 'findById');
      jest.spyOn(Tag, 'findOne').mockResolvedValue(tag);

      await controller.deleteTag(makeReq({ params: { tagId: 'custom-7' } }), res);

      expect(findById).not.toHaveBeenCalled();
      expect(tag.remove).toHaveBeenCalled();
    });

    it('returns 404 and deletes nothing when no tag matches', async () => {
      jest.spyOn(Tag, 'findOne').mockResolvedValue(null);

      await controller.deleteTag(makeReq({ params: { tagId: 'missing' } }), res);

      expect(cache.clearByPrefix).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Tag not found' });
    });

    it('returns 500 and keeps the caches when the delete fails', async () => {
      const error = new Error('remove failed');
      const tag = tagDoc({ remove: jest.fn().mockRejectedValue(error) });
      jest.spyOn(Tag, 'findOne').mockResolvedValue(tag);

      await controller.deleteTag(makeReq({ params: { tagId: 'custom-7' } }), res);

      expect(logger.logException).toHaveBeenCalledWith(error);
      expect(cache.clearByPrefix).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Failed to delete tag',
        details: 'remove failed',
      });
    });
  });
});
