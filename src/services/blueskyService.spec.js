const globalKeys = ['fetch', 'Headers', 'Request', 'Response', 'FormData', 'Blob'];
const originalGlobals = Object.fromEntries(
  globalKeys.map((key) => [key, Object.getOwnPropertyDescriptor(global, key)]),
);
jest.mock('@atproto/api', () => ({ BskyAgent: jest.fn() }));
const { BskyAgent } = require('@atproto/api');
const service = require('./blueskyService');

const session = { accessJwt: 'fake-access', refreshJwt: 'fake-refresh', did: 'did:plc:test' };
const fixedDate = '2026-12-03T12:00:00.000Z';
const blob = { $type: 'blob', ref: { $link: 'fake-cid' }, mimeType: 'image/png', size: 3 };
const image = (overrides = {}) => ({
  data: Buffer.from([0, 128, 255]),
  type: 'image/png',
  name: 'demo.png',
  ...overrides,
});
let agent;

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(Date.prototype, 'toISOString').mockReturnValue(fixedDate);
  agent = {
    session: { ...session, handle: 'test.invalid', extra: 'not returned' },
    login: jest.fn().mockResolvedValue(undefined),
    resumeSession: jest.fn().mockResolvedValue(undefined),
    uploadBlob: jest.fn().mockResolvedValue({ data: { blob } }),
    post: jest.fn().mockResolvedValue({ uri: 'at://test/post/1', cid: 'post-cid', extra: true }),
    getAuthorFeed: jest.fn().mockResolvedValue({ data: { feed: [] } }),
    deletePost: jest.fn().mockResolvedValue(undefined),
  };
  BskyAgent.mockImplementation(() => agent);
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => {
  globalKeys.forEach((key) => {
    if (originalGlobals[key]) Object.defineProperty(global, key, originalGlobals[key]);
    else delete global[key];
  });
});
const expectAgent = () =>
  expect(BskyAgent).toHaveBeenCalledWith({ service: 'https://bsky.social' });
const expectResume = () =>
  expect(agent.resumeSession).toHaveBeenCalledWith({
    accessJwt: session.accessJwt,
    refreshJwt: null,
    did: session.did,
  });

describe('login', () => {
  it('logs in with the supplied credentials and returns only required session fields', async () => {
    await expect(service.login('test.invalid', 'test-password')).resolves.toEqual(session);
    expectAgent();
    expect(agent.login).toHaveBeenCalledWith({
      identifier: 'test.invalid',
      password: 'test-password',
    });
  });
  it.each([
    [null, 'password'],
    [undefined, 'password'],
    [42, 'password'],
    ['handle', null],
    ['handle', undefined],
    ['handle', {}],
  ])(
    'rejects nonstring credentials %p / %p before contacting the SDK',
    async (handle, password) => {
      await expect(service.login(handle, password)).rejects.toThrow(TypeError);
      expect(BskyAgent).not.toHaveBeenCalled();
    },
  );
  it.each([
    ['', 'password'],
    ['handle', ''],
    ['', ''],
  ])('rejects empty credentials %p / %p', async (handle, password) => {
    await expect(service.login(handle, password)).rejects.toThrow(
      'Handle and password are required',
    );
    expect(BskyAgent).not.toHaveBeenCalled();
  });
  it.each([
    undefined,
    {},
    { did: session.did },
    { did: session.did, accessJwt: session.accessJwt },
    { accessJwt: session.accessJwt, refreshJwt: session.refreshJwt },
  ])('rejects incomplete session %p', async (value) => {
    agent.session = value;
    await expect(service.login('handle', 'password')).rejects.toThrow('session data is incomplete');
  });
  it('preserves login errors and logs the failure context', async () => {
    const error = new Error('Authentication failed');
    agent.login.mockRejectedValue(error);
    await expect(service.login('handle', 'password')).rejects.toBe(error);
    expect(console.error).toHaveBeenCalledWith('[Bluesky] Login failed:', error.message);
  });
});

