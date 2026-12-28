jest.mock('../../startup/logger', () => ({ logException: jest.fn() }));

// The real cache is used here, to prove that changing a tag really clears the saved lists.
const Tag = require('../../models/tag');
const Project = require('../../models/project');
const cache = require('../../utilities/nodeCache')();
const controller = require('../tagController')();

const PROJECT_ID = '507f1f77bcf86cd799439011';
const OTHER_PROJECT_ID = '507f1f77bcf86cd799439012';

const call = async (handler, { query = {}, params = {}, body = {} } = {}) => {
  const res = { status: jest.fn(() => res), json: jest.fn(() => res) };
  await handler({ query, params, body }, res);
  expect(res.status).toHaveBeenCalledWith(200);
};

const loadEveryList = async () => {
  await call(controller.getFrequentTags);
  await call(controller.getFrequentTags, { query: { projectId: PROJECT_ID, limit: '5' } });
  await call(controller.getTagsByProject, { params: { projectId: PROJECT_ID } });
  await call(controller.getTagSuggestions, { query: { query: 're', projectId: PROJECT_ID } });
  await call(controller.getTagSuggestions, { query: { query: 're' } });
};

describe('tagController with the real cache', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    ['frequent_tags:', 'tags_project:', 'tag_suggestions:'].forEach(cache.clearByPrefix);
    const chain = {
      sort: () => chain,
      skip: () => chain,
      limit: async () => [],
      distinct: async () => [],
    };
    jest.spyOn(Project, 'findById').mockResolvedValue({ _id: PROJECT_ID });
    jest.spyOn(Tag, 'countDocuments').mockResolvedValue(0);
    jest.spyOn(Tag, 'aggregate').mockResolvedValue([]);
    jest.spyOn(Tag, 'find').mockReturnValue(chain);
  });

  const changes = [
    [
      'saving a tag',
      async () => {
        jest.spyOn(Tag, 'findOneAndUpdate').mockResolvedValue({ tagId: 't-1' });
        await call(controller.upsertTag, {
          body: { tagId: 't-1', tagName: 'react', projectId: PROJECT_ID },
        });
      },
    ],
    [
      'deleting a tag',
      async () => {
        jest
          .spyOn(Tag, 'findOne')
          .mockResolvedValue({ projectId: PROJECT_ID, remove: jest.fn().mockResolvedValue() });
        await call(controller.deleteTag, { params: { tagId: 't-1' } });
      },
    ],
  ];

  it.each(changes)('%s makes every list load fresh data again', async (_name, change) => {
    await loadEveryList();
    await loadEveryList();
    // the second round came from the cache
    expect(Tag.aggregate).toHaveBeenCalledTimes(2);
    expect(Tag.find).toHaveBeenCalledTimes(3);

    await change();
    await loadEveryList();

    expect(Tag.aggregate).toHaveBeenCalledTimes(4);
    expect(Tag.find).toHaveBeenCalledTimes(6);
  });

  it.each(changes)('%s keeps the lists of other projects', async (_name, change) => {
    const params = { projectId: OTHER_PROJECT_ID };
    await call(controller.getFrequentTags, { query: params });
    await call(controller.getTagsByProject, { params });

    await change();
    await call(controller.getFrequentTags, { query: params });
    await call(controller.getTagsByProject, { params });

    expect(Tag.aggregate).toHaveBeenCalledTimes(1);
    expect(Tag.find).toHaveBeenCalledTimes(1);
  });
});
