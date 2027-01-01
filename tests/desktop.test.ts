import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import websocket from '@fastify/websocket';
import { once } from 'node:events';
import { registerDesktopGateway } from '../server/desktop-gateway.ts';

test('desktop gateway protects assets and APIs, rejects foreign hosts/origins, and consumes launch once', async (t) => {
  const token = randomBytes(32).toString('hex');
  const app = Fastify();
  await app.register(cookie);
  await app.register(websocket);
  registerDesktopGateway(app, token);
  app.get('/', async () => 'Trestl');
  app.get('/api/data', async () => ({ private: true }));
  app.get('/api/live', { websocket: true }, (socket) => {
    socket.on('message', (data) => socket.send(data));
  });
  app.put('/api/v1/admin/authentication', async () => ({ changed: true }));
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => app.close());
  const host = new URL(origin).host;
  const request = (url: string, headers: Record<string, string> = {}) =>
    app.inject({ url, headers: { host, ...headers } });
  assert.equal((await request('/')).statusCode, 403);
  assert.equal((await request('/api/data')).statusCode, 403);
  assert.equal((await request('/__desktop/launch?token=wrong')).statusCode, 403);
  assert.equal(
    (await request(`/__desktop/launch?token=${token}`, { origin: 'https://evil.test' })).statusCode,
    403,
  );
  const launch = await request(`/__desktop/launch?token=${token}`);
  // Not a redirect: after the bundled start page that would be a cross-site request, which
  // the webview sends without the strict cookie.
  assert.equal(launch.statusCode, 200);
  assert.match(launch.body, /<meta http-equiv="refresh" content="0;url=\/">/);
  assert.equal(launch.headers['referrer-policy'], 'no-referrer');
  assert.ok(
    launch.headers['content-security-policy']?.includes(`connect-src 'self' ws://${host};`),
  );
  assert.equal(launch.cookies[0].httpOnly, true);
  assert.equal(launch.cookies[0].sameSite, 'Strict');
  const session = `${launch.cookies[0].name}=${launch.cookies[0].value}`;
  await assert.rejects(app.injectWS('/api/live', { headers: { host, origin } }), /403/);
  await assert.rejects(
    app.injectWS('/api/live', { headers: { host, origin: 'https://evil.test', cookie: session } }),
    /403/,
  );
  const socket = await app.injectWS('/api/live', { headers: { host, origin, cookie: session } });
  try {
    const received = once(socket, 'message');
    socket.send('desktop canvas connection');
    assert.equal(String((await received)[0]), 'desktop canvas connection');
  } finally {
    socket.terminate();
  }
  assert.equal((await request(`/__desktop/launch?token=${token}`)).statusCode, 403);
  assert.equal((await request('/api/data', { cookie: session })).statusCode, 200);
  assert.equal(
    (await request('/api/data', { cookie: session, host: 'evil.test' })).statusCode,
    403,
  );
  assert.equal(
    (await request('/api/data', { cookie: session, origin: 'http://127.0.0.1:1' })).statusCode,
    403,
  );
  assert.equal(
    (await request('/api/data', { cookie: session, 'sec-fetch-site': 'cross-site' })).statusCode,
    403,
  );
  assert.equal((await request('/api/data', { cookie: 'trestl_desktop=stale' })).statusCode, 403);
  assert.equal(
    (
      await app.inject({
        method: 'PUT',
        url: '/api/v1/admin/authentication',
        headers: { host, cookie: session },
      })
    ).statusCode,
    400,
  );
});

test('desktop gateway admits local tools with a token, never browsers or foreign hosts', async (t) => {
  const token = randomBytes(32).toString('hex');
  const app = Fastify();
  await app.register(cookie);
  registerDesktopGateway(app, token);
  app.get('/', async () => 'Trestl');
  app.get('/api/v1/items', async () => ({ data: [] }));
  app.post('/mcp', async () => ({ jsonrpc: '2.0', id: 1, result: {} }));
  app.post('/cli-auth/device', async () => ({ started: true }));
  app.post('/cli-auth/token', async () => ({ error: 'authorization_pending' }));
  app.get('/cli-auth/device', async () => ({ wrong: true }));
  app.get('/cli-login', async () => 'Single-page app');
  app.put('/api/v1/admin/authentication', async () => ({ changed: true }));
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => app.close());
  const { host, port } = new URL(origin);
  const bearer = { authorization: 'Bearer ep_local-tool-token' };
  const send = (method: 'GET' | 'POST' | 'PUT', url: string, headers: Record<string, string>) =>
    app.inject({
      method,
      url,
      headers: { host, ...headers },
      ...(method === 'GET' ? {} : { payload: {} }),
    });

  // CLI, MCP clients and scripts: loopback host, a bearer token, no browser headers.
  assert.equal((await send('GET', '/api/v1/items', bearer)).statusCode, 200);
  assert.equal((await send('POST', '/mcp', bearer)).statusCode, 200);
  assert.equal(
    (await send('GET', '/api/v1/items', { ...bearer, host: `localhost:${port}` })).statusCode,
    200,
  );
  assert.equal((await send('POST', '/cli-auth/device', {})).statusCode, 200);
  assert.equal((await send('POST', '/cli-auth/token', {})).statusCode, 200);
  assert.equal(
    (await send('PUT', '/api/v1/admin/authentication', bearer)).statusCode,
    400,
    'tokens cannot switch a desktop installation to external sign-in',
  );

  // Everything else still needs the window's cookie.
  for (const [method, url, headers] of [
    ['GET', '/api/v1/items', {}],
    ['GET', '/api/v1/items', { authorization: 'Basic abc' }],
    ['GET', '/', bearer],
    ['GET', '/cli-auth/device', {}],
    ['GET', '/api/v1/items', { ...bearer, host: 'evil.test' }],
    ['GET', '/api/v1/items', { ...bearer, host: `127.0.0.1:${Number(port) + 1}` }],
    ['GET', '/api/v1/items', { ...bearer, origin: 'https://evil.test' }],
    ['GET', '/api/v1/items', { ...bearer, origin }],
    ['GET', '/api/v1/items', { ...bearer, 'sec-fetch-site': 'same-site' }],
    ['POST', '/mcp', { ...bearer, origin: `http://localhost:${port}` }],
    ['POST', '/cli-auth/device', { origin: 'https://evil.test' }],
    ['POST', '/cli-auth/device', { 'sec-fetch-site': 'cross-site' }],
    ['POST', '/cli-auth/token', { host: 'evil.test' }],
  ] as const)
    assert.equal(
      (await send(method, url, headers)).statusCode,
      403,
      `${method} ${url} ${JSON.stringify(headers)}`,
    );

  // A browser that opens the CLI sign-in link is sent back to the app window.
  const page = await send('GET', '/cli-login?code=ABCD-EFGH', { 'sec-fetch-site': 'none' });
  assert.equal(page.statusCode, 200);
  assert.match(page.headers['content-type'] as string, /text\/html/);
  assert.match(page.body, /Approve it there/);
  assert.equal(
    (await send('GET', '/cli-login?code=ABCD-EFGH', { 'sec-fetch-site': 'cross-site' })).statusCode,
    403,
  );
  const launch = await send('GET', `/__desktop/launch?token=${token}`, {});
  const session = `${launch.cookies[0].name}=${launch.cookies[0].value}`;
  assert.equal(
    (await send('GET', '/cli-login?code=ABCD-EFGH', { cookie: session })).body,
    'Single-page app',
  );
});
