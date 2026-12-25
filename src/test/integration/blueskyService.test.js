const nock = require('nock');

const globalKeys = ['fetch', 'Headers', 'Request', 'Response', 'FormData', 'Blob'];
const originalGlobals = Object.fromEntries(
  globalKeys.map((key) => [key, Object.getOwnPropertyDescriptor(global, key)]),
);
let service;
beforeAll(() => {
  const interceptedFetch = global.fetch;
  // The real service and installed SDK run; only HTTP is intercepted.
  service = require('../../services/blueskyService');
  // Nock 14 requires native web types. This tests SDK protocol behavior,
  // not the service's node-fetch/global-polyfill compatibility.
  global.fetch = interceptedFetch;
  globalKeys
    .filter((key) => key !== 'fetch')
    .forEach((key) => {
      if (originalGlobals[key]) Object.defineProperty(global, key, originalGlobals[key]);
    });
});

const origin = 'https://bsky.social';
const did = 'did:plc:abcdefghijklmnopqrstuvwxyz';
const handle = 'review-test.invalid';
const accessJwt = 'fake-access-token';
const refreshJwt = 'fake-refresh-token';
const uri = `at://${did}/app.bsky.feed.post/test-record`;
const cid = 'bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku';
const auth = { authorization: `Bearer ${accessJwt}` };
const sessionBody = { did, handle, accessJwt, refreshJwt, active: true };
const xrpc = (method) => `/xrpc/${method}`;
const resume = () =>
  nock(origin, { reqheaders: auth })
    .get(xrpc('com.atproto.server.getSession'))
    .reply(200, { did, handle, active: true });
const postScope = (check) =>
  nock(origin, { reqheaders: auth })
    .post(xrpc('com.atproto.repo.createRecord'), check)
    .reply(200, { uri, cid });

beforeEach(() => {
  nock.disableNetConnect();
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  const pending = nock.pendingMocks();
  nock.cleanAll();
  nock.enableNetConnect();
  jest.restoreAllMocks();
  expect(pending).toEqual([]);
});
afterAll(() => {
  globalKeys.forEach((key) => {
    if (originalGlobals[key]) Object.defineProperty(global, key, originalGlobals[key]);
    else delete global[key];
  });
});

