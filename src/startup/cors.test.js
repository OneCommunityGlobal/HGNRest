const { createServer } = require('http');
const express = require('express');
const request = require('supertest');
const configureCors = require('./cors');

const app = express();
configureCors(app);
app.use((error, _req, res, _next) => res.status(403).send(error.message));
const server = createServer(app);

beforeAll((done) => {
  server.listen(0, '127.0.0.1', done);
});

afterAll((done) => {
  server.close(done);
});

const preflight = (origin) =>
  request(server)
    .options('/api/bm/projects/507f1f77bcf86cd799439012/materials')
    .set('Origin', origin)
    .set('Access-Control-Request-Method', 'POST')
    .set('Access-Control-Request-Headers', 'content-type,authorization,idempotency-key');

test.each(['http://localhost:5173', 'https://dev.highestgood.com'])(
  'allows registration preflight from %s',
  async (origin) => {
    const response = await preflight(origin)
      .expect(204)
      .expect('Access-Control-Allow-Origin', origin)
      .expect('Access-Control-Allow-Credentials', 'true');
    expect(response.headers['access-control-allow-methods'].split(',')).toContain('POST');
    expect(response.headers['access-control-allow-headers'].toLowerCase().split(',')).toEqual(
      expect.arrayContaining(['content-type', 'authorization', 'idempotency-key']),
    );
  },
);

test('rejects preflight from a disallowed origin', async () => {
  const response = await preflight('https://dev.highestgood.com.example.org').expect(403);
  expect(response.text).toContain('CORS not allowed for origin');
  expect(response.headers['access-control-allow-origin']).toBeUndefined();
  expect(response.headers['access-control-allow-headers']).toBeUndefined();
});