describe('createPost', () => {
  it.each([
    ['', session.did],
    [session.accessJwt, ''],
    [undefined, undefined],
  ])('rejects missing access token or DID', async (token, did) => {
    await expect(service.createPost(token, did, 'hello')).rejects.toThrow(
      'Access JWT and DID are required',
    );
    expect(BskyAgent).not.toHaveBeenCalled();
  });
  it('rejects a post without text or an image', async () => {
    await expect(service.createPost(session.accessJwt, session.did)).rejects.toThrow(
      'Either text or image is required',
    );
    expect(BskyAgent).not.toHaveBeenCalled();
  });
  it('creates a text-only record with a timestamp and returns the URI and CID', async () => {
    await expect(service.createPost(session.accessJwt, session.did, 'hello')).resolves.toEqual({
      success: true,
      uri: 'at://test/post/1',
      cid: 'post-cid',
    });
    expectAgent();
    expectResume();
    expect(agent.uploadBlob).not.toHaveBeenCalled();
    expect(agent.post).toHaveBeenCalledWith({
      $type: 'app.bsky.feed.post',
      text: 'hello',
      createdAt: fixedDate,
    });
  });
  it.each(['image/png', 'image/jpeg', 'image/webp'])(
    'uploads exact binary bytes and embeds a %s image',
    async (type) => {
      const data = image({ type });
      await service.createPost(session.accessJwt, session.did, 'caption', data);
      expect(agent.uploadBlob).toHaveBeenCalledWith(new Uint8Array([0, 128, 255]), {
        mimeType: type,
        encoding: 'image/jpeg',
      });
      expect(agent.post).toHaveBeenCalledWith({
        $type: 'app.bsky.feed.post',
        text: 'caption',
        createdAt: fixedDate,
        embed: { $type: 'app.bsky.embed.images', images: [{ alt: 'demo.png', image: blob }] },
      });
      expect(agent.resumeSession.mock.invocationCallOrder[0]).toBeLessThan(
        agent.uploadBlob.mock.invocationCallOrder[0],
      );
      expect(agent.uploadBlob.mock.invocationCallOrder[0]).toBeLessThan(
        agent.post.mock.invocationCallOrder[0],
      );
    },
  );
  it.each([undefined, '', null])(
    'uses fallback alt text when the image name is %p and permits image-only posts',
    async (name) => {
      await service.createPost(session.accessJwt, session.did, undefined, image({ name }));
      expect(agent.post.mock.calls[0][0]).toMatchObject({
        text: '',
        embed: { images: [{ alt: 'Image', image: blob }] },
      });
    },
  );
  it.each([undefined, null, 'bytes', new Uint8Array([1])])(
    'rejects non-Buffer image data %p without uploading or posting',
    async (data) => {
      await expect(
        service.createPost(session.accessJwt, session.did, '', image({ data })),
      ).rejects.toThrow(TypeError);
      expect(agent.uploadBlob).not.toHaveBeenCalled();
      expect(agent.post).not.toHaveBeenCalled();
    },
  );
  it.each([undefined, null, '', 42])('rejects invalid MIME type %p', async (type) => {
    await expect(
      service.createPost(session.accessJwt, session.did, '', image({ type })),
    ).rejects.toThrow('Invalid or missing MIME type');
    expect(agent.uploadBlob).not.toHaveBeenCalled();
    expect(agent.post).not.toHaveBeenCalled();
  });
  it('rejects GIF uploads without publishing', async () => {
    await expect(
      service.createPost(session.accessJwt, session.did, '', image({ type: 'image/gif' })),
    ).rejects.toThrow('GIF files are temporarily not supported');
    expect(agent.uploadBlob).not.toHaveBeenCalled();
    expect(agent.post).not.toHaveBeenCalled();
  });
  it.each([{}, { data: undefined }, { data: {} }, { data: { blob: null } }])(
    'does not publish after missing blob response %p',
    async (response) => {
      agent.uploadBlob.mockResolvedValue(response);
      await expect(service.createPost(session.accessJwt, session.did, '', image())).rejects.toThrow(
        'No blob reference',
      );
      expect(agent.post).not.toHaveBeenCalled();
    },
  );
  it.each(['resumeSession', 'uploadBlob', 'post'])(
    'preserves %s errors and does not continue after a failure',
    async (method) => {
      const error = new Error(`${method} failed`);
      agent[method].mockRejectedValue(error);
      await expect(
        service.createPost(session.accessJwt, session.did, 'caption', image()),
      ).rejects.toBe(error);
      if (method === 'resumeSession') expect(agent.uploadBlob).not.toHaveBeenCalled();
      if (method !== 'post') expect(agent.post).not.toHaveBeenCalled();
      expect(console.error).toHaveBeenCalledWith('[Bluesky] Post creation failed:', error.message);
    },
  );
});