describe('Bluesky service with the real SDK and intercepted HTTP', () => {
  it('logs in through createSession and projects the actual SDK session', async () => {
    nock(origin)
      .post(xrpc('com.atproto.server.createSession'), {
        identifier: handle,
        password: 'fake-app-password',
      })
      .reply(200, sessionBody);
    await expect(service.login(handle, 'fake-app-password')).resolves.toEqual({
      did,
      accessJwt,
      refreshJwt,
    });
  });
  it('propagates rejected login credentials from HTTP', async () => {
    nock(origin)
      .post(xrpc('com.atproto.server.createSession'))
      .reply(401, { error: 'AuthenticationRequired', message: 'Invalid credentials' });
    await expect(service.login(handle, 'wrong')).rejects.toThrow('Invalid credentials');
  });
  it('resumes a session before posting a text record with the expected repo and collection', async () => {
    resume();
    postScope(
      (body) =>
        body.repo === did &&
        body.collection === 'app.bsky.feed.post' &&
        body.record.text === 'hello from isolated test' &&
        body.record.$type === 'app.bsky.feed.post' &&
        !body.record.embed &&
        Number.isFinite(Date.parse(body.record.createdAt)),
    );
    await expect(service.createPost(accessJwt, did, 'hello from isolated test')).resolves.toEqual({
      success: true,
      uri,
      cid,
    });
  });
  it('uploads exact JPEG bytes before publishing the returned blob reference', async () => {
    resume();
    const bytes = Buffer.from([0, 128, 255, 10]);
    nock(origin, { reqheaders: { ...auth, 'content-type': 'image/jpeg' } })
      .post(xrpc('com.atproto.repo.uploadBlob'), bytes)
      .reply(200, {
        blob: { $type: 'blob', ref: { $link: cid }, mimeType: 'image/jpeg', size: bytes.length },
      });
    postScope(
      (body) =>
        body.record.text === 'caption' &&
        body.record.embed.$type === 'app.bsky.embed.images' &&
        body.record.embed.images[0].alt === 'sample.jpg' &&
        body.record.embed.images[0].image.ref.$link === cid,
    );
    await expect(
      service.createPost(accessJwt, did, 'caption', {
        data: bytes,
        type: 'image/jpeg',
        name: 'sample.jpg',
      }),
    ).resolves.toEqual({ success: true, uri, cid });
  });
  it('publishes an image-only post with fallback alt text', async () => {
    resume();
    const bytes = Buffer.from('image fixture');
    nock(origin)
      .post(xrpc('com.atproto.repo.uploadBlob'), bytes)
      .reply(200, {
        blob: { $type: 'blob', ref: { $link: cid }, mimeType: 'image/jpeg', size: bytes.length },
      });
    postScope((body) => body.record.text === '' && body.record.embed.images[0].alt === 'Image');
    await expect(
      service.createPost(accessJwt, did, undefined, { data: bytes, type: 'image/jpeg' }),
    ).resolves.toEqual({ success: true, uri, cid });
  });
  it('does not upload or publish when HTTP session validation fails', async () => {
    nock(origin)
      .get(xrpc('com.atproto.server.getSession'))
      .reply(401, { error: 'ExpiredToken', message: 'Session expired' });
    await expect(service.createPost(accessJwt, did, 'hello')).rejects.toThrow('Session expired');
  });
  it('does not publish when the image upload fails', async () => {
    resume();
    nock(origin)
      .post(xrpc('com.atproto.repo.uploadBlob'))
      .reply(400, { error: 'InvalidRequest', message: 'Image rejected' });
    await expect(
      service.createPost(accessJwt, did, '', { data: Buffer.from('image'), type: 'image/png' }),
    ).rejects.toThrow('Image rejected');
  });
  it('propagates a record-creation failure after session validation', async () => {
    resume();
    nock(origin)
      .post(xrpc('com.atproto.repo.createRecord'))
      .reply(400, { error: 'InvalidRequest', message: 'Record rejected' });
    await expect(service.createPost(accessJwt, did, 'hello')).rejects.toThrow('Record rejected');
  });
  it('retrieves the author feed with authentication, actor and limit query parameters', async () => {
    resume();
    nock(origin, { reqheaders: auth })
      .get(xrpc('app.bsky.feed.getAuthorFeed'))
      .query({ actor: did, limit: 50 })
      .reply(200, { feed: [] });
    await expect(service.getPosts(accessJwt, did)).resolves.toEqual({ success: true, posts: [] });
  });
  it('maps actual SDK feed data into post and image results', async () => {
    resume();
    const createdAt = '2026-12-03T12:00:00.000Z';
    nock(origin)
      .get(xrpc('app.bsky.feed.getAuthorFeed'))
      .query({ actor: did, limit: 50 })
      .reply(200, {
        feed: [
          {
            post: {
              uri,
              cid,
              author: { did, handle },
              record: { $type: 'app.bsky.feed.post', text: 'saved post', createdAt },
              indexedAt: createdAt,
              likeCount: 4,
              repostCount: 2,
              embed: {
                $type: 'app.bsky.embed.images#view',
                images: [
                  {
                    alt: 'demo',
                    fullsize: 'https://images.invalid/full.png',
                    thumb: 'https://images.invalid/thumb.png',
                    aspectRatio: { width: 1, height: 1 },
                  },
                ],
              },
            },
          },
        ],
      });
    await expect(service.getPosts(accessJwt, did)).resolves.toEqual({
      success: true,
      posts: [
        {
          text: 'saved post',
          uri,
          cid,
          createdAt,
          likeCount: 4,
          repostCount: 2,
          media: [
            {
              type: 'image',
              alt: 'demo',
              url: 'https://images.invalid/full.png',
              thumb: 'https://images.invalid/thumb.png',
            },
          ],
        },
      ],
    });
  });
  it('propagates author-feed errors', async () => {
    resume();
    nock(origin)
      .get(xrpc('app.bsky.feed.getAuthorFeed'))
      .query(true)
      .reply(400, { error: 'InvalidRequest', message: 'Feed unavailable' });
    await expect(service.getPosts(accessJwt, did)).rejects.toThrow('Feed unavailable');
  });
  it('deletes the specified record through the SDK repo endpoint', async () => {
    resume();
    nock(origin, { reqheaders: auth })
      .post(xrpc('com.atproto.repo.deleteRecord'), {
        repo: did,
        collection: 'app.bsky.feed.post',
        rkey: 'test-record',
      })
      .reply(200, {});
    await expect(service.deletePost(accessJwt, did, uri)).resolves.toEqual({ success: true });
  });
  it('propagates deletion failures without reporting success', async () => {
    resume();
    nock(origin)
      .post(xrpc('com.atproto.repo.deleteRecord'))
      .reply(400, { error: 'InvalidRequest', message: 'Cannot delete record' });
    await expect(service.deletePost(accessJwt, did, uri)).rejects.toThrow('Cannot delete record');
  });
});
