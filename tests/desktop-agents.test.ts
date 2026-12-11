import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createApp } from '../server/app.ts';

test('desktop service: a local CLI signs in through the app window, then agents use the API and MCP', async (t) => {
  const desktopToken = randomBytes(32).toString('hex');
  const shown: unknown[][] = [];
  const app = await createApp({
    dataDir: ':memory:',
    integrations: false,
    proxyAuth: null,
    desktopToken,
    onDesktopCliLogin: (...args: unknown[]) => shown.push(args),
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
  // The window comes forward, but is not told the code: the person must type it.
  assert.deepEqual(shown, [[]], 'the window is asked to show the request, without its code');
  // Another program asking right after does not pop the window again (nor stack a dialog).
  const other = await cli('/cli-auth/device', {
    name: 'Totally your laptop',
    scope: 'write',
    challenge: createHash('sha256')
      .update(randomBytes(32).toString('base64url'))
      .digest('base64url'),
  });
  assert.equal(other.statusCode, 200, other.body);
  assert.equal(shown.length, 1);
  const poll = () => cli('/cli-auth/token', { deviceCode: device.deviceCode, verifier });
  assert.equal((await poll()).json().error, 'authorization_pending');

  // Approval happens in the window, with its signed-in session and the code the person typed.
  const wrong = await window('POST', '/api/v1/auth/cli/approve', { code: 'ABCD-EFGH' }, cookies);
  assert.equal(wrong.statusCode, 404, wrong.body);
  const looked = await window('GET', `/api/v1/auth/cli/${device.userCode}`, undefined, cookies);
  assert.equal(looked.json().name, 'Agent laptop');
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
    url: '/mcp',
    headers: {
      host: `localhost:${port}`,
      authorization,
      accept: 'application/json, text/event-stream',
    },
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
  assert.equal(mcp.json().result.structuredContent.item.title, 'Captured by an agent');

  // The CLI checks that the listener is this desktop app before it sends a token.
  const { desktopIdentityProof } = await import('../server/desktop-gateway.ts');
  const previousSecret = process.env.APP_SECRET;
  process.env.APP_SECRET = 'd'.repeat(64);
  try {
    const nonce = randomBytes(32).toString('base64url');
    const proved = await cli('/__desktop/identity', { nonce });
    assert.equal(proved.statusCode, 200, proved.body);
    assert.equal(proved.json().proof, desktopIdentityProof('d'.repeat(64), Number(port), nonce));
    assert.notEqual(proved.json().proof, desktopIdentityProof('d'.repeat(64), 1234, nonce));
    assert.equal((await cli('/__desktop/identity', { nonce: 'short' })).statusCode, 400);
    // Browsers cannot ask.
    const browser = await app.inject({
      method: 'POST',
      url: '/__desktop/identity',
      headers: { host, origin: 'https://evil.example' },
      payload: { nonce },
    });
    assert.equal(browser.statusCode, 403);
  } finally {
    if (previousSecret === undefined) delete process.env.APP_SECRET;
    else process.env.APP_SECRET = previousSecret;
  }

  // Without the window's cookie, the token reaches nothing but the API.
  assert.equal((await app.inject({ url: '/', headers: { host, authorization } })).statusCode, 403);
  assert.equal(
    (await app.inject({ url: '/api/v1/auth/status', headers: { host } })).statusCode,
    403,
  );
});
