import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';
import { serverOnlyPath } from '../server/mcp/protocol.ts';
import { mcpApp } from './mcp-fixture.ts';

// Behind a sign-in proxy every request comes from the proxy's address. The paths it lets
// through without sign-in must not use up the app-wide 300 a minute of signed-in traffic.
process.env.APP_ORIGIN = 'https://trestl.example.test';
const proxy = '203.0.113.50';

/** Serves public/ and the single-page-app fallback the way server/index.ts serves dist/. */
const withStatic = (app: FastifyInstance) => {
  void app.register(fastifyStatic, { root: resolve('public'), prefix: '/' });
  app.setNotFoundHandler((request, reply) =>
    serverOnlyPath(request.url)
      ? reply.code(404).send({ error: 'not_found', message: 'Endpoint not found' })
      : reply.type('text/html').send('<!doctype html>'),
  );
};

const form = { 'content-type': 'application/x-www-form-urlencoded' };
const mcpHeaders = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
};

/** Each public endpoint, and how many requests its own limit admits per minute. */
const endpoints = [
  { method: 'GET', url: '/favicon.ico', limit: 3000 },
  { method: 'POST', url: '/oauth/token', headers: form, payload: 'grant_type=nope', limit: 120 },
  { method: 'POST', url: '/oauth/revoke', headers: form, payload: 'x=1', limit: 60 },
  { method: 'OPTIONS', url: '/oauth/token', limit: 300 },
  { method: 'OPTIONS', url: '/oauth/revoke', limit: 300 },
  { method: 'OPTIONS', url: '/oauth/register', limit: 300 },
  { method: 'OPTIONS', url: '/mcp', limit: 300 },
  { method: 'GET', url: '/mcp', limit: 300 },
  { method: 'DELETE', url: '/mcp', limit: 300 },
  // Failed authentication: the MCP limiter's 30 a minute per address.
  { method: 'POST', url: '/mcp', headers: mcpHeaders, payload: '{}', limit: 30 },
  // Methods without a route reach the static files; they count in one public bucket.
  { method: 'GET', url: '/oauth/token', limit: 300 },
] as const;

test('public endpoints have their own limits and leave the app-wide one to /api', async () => {
  const { app, auth } = await mcpApp({ beforeReady: withStatic });
  try {
    let apiCalls = 0;
    const api = async () => {
      apiCalls++;
      return app.inject({
        url: '/api/v1/projects',
        remoteAddress: proxy,
        headers: { authorization: auth.writer },
      });
    };
    for (const { limit, ...request } of endpoints) {
      const label = `${request.method} ${request.url}`;
      const statuses: number[] = [];
      const count = Math.min(limit, 300) + 10;
      for (let i = 0; i < count; i++)
        statuses.push((await app.inject({ ...request, remoteAddress: proxy })).statusCode);
      if (limit <= 300) {
        // Limited by its own bucket, at its own number.
        assert.ok(!statuses.slice(0, limit).includes(429), `${label} ${statuses.slice(0, limit)}`);
        assert.deepEqual(statuses.slice(limit), Array(count - limit).fill(429), label);
      } else assert.deepEqual(statuses, Array(count).fill(200), label);
      const after = await api();
      assert.equal(after.statusCode, 200, `/api after ${label}: ${after.body}`);
    }

    // The existing limits still hold: registration at 10 a minute per address.
    const registrations: number[] = [];
    for (let i = 0; i < 11; i++)
      registrations.push(
        (
          await app.inject({
            method: 'POST',
            url: '/oauth/register',
            remoteAddress: proxy,
            payload: { client_name: 'Flood', redirect_uris: ['http://127.0.0.1/callback'] },
          })
        ).statusCode,
      );
    assert.deepEqual(registrations, [...Array(10).fill(201), 429]);

    // The app-wide limit for /api is as before: 300 a minute per address.
    const earlier = apiCalls;
    let succeeded = 0;
    for (let i = 0; i < 310; i++) if ((await api()).statusCode === 200) succeeded++;
    assert.equal(succeeded, 300 - earlier);
    assert.equal((await api()).statusCode, 429);
  } finally {
    await app.close();
  }
});

test('the icons have a generous bucket of their own and stay small', async () => {
  const { app, auth } = await mcpApp({ beforeReady: withStatic });
  try {
    for (const url of ['/favicon.ico', '/favicon.png', '/favicon.svg', '/apple-touch-icon.png']) {
      const icon = await app.inject({ url, remoteAddress: proxy });
      assert.equal(icon.statusCode, 200, url);
      assert.ok(icon.rawPayload.length < 8 * 1024, `${url} is ${icon.rawPayload.length} bytes`);
    }
    const statuses: number[] = [];
    for (let i = 0; i < 3001; i++)
      statuses.push((await app.inject({ url: '/favicon.svg', remoteAddress: proxy })).statusCode);
    // 4 above plus 2996 here make 3000; the next one is over.
    assert.deepEqual(statuses.slice(0, 2996), Array(2996).fill(200));
    assert.deepEqual(statuses.slice(2996), Array(5).fill(429));
    const api = await app.inject({
      url: '/api/v1/projects',
      remoteAddress: proxy,
      headers: { authorization: auth.writer },
    });
    assert.equal(api.statusCode, 200, api.body);
  } finally {
    await app.close();
  }
});