const feedItem = (overrides = {}) => ({
  post: {
    record: { text: 'sample', createdAt: fixedDate },
    uri: 'at://test/post/1',
    cid: 'feed-cid',
    ...overrides,
  },
});
const loadMedia = async (embed) => {
  agent.getAuthorFeed.mockResolvedValue({ data: { feed: [feedItem({ embed })] } });
  const result = await service.getPosts(session.accessJwt, session.did);
  return result.posts[0].media;
};
describe('getPosts', () => {
  it.each([
    ['', session.did],
    [session.accessJwt, ''],
  ])('rejects missing session input', async (token, did) => {
    await expect(service.getPosts(token, did)).rejects.toThrow('Access JWT and DID are required');
    expect(BskyAgent).not.toHaveBeenCalled();
  });
  it('requests the user feed with a limit of 50 and returns an empty result', async () => {
    await expect(service.getPosts(session.accessJwt, session.did)).resolves.toEqual({
      success: true,
      posts: [],
    });
    expectAgent();
    expectResume();
    expect(agent.getAuthorFeed).toHaveBeenCalledWith({ actor: session.did, limit: 50 });
  });
  it('keeps feed order and projects post fields with count defaults', async () => {
    agent.getAuthorFeed.mockResolvedValue({
      data: {
        feed: [
          feedItem({ likeCount: 7, repostCount: 3 }),
          feedItem({ uri: 'second', likeCount: null, repostCount: 0 }),
        ],
      },
    });
    const { posts } = await service.getPosts(session.accessJwt, session.did);
    expect(posts).toEqual([
      {
        text: 'sample',
        uri: 'at://test/post/1',
        cid: 'feed-cid',
        createdAt: fixedDate,
        likeCount: 7,
        repostCount: 3,
        media: [],
      },
      {
        text: 'sample',
        uri: 'second',
        cid: 'feed-cid',
        createdAt: fixedDate,
        likeCount: 0,
        repostCount: 0,
        media: [],
      },
    ]);
  });
  it('maps each embedded image and prioritizes images over external embeds', async () => {
    const images = [
      { alt: 'first', fullsize: 'full1', thumb: 'thumb1' },
      { alt: 'second', fullsize: 'full2', thumb: 'thumb2' },
    ];
    await expect(
      loadMedia({ images, external: { uri: 'https://test.invalid/a.gif' } }),
    ).resolves.toEqual(
      images.map((img) => ({ type: 'image', alt: img.alt, url: img.fullsize, thumb: img.thumb })),
    );
  });
  it.each([
    { mime: 'image/gif' },
    { uri: 'https://test.invalid/a.GIF' },
    { uri: 'https://giphy.com/a' },
    { uri: 'https://tenor.com/a' },
  ])('recognizes GIF media via %p', async (match) => {
    const external = { uri: 'https://test.invalid/media', thumb: 'thumb', title: 'gif', ...match };
    await expect(loadMedia({ images: [], external })).resolves.toEqual([
      { type: 'gif', url: external.uri, thumb: 'thumb', title: 'gif' },
    ]);
  });
  it.each([
    { mime: 'video/mp4' },
    { uri: 'https://test.invalid/a.MP4' },
    { uri: 'https://test.invalid/a.webm' },
    { uri: 'https://test.invalid/a.mov' },
  ])('recognizes video media via %p', async (match) => {
    const external = {
      uri: 'https://test.invalid/media',
      thumb: 'thumb',
      title: 'video',
      ...match,
    };
    await expect(loadMedia({ external })).resolves.toEqual([
      { type: 'video', url: external.uri, thumb: 'thumb', title: 'video' },
    ]);
  });
  it.each([
    { mime: 'image/png' },
    { uri: 'https://test.invalid/a.JPG' },
    { uri: 'https://test.invalid/a.jpeg' },
    { uri: 'https://test.invalid/a.png' },
    { uri: 'https://test.invalid/a.webp' },
  ])('recognizes external images via %p', async (match) => {
    const external = {
      uri: 'https://test.invalid/media',
      thumb: 'thumb',
      title: 'title',
      ...match,
    };
    await expect(loadMedia({ external })).resolves.toEqual([
      { type: 'image', url: external.uri, thumb: 'thumb', alt: 'title' },
    ]);
  });
  it('defaults external image thumbnail and alt text', async () => {
    await expect(loadMedia({ external: { uri: 'https://test.invalid/a.png' } })).resolves.toEqual([
      {
        type: 'image',
        url: 'https://test.invalid/a.png',
        thumb: 'https://test.invalid/a.png',
        alt: 'External image',
      },
    ]);
  });
  it.each([
    undefined,
    {},
    { images: [] },
    { external: {} },
    { external: { mime: 'text/html', uri: 'https://test.invalid/page' } },
  ])('ignores absent or unsupported media %p', async (embed) => {
    await expect(loadMedia(embed)).resolves.toEqual([]);
  });
  it.each(['resumeSession', 'getAuthorFeed'])('preserves %s failure', async (method) => {
    const error = new Error(`${method} failed`);
    agent[method].mockRejectedValue(error);
    await expect(service.getPosts(session.accessJwt, session.did)).rejects.toBe(error);
    if (method === 'resumeSession') expect(agent.getAuthorFeed).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith('[Bluesky] Posts retrieval failed:', error.message);
  });
});

