import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createApp } from '../server/app.ts';

test('desktop service: a local CLI signs in through the app window, then agents use the API and MCP', async (t) => {
  const desktopToken = randomBytes(32).toString('hex');
  const shown: string[] = [];
  const app = await createApp({
    dataDir: ':memory:',
    integrations: false,
    proxyAuth: null,
    desktopToken,
    onDesktopCliLogin: (code) => shown.push(code),
  });
  t.after(() => app.close());
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  const { host, port } = new URL(origin);
  const window = async (method: 'GET' | 'POST', url: string, payload?: object, cookies = '') =>
    app.inject({
      method,
      url,
      headers: { host, origin, cookie: cookies },
      ...(payload ? { payload } : {}),
    });

  // The native window launches, sets up the installation and stays signed in.
  const launch = await app.inject({
    url: `/__desktop/launch?token=${desktopToken}`,
    headers: { host },
  });
  assert.equal(launch.statusCode, 302);
  const desktopCookie = `trestl_desktop=${launch.cookies[0].value}`;
  const setup = await window(
    'POST',
    '/api/v1/auth/setup',
    {
      name: 'Desk owner',
      email: 'desk@example.test',
      password: 'desktop-password',
      seedDemo: false,
    },
    desktopCookie,
  );
  assert.equal(setup.statusCode, 201, setup.body);
  const session = setup.cookies.find((c) => c.name === 'trestl_session')!;
  const cookies = `${desktopCookie}; trestl_session=${session.value}`;

  // A CLI on this computer (no cookie, no browser headers) starts the pairing flow.
  const verifier = randomBytes(32).toString('base64url');
  const cli = (url: string, payload: object, cliHost = `localhost:${port}`) =>
    app.inject({ method: 'POST', url, headers: { host: cliHost }, payload });
  const started = await cli('/cli-auth/device', {
    name: 'Agent laptop',
    scope: 'write',
    challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  assert.equal(started.statusCode, 200, started.body);
  const device = started.json();
  assert.equal(device.approveIn, 'desktop');
  assert.equal(
    device.verificationUri,
    `http://localhost:${port}/cli-login?code=${device.userCode}`,
    'the verification URL matches the URL the CLI used',
  );
  assert.deepEqual(shown, [device.userCode], 'the window is asked to show the request');
  const poll = () => cli('/cli-auth/token', { deviceCode: device.deviceCode, verifier });
  assert.equal((await poll()).json().error, 'authorization_pending');

  // Approval happens in the window, with its signed-in session.
  const approved = await window(
    'POST',
    '/api/v1/auth/cli/approve',
    { code: device.userCode },
    cookies,
  );
  assert.equal(approved.statusCode, 200, approved.body);
  await new Promise((resolve) => setTimeout(resolve, 5100));
  const issued = await poll();
  assert.equal(issued.statusCode, 200, issued.body);
  const authorization = `Bearer ${issued.json().token}`;

  // The CLI token works for the REST API and MCP from local tools.
  const status = await app.inject({ url: '/api/v1/auth/status', headers: { host, authorization } });
  assert.equal(status.json().user.email, 'desk@example.test');
  const mcp = await app.inject({
    method: 'POST',
    url: '/api/v1/mcp',
    headers: { host: `localhost:${port}`, authorization },
    payload: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'create_work_item',
        arguments: { title: 'Captured by an agent', idempotencyKey: 'desktop-agent-1' },
      },
    },
  });
  assert.equal(mcp.statusCode, 200, mcp.body);
  assert.equal(mcp.json().result.isError, undefined, mcp.body);
  assert.equal(JSON.parse(mcp.json().result.content[0].text).title, 'Captured by an agent');

  // Without the window's cookie, the token reaches nothing but the API.
  assert.equal((await app.inject({ url: '/', headers: { host, authorization } })).statusCode, 403);
  assert.equal(
    (await app.inject({ url: '/api/v1/auth/status', headers: { host } })).statusCode,
    403,
  );
});