describe('deletePost', () => {
  it.each([
    ['', session.did, 'uri'],
    [session.accessJwt, '', 'uri'],
    [session.accessJwt, session.did, ''],
  ])('requires all session and URI fields', async (token, did, uri) => {
    await expect(service.deletePost(token, did, uri)).rejects.toThrow(
      'Access JWT, DID, and URI are required',
    );
    expect(BskyAgent).not.toHaveBeenCalled();
  });
  it('resumes the session before deleting the requested URI', async () => {
    await expect(
      service.deletePost(session.accessJwt, session.did, 'at://test/post/1'),
    ).resolves.toEqual({ success: true });
    expectAgent();
    expectResume();
    expect(agent.deletePost).toHaveBeenCalledWith('at://test/post/1');
    expect(agent.resumeSession.mock.invocationCallOrder[0]).toBeLessThan(
      agent.deletePost.mock.invocationCallOrder[0],
    );
  });
  it.each(['resumeSession', 'deletePost'])('preserves %s failure', async (method) => {
    const error = new Error(`${method} failed`);
    agent[method].mockRejectedValue(error);
    await expect(service.deletePost(session.accessJwt, session.did, 'uri')).rejects.toBe(error);
    if (method === 'resumeSession') expect(agent.deletePost).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith('[Bluesky] Post deletion failed:', error.message);
  });
});

describe('refreshSession wrapper', () => {
  it('passes the refresh token to the SDK and projects session tokens', async () => {
    await expect(service.refreshSession('fake-refresh')).resolves.toEqual({
      accessJwt: 'fake-access',
      refreshJwt: 'fake-refresh',
    });
    expectAgent();
    expect(agent.resumeSession).toHaveBeenCalledWith({ refreshJwt: 'fake-refresh' });
  });
  it('replaces SDK failures with the public refresh error', async () => {
    const error = new Error('sensitive backend detail');
    agent.resumeSession.mockRejectedValue(error);
    await expect(service.refreshSession('fake-refresh')).rejects.toThrow(
      'Failed to refresh session',
    );
    expect(console.error).toHaveBeenCalledWith('[Bluesky] Session refresh error:', error);
  });
  it('returns the same public error when the SDK leaves no session', async () => {
    agent.session = undefined;
    await expect(service.refreshSession('fake-refresh')).rejects.toThrow(
      'Failed to refresh session',
    );
  });
});
