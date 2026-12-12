import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createApp } from '../server/app.ts';
import type { FetchOptions } from '../server/oauth/clients.ts';
import type { AppContext } from '../server/context.ts';
import { cleanup } from '../server/oauth/grants.ts';
import { cookieOf, memberSession } from './installation-fixture.ts';

const origin = 'https://trestl.example.test';
process.env.APP_ORIGIN = origin;
delete process.env.OAUTH_ALLOW_PRIVATE_CLIENT_METADATA;
const resource = `${origin}/mcp`;
const loopback = 'http://127.0.0.1/callback';

const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};
const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString();

async function oauthApp(clientMetadata?: FetchOptions) {
  const app = await createApp({
    dataDir: ':memory:',
    integrations: false,
    proxyAuth: null,
    oauthClientMetadata: clientMetadata,
  });
  const setup = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    payload: {
      name: 'Owner',
      email: 'owner@example.test',
      password: 'owner-password-123',
      seedDemo: false,
      installationName: 'Acme',
    },
  });
  assert.equal(setup.statusCode, 201, setup.body);
  const owner = cookieOf(setup);
  const memberLogin = await memberSession(app, owner, {
    name: 'Member',
    email: 'member@example.test',
    password: 'member-password-123',
  });
  const member = cookieOf(memberLogin);
  const memberId = memberLogin.json().id as string;

  const register = async (body: object = {}, remoteAddress = '127.0.0.1') =>
    app.inject({
      method: 'POST',
      url: '/oauth/register',
      remoteAddress,
      payload: { client_name: 'Test app', redirect_uris: [loopback], ...body },
    });
  const authorizeQuery = (clientId: string, overrides: Record<string, string | null> = {}) => {
    const params = new URLSearchParams();
    const fields: Record<string, string | null> = {
      response_type: 'code',
      client_id: clientId,
      redirect_uri: 'http://127.0.0.1:5555/callback',
      code_challenge: pkce().challenge,
      code_challenge_method: 'S256',
      scope: 'read write offline_access',
      resource,
      state: 'state-123',
      ...overrides,
    };
    for (const [key, value] of Object.entries(fields)) if (value !== null) params.set(key, value);
    return params.toString();
  };
  const inspect = (query: string, cookie = owner) =>
    app.inject({
      method: 'GET',
      url: `/api/v1/oauth/authorize-request?${query}`,
      headers: { cookie },
    });
  const decide = (
    query: string,
    decision: 'approve' | 'deny',
    options: { cookie?: string; scope?: 'read' | 'write'; origin?: string | null } = {},
  ) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/oauth/authorize-request',
      headers: {
        cookie: options.cookie ?? owner,
        ...(options.origin === null ? {} : { origin: options.origin ?? origin }),
      },
      payload: { query, decision, ...(options.scope ? { scope: options.scope } : {}) },
    });
  const token = (fields: Record<string, string>, headers: Record<string, string> = {}) =>
    app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
      payload: form(fields),
    });
  /** Register, approve and exchange: a working connection. */
  const connect = async (
    options: { cookie?: string; scope?: 'read' | 'write'; requested?: string } = {},
  ) => {
    const client = (await register()).json().client_id as string;
    const { verifier, challenge } = pkce();
    const redirectUri = 'http://127.0.0.1:5555/callback';
    const query = authorizeQuery(client, {
      code_challenge: challenge,
      ...(options.requested ? { scope: options.requested } : {}),
    });
    const approved = await decide(query, 'approve', options);
    assert.equal(approved.statusCode, 200, approved.body);
    const code = new URL(approved.json().redirectTo).searchParams.get('code')!;
    const exchanged = await token({
      grant_type: 'authorization_code',
      code,
      client_id: client,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      resource,
    });
    assert.equal(exchanged.statusCode, 200, exchanged.body);
    return { ...exchanged.json(), client, code, verifier, redirectUri } as {
      client: string;
      code: string;
      verifier: string;
      redirectUri: string;
      access_token: string;
      refresh_token: string;
      scope: string;
    };
  };
  const api = (accessToken: string, url = '/api/v1/projects', method: 'GET' | 'POST' = 'GET') =>
    app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${accessToken}` },
      ...(method === 'POST' ? { payload: { title: 'From an app' } } : {}),
    });
  const db = (app as unknown as { context: AppContext }).context.db;
  return {
    app,
    db,
    owner,
    member,
    memberId,
    register,
    authorizeQuery,
    inspect,
    decide,
    token,
    connect,
    api,
  };
}

test('metadata documents come from the configured origin, never the Host header', async (t) => {
  const { app } = await oauthApp();
  t.after(() => app.close());
  for (const url of [
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-protected-resource/mcp',
  ]) {
    const response = await app.inject({ url, headers: { host: 'attacker.example' } });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['access-control-allow-origin'], '*');
    assert.deepEqual(response.json(), {
      resource,
      authorization_servers: [origin],
      scopes_supported: ['read', 'write'],
      bearer_methods_supported: ['header'],
      resource_name: 'Acme',
      resource_documentation: `${origin}/#/connect`,
    });
  }
  for (const url of [
    '/.well-known/oauth-authorization-server',
    '/.well-known/openid-configuration',
  ]) {
    const metadata = (await app.inject({ url, headers: { host: 'attacker.example' } })).json();
    assert.equal(metadata.issuer, origin);
    assert.equal(metadata.authorization_endpoint, `${origin}/oauth/authorize`);
    assert.equal(metadata.token_endpoint, `${origin}/oauth/token`);
    assert.equal(metadata.registration_endpoint, `${origin}/oauth/register`);
    assert.equal(metadata.revocation_endpoint, `${origin}/oauth/revoke`);
    assert.deepEqual(metadata.code_challenge_methods_supported, ['S256']);
    assert.deepEqual(metadata.token_endpoint_auth_methods_supported, ['none']);
    // Every connection gets a refresh token, so offline_access is not offered as a scope.
    assert.deepEqual(metadata.scopes_supported, ['read', 'write']);
    assert.equal(metadata.client_id_metadata_document_supported, true);
    assert.equal(metadata.authorization_response_iss_parameter_supported, true);
    assert.equal(metadata.service_documentation, `${origin}/#/connect`);
  }
  const preflight = await app.inject({ method: 'OPTIONS', url: '/oauth/token' });
  assert.equal(preflight.statusCode, 204);
  assert.equal(preflight.headers['access-control-allow-origin'], '*');
});

test('discovery documents are cacheable and outlast the app-wide rate limit', async (t) => {
  const { app } = await oauthApp();
  t.after(() => app.close());
  const urls = [
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-protected-resource/mcp',
    '/.well-known/oauth-authorization-server',
    '/.well-known/openid-configuration',
  ];
  // A busy client at one address has used up the app-wide 300 a minute.
  let limited = 0;
  for (let i = 0; i < 310; i++)
    if (
      (await app.inject({ url: '/api/v1/auth/status', remoteAddress: '198.51.100.9' }))
        .statusCode === 429
    )
      limited++;
  assert.ok(limited > 0);
  for (let i = 0; i < 100; i++)
    for (const url of urls) {
      const response = await app.inject({ url, remoteAddress: '198.51.100.9' });
      assert.equal(response.statusCode, 200, `${url} ${response.body}`);
      assert.equal(response.headers['cache-control'], 'public, max-age=300');
    }
});

test('OAuth is off without a configured origin, and on a public host over plain HTTP', async (t) => {
  const { app, owner } = await oauthApp();
  t.after(() => {
    process.env.APP_ORIGIN = origin;
    return app.close();
  });
  for (const value of ['', 'http://trestl.example.com']) {
    process.env.APP_ORIGIN = value;
    for (const url of [
      '/.well-known/oauth-protected-resource/mcp',
      '/.well-known/oauth-authorization-server',
    ])
      assert.equal((await app.inject({ url })).statusCode, 404, `${value} ${url}`);
    const registered = await app.inject({
      method: 'POST',
      url: '/oauth/register',
      payload: { redirect_uris: [loopback] },
    });
    assert.equal(registered.statusCode, 404);
    const info = await app.inject({ url: '/api/v1/mcp/info', headers: { cookie: owner } });
    assert.equal(info.json().oauth, false);
  }
  // Private hosts may use HTTP (a team network); the Connect page reports how far it reaches.
  process.env.APP_ORIGIN = 'http://trestl.lan:4317';
  assert.equal(
    (await app.inject({ url: '/.well-known/oauth-authorization-server' })).statusCode,
    200,
  );
  const info = await app.inject({ url: '/api/v1/mcp/info', headers: { cookie: owner } });
  assert.deepEqual(info.json(), {
    url: 'http://trestl.lan:4317/mcp',
    origin: 'http://trestl.lan:4317',
    oauth: true,
    desktop: false,
    https: false,
    reach: 'private',
    connectionDays: 30,
  });
  process.env.APP_ORIGIN = origin;
  const publicInfo = await app.inject({ url: '/api/v1/mcp/info', headers: { cookie: owner } });
  assert.deepEqual(publicInfo.json(), {
    url: resource,
    origin,
    oauth: true,
    desktop: false,
    https: true,
    reach: 'public',
    connectionDays: 30,
  });
  assert.equal((await app.inject({ url: '/api/v1/mcp/info' })).statusCode, 401);
  // The Connect page says how long a connection lasts, even before the first one.
  const previousDays = process.env.OAUTH_CONNECTION_DAYS;
  process.env.OAUTH_CONNECTION_DAYS = '7';
  try {
    const week = await app.inject({ url: '/api/v1/mcp/info', headers: { cookie: owner } });
    assert.equal(week.json().connectionDays, 7);
    const { connectionLifetime } = await import('../src/lib/connect.ts');
    assert.equal(
      connectionLifetime(week.json().connectionDays, []),
      'A connection ends 7 days after you approve it. The app then asks you to sign in again.',
    );
  } finally {
    if (previousDays === undefined) delete process.env.OAUTH_CONNECTION_DAYS;
    else process.env.OAUTH_CONNECTION_DAYS = previousDays;
  }
});

test('reach classifies loopback, private and public hosts', async () => {
  const { reachOf, isPublicAddress } = await import('../server/oauth/config.ts');
  for (const host of ['localhost', '127.0.0.1', '[::1]', 'app.localhost'])
    assert.equal(reachOf(host), 'loopback', host);
  for (const host of [
    '10.1.2.3',
    '172.20.0.1',
    '192.168.1.10',
    '100.64.0.1',
    '169.254.1.1',
    '[fd00::1]',
    '[fe80::1]',
    'nas.local',
    'trestl',
    'build.internal',
  ])
    assert.equal(reachOf(host), 'private', host);
  for (const host of ['trestl.example.com', '8.8.8.8', '[2606:4700::1111]'])
    assert.equal(reachOf(host), 'public', host);
  for (const address of [
    '0.0.0.0',
    '127.0.0.1',
    '10.0.0.1',
    '172.31.255.255',
    '192.168.0.1',
    '169.254.169.254',
    '100.100.100.100',
    '::1',
    '::',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    'fc00::1',
    'fe80::1',
    '64:ff9b::a00:1',
    '224.0.0.1',
    'not-an-address',
  ])
    assert.equal(isPublicAddress(address), false, address);
  for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111'])
    assert.equal(isPublicAddress(address), true, address);
});

test('every special-purpose address range is refused for client metadata hosts', async () => {
  const { isPublicAddress } = await import('../server/oauth/config.ts');
  for (const address of [
    '::127.0.0.1', // IPv4-compatible
    '::7f00:1',
    '::8.8.8.8',
    '::ffff:8.8.8.8', // IPv4-mapped, even of a public address
    '::ffff:0:a00:1', // IPv4-translated
    '::ffff:0:808:808',
    '64:ff9b::a9fe:a9fe', // NAT64
    '64:ff9b:1::1',
    '2002:7f00:1::', // 6to4
    '2001::1', // Teredo
    '2001:2::1',
    '100::1',
    '100:0:0:1::1',
    '2620:4f:8000::1',
    '3fff::1',
    '5f00::1',
    'fec0::1',
    'ff02::1',
    'fe80::1%en0',
    '100.64.0.1',
    '192.0.0.9',
    '192.31.196.1',
    '192.52.193.1',
    '192.88.99.1',
    '192.175.48.1',
    '198.18.0.1',
    '198.19.255.255',
    '240.0.0.1',
    '255.255.255.255',
  ])
    assert.equal(isPublicAddress(address), false, address);
  for (const address of ['8.8.8.8', '1.1.1.1', '2001:4860:4860::8888', '2606:4700::1111'])
    assert.equal(isPublicAddress(address), true, address);
});

test('dynamic registration validates metadata and only registers public clients', async (t) => {
  const { app, register } = await oauthApp();
  t.after(() => app.close());
  const ok = await register({
    client_name: 'Claude\u0000 Code‮',
    redirect_uris: [loopback, 'https://app.example.com/callback'],
    client_uri: 'https://app.example.com',
    logo_uri: 'https://app.example.com/logo.png',
    token_endpoint_auth_method: 'none',
  });
  assert.equal(ok.statusCode, 201, ok.body);
  const body = ok.json();
  assert.equal(typeof body.client_id, 'string');
  assert.ok(!body.client_id.startsWith('https://'));
  assert.equal(typeof body.client_id_issued_at, 'number');
  assert.equal(body.client_name, 'Claude Code');
  assert.deepEqual(body.redirect_uris, [loopback, 'https://app.example.com/callback']);
  assert.equal(body.token_endpoint_auth_method, 'none');
  assert.deepEqual(body.grant_types, ['authorization_code', 'refresh_token']);
  assert.equal(body.client_secret, undefined);
  assert.equal(ok.headers['access-control-allow-origin'], '*');

  const refusals: [object, string][] = [
    [{ redirect_uris: [] }, 'invalid_redirect_uri'],
    [{ redirect_uris: undefined }, 'invalid_redirect_uri'],
    [{ redirect_uris: ['http://app.example.com/callback'] }, 'invalid_redirect_uri'],
    [{ redirect_uris: ['microsoft-edge:https://evil.example/cb'] }, 'invalid_redirect_uri'],
    [{ redirect_uris: ['javascript:alert(1)', 'data:text/html,x'] }, 'invalid_redirect_uri'],
    [{ redirect_uris: ['https://app.example.com/cb#frag'] }, 'invalid_redirect_uri'],
    [{ redirect_uris: ['https://user:pw@app.example.com/cb'] }, 'invalid_redirect_uri'],
    [
      { redirect_uris: Array.from({ length: 11 }, (_, i) => `https://a.example/${i}`) },
      'invalid_redirect_uri',
    ],
    [
      { redirect_uris: Array.from({ length: 21 }, () => 'https://a.example/cb') },
      'invalid_redirect_uri',
    ],
    [{ token_endpoint_auth_method: 'client_secret_basic' }, 'invalid_client_metadata'],
    [{ grant_types: ['client_credentials'] }, 'invalid_client_metadata'],
    [{ response_types: ['token'] }, 'invalid_client_metadata'],
    [{ client_uri: 'javascript:alert(1)' }, 'invalid_client_metadata'],
  ];
  for (const [index, [input, error]] of refusals.entries()) {
    // Registration is limited to 10 a minute per address; spread these over addresses.
    const response = await register(input, `192.0.2.${index + 10}`);
    assert.equal(response.statusCode, 400, JSON.stringify(input));
    assert.equal(response.json().error, error, JSON.stringify(input));
  }
});

test('registration is rate limited per address and stores nothing until someone approves', async (t) => {
  const { app, db, register, authorizeQuery, inspect, decide } = await oauthApp();
  t.after(() => app.close());
  const count = async () =>
    Number((await db.query<{ n: string }>('SELECT COUNT(*) AS n FROM oauth_clients')).rows[0].n);
  // 10 a minute per address succeed and the 11th is refused.
  const statuses = [];
  for (let i = 0; i < 11; i++) statuses.push((await register()).statusCode);
  assert.deepEqual(statuses.slice(0, 10), Array(10).fill(201));
  assert.equal(statuses[10], 429);
  // From many addresses: still nothing stored, and nobody else is ever refused.
  for (let i = 0; i < 30; i++)
    assert.equal((await register({}, `198.51.100.${i + 1}`)).statusCode, 201);
  assert.equal(await count(), 0);

  const client = (await register({}, '203.0.113.1')).json().client_id as string;
  assert.ok((await inspect(authorizeQuery(client))).statusCode === 200);
  assert.equal(await count(), 0, 'looking at the consent page stores nothing');
  assert.equal((await decide(authorizeQuery(client), 'deny')).statusCode, 200);
  assert.equal(await count(), 0, 'denying stores nothing');
  assert.equal((await decide(authorizeQuery(client), 'approve')).statusCode, 200);
  const row = (
    await db.query<{ name: string; redirect_uris: string[]; last_used_at: unknown }>(
      'SELECT name,redirect_uris,last_used_at FROM oauth_clients WHERE id=$1',
      [client],
    )
  ).rows[0];
  assert.equal(row.name, 'Test app');
  assert.deepEqual(row.redirect_uris, [loopback]);
  assert.ok(row.last_used_at);

  // Registered clients from before (random IDs with a row) keep working.
  await db.query(
    `INSERT INTO oauth_clients(id,name,redirect_uris,grant_types,created_at,last_used_at)
     VALUES ('5f2c1c1e-0000-4000-8000-000000000001','Old app',$1,'["authorization_code"]',NOW(),NOW())`,
    [JSON.stringify([loopback])],
  );
  const old = await inspect(authorizeQuery('5f2c1c1e-0000-4000-8000-000000000001'));
  assert.equal(old.statusCode, 200, old.body);
  assert.equal(old.json().client.name, 'Old app');
});

test('self-contained client IDs: forged, altered, replayed, expired and oversized', async (t) => {
  const { app, register, authorizeQuery, inspect, decide, token, db } = await oauthApp();
  t.after(() => app.close());
  const body = (await register({ redirect_uris: [loopback], client_name: 'Real app' })).json();
  const client = body.client_id as string;
  assert.match(client, /^tc1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
  assert.equal(
    body.client_id_issued_at,
    JSON.parse(Buffer.from(client.split('.')[1], 'base64url').toString()).iat,
  );
  const unknown = async (clientId: string) => {
    const response = await inspect(authorizeQuery(clientId));
    assert.equal(response.statusCode, 400, `${clientId.slice(0, 60)} ${response.body}`);
    assert.equal(response.json().error, 'invalid_client');
    assert.equal(response.json().redirectTo, undefined, 'never redirects for an unknown client');
  };
  const [prefix, claims, mac] = client.split('.');
  const decoded = JSON.parse(Buffer.from(claims, 'base64url').toString());
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

  // Altered metadata (another redirect URI) under the original MAC.
  await unknown(`${prefix}.${encode({ ...decoded, r: ['https://evil.example/cb'] })}.${mac}`);
  // A forged MAC, a truncated MAC, a missing part, junk.
  await unknown(`${prefix}.${claims}.${'A'.repeat(43)}`);
  await unknown(`${prefix}.${claims}.${mac.slice(0, 20)}`);
  await unknown(`${prefix}.${claims}`);
  await unknown(`${prefix}.${claims}.${mac}.extra`);
  await unknown('tc1.!!!.???');
  // Signed by another installation (a different key).
  const other = await oauthApp();
  t.after(() => other.app.close());
  await unknown((await other.register()).json().client_id);
  // Very large: refused before any work, at registration and at authorization.
  await unknown(`${prefix}.${'A'.repeat(5000)}.${mac}`);
  const huge = await register(
    {
      redirect_uris: Array.from(
        { length: 10 },
        (_, i) => `https://a.example/${'x'.repeat(900)}${i}`,
      ),
    },
    '203.0.113.9',
  );
  assert.equal(huge.statusCode, 400, huge.body);
  assert.equal(huge.json().error, 'invalid_client_metadata');

  // Replayed: the same ID works for anyone, as public client IDs do, and binds the same
  // redirect URIs. Expired: an ID nobody approved is valid for a day.
  assert.equal((await inspect(authorizeQuery(client))).statusCode, 200);
  const realNow = Date.now;
  t.after(() => {
    Date.now = realNow;
  });
  Date.now = () => realNow() + 25 * 3600_000;
  await unknown(client);
  Date.now = realNow;

  // Once approved, the stored record keeps it working past the day, and so do its tokens.
  const { verifier, challenge } = (() => {
    const v = randomBytes(32).toString('base64url');
    return { verifier: v, challenge: createHash('sha256').update(v).digest('base64url') };
  })();
  const approved = await decide(authorizeQuery(client, { code_challenge: challenge }), 'approve');
  assert.equal(approved.statusCode, 200, approved.body);
  const code = new URL(approved.json().redirectTo).searchParams.get('code')!;
  const issued = await token({
    grant_type: 'authorization_code',
    code,
    client_id: client,
    redirect_uri: 'http://127.0.0.1:5555/callback',
    code_verifier: verifier,
    resource,
  });
  assert.equal(issued.statusCode, 200, issued.body);
  Date.now = () => realNow() + 25 * 3600_000;
  assert.equal((await inspect(authorizeQuery(client))).statusCode, 200);
  Date.now = realNow;
  const refreshed = await token({
    grant_type: 'refresh_token',
    refresh_token: issued.json().refresh_token,
    client_id: client,
  });
  assert.equal(refreshed.statusCode, 200, refreshed.body);
  // The MAC key is the installation's own, kept beside the data.
  const key = await db.query(
    "SELECT 1 FROM entities WHERE collection='system' AND id='oauth-client-id-key'",
  );
  assert.equal(key.rows.length, 1);
});

test('the authorize request rejects unknown clients and redirect URIs without redirecting', async (t) => {
  const { app, register, authorizeQuery, inspect, decide } = await oauthApp();
  t.after(() => app.close());
  const client = (
    await register({ redirect_uris: [loopback, 'https://app.example.com/cb?x=1'] })
  ).json().client_id as string;

  const noRedirect = async (query: string) => {
    const response = await inspect(query);
    assert.equal(response.statusCode, 400, query);
    assert.equal(response.json().redirectTo, undefined, query);
    const approve = await decide(query, 'approve');
    assert.equal(approve.statusCode, 400);
    assert.equal(approve.json().redirectTo, undefined);
    return response.json();
  };
  assert.equal((await noRedirect(authorizeQuery('unknown-client'))).error, 'invalid_client');
  assert.equal(
    (await noRedirect(authorizeQuery(client, { client_id: null }))).error,
    'invalid_request',
  );
  // Exact match only: another host, path, query, scheme, or an https port change.
  for (const redirect of [
    'https://evil.example/cb',
    'https://app.example.com/cb',
    'https://app.example.com/cb?x=2',
    'https://app.example.com:8443/cb?x=1',
    'https://app.example.com/cb?x=1#f',
    'http://127.0.0.1:5555/other',
    'http://localhost:5555/callback',
    'https://127.0.0.1/callback',
  ])
    await noRedirect(authorizeQuery(client, { redirect_uri: redirect }));
  await noRedirect(authorizeQuery(client, { redirect_uri: null }));
  // A client may not claim to be this server.
  assert.equal((await noRedirect(authorizeQuery(`${origin}/client.json`))).error, 'invalid_client');

  // Loopback: any port, same host and path.
  const ok = await inspect(
    authorizeQuery(client, { redirect_uri: 'http://127.0.0.1:49152/callback' }),
  );
  assert.equal(ok.statusCode, 200, ok.body);
  assert.deepEqual(ok.json(), {
    client: {
      id: client,
      name: 'Test app',
      redirectHost: '127.0.0.1',
      redirectKind: 'loopback',
      kind: 'registered',
      localOnly: false,
    },
    scopes: ['read', 'write'],
    resource,
    user: { name: 'Owner', email: 'owner@example.test' },
    installationName: 'Acme',
    connectionDays: 30,
  });
  const https = await inspect(
    authorizeQuery(client, { redirect_uri: 'https://app.example.com/cb?x=1' }),
  );
  assert.equal(https.json().client.redirectHost, 'app.example.com');
});

test('other authorize errors go back to the app with state and iss', async (t) => {
  const { app, register, authorizeQuery, inspect, db } = await oauthApp();
  t.after(() => app.close());
  const client = (await register()).json().client_id as string;
  const cases: [Record<string, string | null>, string][] = [
    [{ code_challenge: null }, 'invalid_request'],
    [{ code_challenge_method: 'plain' }, 'invalid_request'],
    [{ code_challenge_method: null }, 'invalid_request'],
    [{ code_challenge: 'short' }, 'invalid_request'],
    [{ response_type: 'token' }, 'unsupported_response_type'],
    [{ resource: 'https://other.example/mcp' }, 'invalid_target'],
    [{ resource: `${origin}/api` }, 'invalid_target'],
  ];
  for (const [overrides, error] of cases) {
    const response = await inspect(authorizeQuery(client, overrides));
    assert.equal(response.statusCode, 400, JSON.stringify(overrides));
    const target = new URL(response.json().redirectTo);
    assert.equal(target.origin + target.pathname, 'http://127.0.0.1:5555/callback');
    assert.equal(target.searchParams.get('error'), error, JSON.stringify(overrides));
    assert.equal(target.searchParams.get('state'), 'state-123');
    assert.equal(target.searchParams.get('iss'), origin);
    assert.equal(target.searchParams.get('code'), null);
  }
  const twice = await inspect(`${authorizeQuery(client)}&scope=read`);
  assert.equal(new URL(twice.json().redirectTo).searchParams.get('error'), 'invalid_request');
  // Resource may be omitted or name the origin; the grant is always for <origin>/mcp.
  for (const value of [null, origin])
    assert.equal(
      (await inspect(authorizeQuery(client, { resource: value }))).json().resource,
      resource,
    );
  // Inspecting never creates a code.
  assert.equal((await db.query('SELECT 1 FROM oauth_codes')).rows.length, 0);
});

test('consent requires the browser session and a same-origin request', async (t) => {
  const { app, register, authorizeQuery, inspect, decide, owner, db } = await oauthApp();
  t.after(() => app.close());
  const client = (await register()).json().client_id as string;
  const query = authorizeQuery(client);
  assert.equal((await inspect(query, '')).statusCode, 401);
  const apiToken = (
    await app.inject({
      method: 'POST',
      url: '/api/v1/tokens',
      headers: { cookie: owner },
      payload: { name: 'cli', scope: 'write' },
    })
  ).json().token;
  const withToken = await app.inject({
    url: `/api/v1/oauth/authorize-request?${query}`,
    headers: { authorization: `Bearer ${apiToken}` },
  });
  assert.equal(withToken.statusCode, 403);
  const approveWithToken = await app.inject({
    method: 'POST',
    url: '/api/v1/oauth/authorize-request',
    headers: { authorization: `Bearer ${apiToken}` },
    payload: { query, decision: 'approve' },
  });
  assert.equal(approveWithToken.statusCode, 403);
  assert.equal((await decide(query, 'approve', { cookie: '' })).statusCode, 401);
  assert.equal((await decide(query, 'approve', { origin: null })).statusCode, 403);
  assert.equal(
    (await decide(query, 'approve', { origin: 'https://evil.example' })).statusCode,
    403,
  );
  const crossSite = await app.inject({
    method: 'POST',
    url: '/api/v1/oauth/authorize-request',
    headers: { cookie: owner, origin, 'sec-fetch-site': 'cross-site' },
    payload: { query, decision: 'approve' },
  });
  assert.equal(crossSite.statusCode, 403);
  assert.equal((await db.query('SELECT 1 FROM oauth_codes')).rows.length, 0);

  const denied = await decide(query, 'deny');
  assert.equal(denied.statusCode, 200);
  const deniedUrl = new URL(denied.json().redirectTo);
  assert.equal(deniedUrl.searchParams.get('error'), 'access_denied');
  assert.equal(deniedUrl.searchParams.get('state'), 'state-123');
  assert.equal(deniedUrl.searchParams.get('iss'), origin);
  assert.equal((await db.query('SELECT 1 FROM oauth_codes')).rows.length, 0);

  const approved = await decide(query, 'approve');
  const approvedUrl = new URL(approved.json().redirectTo);
  assert.match(approvedUrl.searchParams.get('code')!, /^oac_/);
  assert.equal(approvedUrl.searchParams.get('state'), 'state-123');
  assert.equal(approvedUrl.searchParams.get('iss'), origin);
  assert.equal(approvedUrl.port, '5555');

  // The consent page cannot be framed.
  const page = await app.inject({ url: `/oauth/authorize?${query}` });
  assert.equal(page.headers['x-frame-options'], 'DENY');
  assert.equal(page.headers['content-security-policy'], "frame-ancestors 'none'");
});

test('code exchange: PKCE, single use, binding to client, redirect URI, resource and time', async (t) => {
  const { app, register, authorizeQuery, decide, token, api, db } = await oauthApp();
  t.after(() => app.close());
  const client = (await register()).json().client_id as string;
  const other = (await register()).json().client_id as string;
  const issue = async () => {
    const { verifier, challenge } = pkce();
    const approved = await decide(authorizeQuery(client, { code_challenge: challenge }), 'approve');
    return { verifier, code: new URL(approved.json().redirectTo).searchParams.get('code')! };
  };
  const exchange = (code: string, verifier: string, fields: Record<string, string> = {}) =>
    token({
      grant_type: 'authorization_code',
      code,
      client_id: client,
      redirect_uri: 'http://127.0.0.1:5555/callback',
      code_verifier: verifier,
      resource,
      ...fields,
    });
  const refused = async (response: Awaited<ReturnType<typeof token>>, error = 'invalid_grant') => {
    assert.equal(response.statusCode, 400, response.body);
    assert.equal(response.json().error, error);
    assert.equal(response.headers['cache-control'], 'no-store');
  };

  // Interception: a code without its verifier is useless.
  let issued = await issue();
  await refused(await exchange(issued.code, pkce().verifier));
  await refused(await exchange(issued.code, issued.verifier)); // the code is spent
  issued = await issue();
  await refused(await exchange(issued.code, issued.verifier, { client_id: other }));
  issued = await issue();
  await refused(
    await exchange(issued.code, issued.verifier, {
      redirect_uri: 'http://127.0.0.1:5556/callback',
    }),
  );
  issued = await issue();
  await refused(
    await exchange(issued.code, issued.verifier, { resource: 'https://other.example/mcp' }),
    'invalid_target',
  );
  issued = await issue();
  await db.query("UPDATE oauth_codes SET expires_at=NOW() - INTERVAL '1 second'");
  await refused(await exchange(issued.code, issued.verifier));
  await refused(await exchange(`oac_${randomBytes(32).toString('base64url')}`, issued.verifier));

  // Success: tokens, no caching, a scope string.
  issued = await issue();
  const ok = await exchange(issued.code, issued.verifier);
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(ok.headers['cache-control'], 'no-store');
  const tokens = ok.json();
  assert.match(tokens.access_token, /^oat_[A-Za-z0-9_-]{43}$/);
  assert.match(tokens.refresh_token, /^ort_[A-Za-z0-9_-]{43}$/);
  assert.equal(tokens.token_type, 'Bearer');
  assert.equal(tokens.expires_in, 3600);
  assert.equal(tokens.scope, 'read write');
  assert.equal((await api(tokens.access_token)).statusCode, 200);
  const stored = await db.query<{ hash: string }>('SELECT hash FROM oauth_tokens');
  assert.ok(stored.rows.every((row) => /^[0-9a-f]{64}$/.test(row.hash)));

  // Replay by someone holding a wrong verifier does not revoke the legitimate connection.
  await refused(await exchange(issued.code, pkce().verifier));
  assert.equal((await api(tokens.access_token)).statusCode, 200);
  // An otherwise valid replay means the code leaked: everything issued from it is revoked.
  await refused(await exchange(issued.code, issued.verifier));
  assert.equal((await api(tokens.access_token)).statusCode, 401);
  await refused(
    await token({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: client,
    }),
  );

  // redirect_uri may be omitted (OAuth 2.1); JSON bodies are accepted too.
  issued = await issue();
  const json = await app.inject({
    method: 'POST',
    url: '/oauth/token',
    payload: {
      grant_type: 'authorization_code',
      code: issued.code,
      client_id: client,
      code_verifier: issued.verifier,
    },
  });
  assert.equal(json.statusCode, 200, json.body);
});

test('the token endpoint refuses confidential clients, repeated parameters and unknown grants', async (t) => {
  const { app, token } = await oauthApp();
  t.after(() => app.close());
  const secret = await token(
    { grant_type: 'authorization_code', code: 'x', client_id: 'c', code_verifier: 'v' },
    { authorization: 'Basic Y2xpZW50OnNlY3JldA==' },
  );
  assert.equal(secret.statusCode, 401);
  assert.equal(secret.json().error, 'invalid_client');
  const twice = await app.inject({
    method: 'POST',
    url: '/oauth/token',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: 'grant_type=authorization_code&code=a&code=b&client_id=c&code_verifier=v',
  });
  assert.equal(twice.json().error, 'invalid_request');
  assert.equal(
    (await token({ grant_type: 'client_credentials', client_id: 'c' })).json().error,
    'unsupported_grant_type',
  );
  assert.equal((await token({ grant_type: 'password', client_id: 'c' })).statusCode, 400);
  // The form parser applies to the OAuth routes only.
  const elsewhere = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: 'email=a&password=b',
  });
  assert.equal(elsewhere.statusCode, 415);
});

test('refresh tokens rotate; reuse after the grace period revokes the connection', async (t) => {
  const { app, connect, token, api, db } = await oauthApp();
  t.after(() => app.close());
  const first = await connect();
  const refresh = (refreshToken: string, fields: Record<string, string> = {}) =>
    token({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: first.client,
      ...fields,
    });

  const second = await refresh(first.refresh_token);
  assert.equal(second.statusCode, 200, second.body);
  const rotated = second.json();
  assert.notEqual(rotated.refresh_token, first.refresh_token);
  assert.notEqual(rotated.access_token, first.access_token);
  assert.equal(rotated.scope, 'read write');
  assert.equal(second.headers['cache-control'], 'no-store');

  // Within ten seconds the old token returns the same new pair (concurrent clients).
  const again = await refresh(first.refresh_token);
  assert.equal(again.statusCode, 200);
  assert.deepEqual(again.json(), rotated);

  // Another client cannot use this refresh token, nor widen it with a resource.
  assert.equal(
    (await refresh(rotated.refresh_token, { client_id: 'someone-else' })).json().error,
    'invalid_grant',
  );
  assert.equal(
    (await refresh(rotated.refresh_token, { resource: 'https://other.example/mcp' })).json().error,
    'invalid_target',
  );

  // Later, presenting a rotated-out token is theft: the whole grant is revoked.
  await db.query(
    "UPDATE oauth_tokens SET rotated_at=NOW() - INTERVAL '11 seconds' WHERE rotated_at IS NOT NULL",
  );
  const stolen = await refresh(first.refresh_token);
  assert.equal(stolen.statusCode, 400);
  assert.equal(stolen.json().error, 'invalid_grant');
  assert.equal((await refresh(rotated.refresh_token)).json().error, 'invalid_grant');
  assert.equal((await api(rotated.access_token)).statusCode, 401);
  assert.equal(
    (await refresh(`ort_${randomBytes(32).toString('base64url')}`)).json().error,
    'invalid_grant',
  );
});

test('concurrent refreshes of one grant both succeed with the same pair', async (t) => {
  const { app, connect, token } = await oauthApp();
  t.after(() => app.close());
  const connection = await connect();
  const body = {
    grant_type: 'refresh_token',
    refresh_token: connection.refresh_token,
    client_id: connection.client,
  };
  const [a, b] = await Promise.all([token(body), token(body)]);
  assert.equal(a.statusCode, 200, a.body);
  assert.equal(b.statusCode, 200, b.body);
  assert.deepEqual(a.json(), b.json());
});

test('a replay within the grace period must repeat the original request exactly', async (t) => {
  const { app, connect, token, api } = await oauthApp();
  t.after(() => app.close());
  const connection = await connect();
  const body = {
    grant_type: 'refresh_token',
    refresh_token: connection.refresh_token,
    client_id: connection.client,
  };
  const first = await token(body);
  assert.equal(first.statusCode, 200, first.body);
  // Asking for a narrower scope with the rotated token does not return the write pair.
  const narrower = await token({ ...body, scope: 'read' });
  assert.equal(narrower.statusCode, 400, narrower.body);
  assert.equal(narrower.json().error, 'invalid_grant');
  assert.equal(narrower.body.includes(first.json().access_token), false);
  // The same request still gets the same pair, and the connection is intact.
  const same = await token(body);
  assert.deepEqual(same.json(), first.json());
  assert.equal((await api(first.json().access_token)).statusCode, 200);

  // And the other way round: a narrowed rotation is not handed out to a plain replay.
  const second = await connect();
  const narrowed = await token({
    grant_type: 'refresh_token',
    refresh_token: second.refresh_token,
    client_id: second.client,
    scope: 'read',
  });
  assert.equal(narrowed.json().scope, 'read');
  const plain = await token({
    grant_type: 'refresh_token',
    refresh_token: second.refresh_token,
    client_id: second.client,
  });
  assert.equal(plain.statusCode, 400, plain.body);
});

test('scope: the grant never exceeds what was asked, approved or write; never admin', async (t) => {
  const { app, connect, token, api, owner } = await oauthApp();
  t.after(() => app.close());
  // The person lowers the request to read-only.
  const lowered = await connect({ scope: 'read' });
  assert.equal(lowered.scope, 'read');
  assert.equal((await api(lowered.access_token)).statusCode, 200);
  assert.equal((await api(lowered.access_token, '/api/v1/items', 'POST')).statusCode, 403);
  const escalate = await token({
    grant_type: 'refresh_token',
    refresh_token: lowered.refresh_token,
    client_id: lowered.client,
    scope: 'read write',
  });
  assert.equal(escalate.json().error, 'invalid_scope');
  // The app asked for read only; approving "write" does not widen it.
  const asked = await connect({ requested: 'read', scope: 'write' });
  assert.equal(asked.scope, 'read');
  assert.equal((await api(asked.access_token, '/api/v1/items', 'POST')).statusCode, 403);
  // A write grant from an administrator can write but has no admin rights or account access.
  const writer = await connect();
  assert.equal((await api(writer.access_token, '/api/v1/items', 'POST')).statusCode, 201);
  for (const url of [
    '/api/v1/admin/authentication',
    '/api/v1/oauth/connections',
    '/api/v1/admin/oauth/connections',
  ])
    assert.equal((await api(writer.access_token, url)).statusCode, 403, url);
  const mint = await app.inject({
    method: 'POST',
    url: '/api/v1/tokens',
    headers: { authorization: `Bearer ${writer.access_token}` },
    payload: { name: 'escalate', scope: 'admin' },
  });
  assert.equal(mint.statusCode, 403);
  const account = await app.inject({
    method: 'PATCH',
    url: '/api/v1/auth/account',
    headers: { authorization: `Bearer ${writer.access_token}` },
    payload: { name: 'Hijacked' },
  });
  assert.equal(account.statusCode, 403);
  assert.ok(owner);
});

test('access tokens: expiry, audience (another origin) and revocation', async (t) => {
  const { app, connect, token, api, db } = await oauthApp();
  t.after(() => {
    process.env.APP_ORIGIN = origin;
    return app.close();
  });
  const connection = await connect();
  assert.equal((await api(connection.access_token)).statusCode, 200);

  // Tokens issued for this installation's resource do not work under another origin.
  process.env.APP_ORIGIN = 'https://other-trestl.example.test';
  assert.equal((await api(connection.access_token)).statusCode, 401);
  process.env.APP_ORIGIN = origin;
  assert.equal((await api(connection.access_token)).statusCode, 200);

  // A revoked grant ends its tokens even if a token row were left behind.
  await db.query('UPDATE oauth_grants SET revoked_at=NOW()');
  assert.equal((await api(connection.access_token)).statusCode, 401);
  await db.query('UPDATE oauth_grants SET revoked_at=NULL');
  assert.equal((await api(connection.access_token)).statusCode, 200);

  await db.query(
    "UPDATE oauth_tokens SET expires_at=NOW() - INTERVAL '1 second' WHERE kind='access'",
  );
  assert.equal((await api(connection.access_token)).statusCode, 401);

  const fresh = await connect();
  const revoke = (fields: Record<string, string>) =>
    app.inject({
      method: 'POST',
      url: '/oauth/revoke',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: form(fields),
    });
  // Unknown tokens and other clients' tokens: 200, nothing revoked.
  assert.equal((await revoke({ token: 'nonsense' })).statusCode, 200);
  assert.equal((await revoke({ token: fresh.refresh_token, client_id: 'other' })).statusCode, 200);
  assert.equal((await api(fresh.access_token)).statusCode, 200);
  // Revoking the refresh token ends the access token too.
  assert.equal(
    (await revoke({ token: fresh.refresh_token, client_id: fresh.client })).statusCode,
    200,
  );
  assert.equal((await api(fresh.access_token)).statusCode, 401);
  const after = await token({
    grant_type: 'refresh_token',
    refresh_token: fresh.refresh_token,
    client_id: fresh.client,
  });
  assert.equal(after.json().error, 'invalid_grant');
});

test('OAuth access tokens work on /mcp and only on the API routes the tools call', async (t) => {
  const { app, connect } = await oauthApp();
  t.after(() => app.close());
  const connection = await connect();
  for (const url of ['/mcp']) {
    const response = await app.inject({
      method: 'POST',
      url,
      headers: {
        authorization: `Bearer ${connection.access_token}`,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
      },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });
    assert.equal(response.statusCode, 200, `${url} ${response.body}`);
    assert.ok(Array.isArray(response.json().result.tools));
  }
  const status = await app.inject({
    url: '/api/v1/auth/status',
    headers: { authorization: `Bearer ${connection.access_token}` },
  });
  assert.equal(status.json().user.email, 'owner@example.test');
  // Everything else is refused, unlike a personal API token (tests/mcp-oauth-reach.test.ts).
  const exported = await app.inject({
    url: '/api/v1/export',
    headers: { authorization: `Bearer ${connection.access_token}` },
  });
  assert.equal(exported.statusCode, 403, exported.body);
});

test('connections: people see and revoke their own; administrators see everyone’s', async (t) => {
  const { app, connect, owner, member, api, db } = await oauthApp();
  t.after(() => app.close());
  const mine = await connect();
  const theirs = await connect({ cookie: member });
  const list = async (cookie: string, url = '/api/v1/oauth/connections') =>
    (await app.inject({ url, headers: { cookie } })).json();
  const ownerList = await list(owner);
  assert.equal(ownerList.length, 1);
  assert.deepEqual(Object.keys(ownerList[0]).sort(), [
    'clientKind',
    'clientName',
    'createdAt',
    'expiresAt',
    'id',
    'lastUsedAt',
    'redirectHost',
    'scope',
  ]);
  assert.equal(ownerList[0].clientName, 'Test app');
  // A self-registered app chose its own name; the list says so.
  assert.equal(ownerList[0].clientKind, 'registered');
  assert.equal(ownerList[0].redirectHost, '127.0.0.1');
  assert.equal(ownerList[0].scope, 'write');
  const memberList = await list(member);
  assert.equal(memberList.length, 1);
  // Another person's connection cannot be revoked.
  const foreign = await app.inject({
    method: 'DELETE',
    url: `/api/v1/oauth/connections/${memberList[0].id}`,
    headers: { cookie: owner, origin },
  });
  assert.equal(foreign.statusCode, 404);
  assert.equal((await api(theirs.access_token)).statusCode, 200);
  // Members are not administrators.
  assert.equal(
    (await app.inject({ url: '/api/v1/admin/oauth/connections', headers: { cookie: member } }))
      .statusCode,
    403,
  );
  const all = await list(owner, '/api/v1/admin/oauth/connections');
  assert.equal(all.length, 2);
  assert.deepEqual(all.map((c: { user: { email: string } }) => c.user.email).sort(), [
    'member@example.test',
    'owner@example.test',
  ]);
  const adminRevoke = await app.inject({
    method: 'DELETE',
    url: `/api/v1/admin/oauth/connections/${memberList[0].id}`,
    headers: { cookie: owner, origin },
  });
  assert.equal(adminRevoke.statusCode, 204);
  assert.equal((await api(theirs.access_token)).statusCode, 401);
  const own = await app.inject({
    method: 'DELETE',
    url: `/api/v1/oauth/connections/${ownerList[0].id}`,
    headers: { cookie: owner, origin },
  });
  assert.equal(own.statusCode, 204);
  assert.equal((await api(mine.access_token)).statusCode, 401);
  assert.deepEqual(await list(owner), []);
  assert.equal((await db.query('SELECT 1 FROM oauth_tokens')).rows.length, 0);
});

test('disabling a person stops their OAuth tokens immediately', async (t) => {
  const { app, connect, owner, member, memberId, api, token } = await oauthApp();
  t.after(() => app.close());
  const connection = await connect({ cookie: member });
  assert.equal((await api(connection.access_token)).statusCode, 200);
  const disabled = await app.inject({
    method: 'PATCH',
    url: `/api/v1/users/${memberId}/access`,
    headers: { cookie: owner, origin },
    payload: { disabled: true },
  });
  assert.equal(disabled.statusCode, 200, disabled.body);
  assert.equal((await api(connection.access_token)).statusCode, 401);
  const refreshed = await token({
    grant_type: 'refresh_token',
    refresh_token: connection.refresh_token,
    client_id: connection.client,
  });
  assert.equal(refreshed.json().error, 'invalid_grant');
});

test('a code approved before the person was disabled cannot be exchanged', async (t) => {
  const { app, register, authorizeQuery, decide, token, owner, member, memberId } =
    await oauthApp();
  t.after(() => app.close());
  const client = (await register()).json().client_id as string;
  const { verifier, challenge } = pkce();
  const approved = await decide(authorizeQuery(client, { code_challenge: challenge }), 'approve', {
    cookie: member,
  });
  const code = new URL(approved.json().redirectTo).searchParams.get('code')!;
  await app.inject({
    method: 'PATCH',
    url: `/api/v1/users/${memberId}/access`,
    headers: { cookie: owner, origin },
    payload: { disabled: true },
  });
  const exchanged = await token({
    grant_type: 'authorization_code',
    code,
    client_id: client,
    code_verifier: verifier,
  });
  assert.equal(exchanged.json().error, 'invalid_grant');
});

test('client metadata documents: fetched safely, validated and cached', async (t) => {
  const clientId = 'https://client.example.com/oauth/metadata.json';
  let address = '93.184.215.14';
  let response: { status: number; headers: Record<string, string>; body: Buffer } | 'slow' = {
    status: 200,
    headers: { 'cache-control': 'max-age=600' },
    body: Buffer.from(''),
  };
  const document = (fields: object = {}) =>
    Buffer.from(
      JSON.stringify({
        client_id: clientId,
        client_name: 'Claude Code',
        redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'],
        token_endpoint_auth_method: 'none',
        ...fields,
      }),
    );
  let requests = 0;
  const fetchOptions: FetchOptions = {
    timeoutMs: 200,
    lookup: async () => [{ address, family: address.includes(':') ? 6 : 4 }],
    request: async (_url, pinned, signal) => {
      requests++;
      assert.equal(pinned.address, address);
      if (response === 'slow')
        return new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(new Error('aborted'))),
        );
      return response;
    },
  };
  const { app, authorizeQuery, inspect } = await oauthApp(fetchOptions);
  t.after(() => app.close());
  const check = async (expected: number) => {
    const result = await inspect(
      authorizeQuery(clientId, { redirect_uri: 'http://localhost:33418/callback' }),
    );
    assert.equal(result.statusCode, expected, result.body);
    if (expected === 400) {
      assert.equal(result.json().error, 'invalid_client');
      assert.equal(result.json().redirectTo, undefined);
    }
    return result.json();
  };

  for (const unsafe of [
    '10.0.0.5',
    '127.0.0.1',
    '169.254.169.254',
    '::1',
    'fd00::1',
    '::ffff:10.0.0.1',
  ]) {
    address = unsafe;
    response = { status: 200, headers: {}, body: document() };
    await check(400);
  }
  assert.equal(requests, 0, 'never connects to a private address');
  address = '93.184.215.14';
  const bad: [number, Buffer][] = [
    [302, document()],
    [404, Buffer.from('')],
    [200, Buffer.from('not json')],
    [200, document({ client_id: 'https://client.example.com/other' })],
    [200, document({ client_secret: 's3cret' })],
    [200, document({ token_endpoint_auth_method: 'client_secret_basic' })],
    [200, document({ redirect_uris: ['http://evil.example/cb'] })],
    [200, document({ grant_types: ['client_credentials'] })],
    [200, Buffer.concat([document(), Buffer.alloc(64 * 1024, 0x20)])],
  ];
  for (const [status, body] of bad) {
    response = { status, headers: {}, body };
    await check(400);
  }
  response = 'slow';
  const started = Date.now();
  await check(400);
  assert.ok(Date.now() - started < 2000);

  response = { status: 200, headers: { 'cache-control': 'max-age=600' }, body: document() };
  const before = requests;
  const ok = await check(200);
  assert.deepEqual(ok.client, {
    id: clientId,
    name: 'Claude Code',
    redirectHost: 'localhost',
    redirectKind: 'loopback',
    kind: 'metadata',
    localOnly: true,
  });
  await check(200);
  assert.equal(requests, before + 1, 'cached');

  // A metadata URL on this installation's own origin is refused without fetching it.
  const own = `${origin}/client.json`;
  response = { status: 200, headers: {}, body: document({ client_id: own }) };
  const posing = await inspect(
    authorizeQuery(own, { redirect_uri: 'http://localhost:1/callback' }),
  );
  assert.equal(posing.statusCode, 400);
  assert.equal(posing.json().error, 'invalid_client');
  assert.equal(requests, before + 1);

  // Identifiers that are not metadata URLs never cause a fetch.
  for (const id of [
    'https://client.example.com',
    'https://client.example.com/',
    'https://client.example.com:8443/meta',
    'https://client.example.com/a/../meta',
    'https://user@client.example.com/meta',
  ]) {
    const result = await inspect(
      authorizeQuery(id, { redirect_uri: 'http://localhost:1/callback' }),
    );
    assert.equal(result.statusCode, 400, id);
  }
  assert.equal(requests, before + 1);
});

test('the desktop app has no OAuth', async (t) => {
  const desktopToken = randomBytes(32).toString('hex');
  // A desktop installation has no public origin.
  delete process.env.APP_ORIGIN;
  const app = await createApp({
    dataDir: ':memory:',
    integrations: false,
    proxyAuth: null,
    desktopToken,
  });
  t.after(() => {
    process.env.APP_ORIGIN = origin;
    return app.close();
  });
  const listening = await app.listen({ host: '127.0.0.1', port: 0 });
  const { host } = new URL(listening);
  const launch = await app.inject({
    url: `/__desktop/launch?token=${desktopToken}`,
    headers: { host },
  });
  const cookies = `trestl_desktop=${launch.cookies[0].value}`;
  const setup = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    headers: { host, origin: listening, cookie: cookies },
    payload: {
      name: 'Desk',
      email: 'desk@example.test',
      password: 'desktop-password',
      seedDemo: false,
    },
  });
  const session = `${cookies}; trestl_session=${setup.cookies.find((c) => c.name === 'trestl_session')!.value}`;
  // Even with a public origin configured, the desktop app serves no OAuth.
  process.env.APP_ORIGIN = origin;
  for (const url of [
    '/.well-known/oauth-protected-resource/mcp',
    '/.well-known/oauth-authorization-server',
  ])
    assert.equal(
      (await app.inject({ url, headers: { host, cookie: session } })).statusCode,
      404,
      url,
    );
  // ... and the MCP challenge does not point clients at it.
  const challenged = await app.inject({
    method: 'POST',
    url: '/mcp',
    headers: { host, authorization: 'Bearer ep_invalid', 'content-type': 'application/json' },
    payload: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });
  assert.equal(challenged.statusCode, 401, challenged.body);
  // A token was presented, so the challenge says it was refused (RFC 6750 §3.1).
  assert.equal(
    challenged.headers['www-authenticate'],
    'Bearer error="invalid_token", scope="read write"',
  );
  delete process.env.APP_ORIGIN;
  const info = await app.inject({ url: '/api/v1/mcp/info', headers: { host, cookie: session } });
  assert.equal(info.statusCode, 200, info.body);
  assert.deepEqual(info.json(), {
    url: `${listening}/mcp`,
    origin: listening,
    oauth: false,
    desktop: true,
    https: false,
    reach: 'loopback',
    connectionDays: 30,
  });
});

test('token and registration routes answer quickly on the embedded database', async (t) => {
  const { app, connect, token } = await oauthApp();
  t.after(() => app.close());
  const started = performance.now();
  const connection = await connect();
  await token({
    grant_type: 'refresh_token',
    refresh_token: connection.refresh_token,
    client_id: connection.client,
  });
  // Register + approve + exchange + refresh, all on PGlite.
  assert.ok(performance.now() - started < 2000, `${performance.now() - started} ms`);
});

test('the ForwardAuth gateway accepts OAuth access tokens for this origin only', async (t) => {
  const { app, connect, db, owner, memberId, member } = await oauthApp();
  t.after(() => app.close());
  const { createTokenGateway } = await import('../server/token-gateway-app.ts');
  const gateway = await createTokenGateway(db, origin);
  const elsewhere = await createTokenGateway(db, 'https://other-trestl.example.test');
  t.after(() => Promise.all([gateway.close(), elsewhere.close()]));
  const verify = (server: typeof gateway, token: string) =>
    server.inject({ url: '/verify', headers: { authorization: `Bearer ${token}` } });
  const connection = await connect({ cookie: member });
  assert.equal((await verify(gateway, connection.access_token)).statusCode, 202);
  assert.equal((await verify(elsewhere, connection.access_token)).statusCode, 401);
  const refused = await verify(gateway, connection.refresh_token);
  assert.equal(refused.statusCode, 401);
  // The proxy hands this to the client: the same challenge as /mcp, to refresh or rediscover.
  // A token that was sent but is not valid says invalid_token; no token, no error.
  assert.equal(
    refused.headers['www-authenticate'],
    `Bearer error="invalid_token", scope="read write", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
  );
  const mcp = await app.inject({
    method: 'POST',
    url: '/mcp',
    headers: { authorization: `Bearer ${connection.refresh_token}` },
    payload: {},
  });
  assert.equal(mcp.headers['www-authenticate'], refused.headers['www-authenticate']);
  const anonymous = await gateway.inject({ url: '/verify' });
  assert.equal(anonymous.statusCode, 401);
  assert.equal(
    anonymous.headers['www-authenticate'],
    `Bearer scope="read write", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
  );
  const mcpAnonymous = await app.inject({ method: 'POST', url: '/mcp', payload: {} });
  assert.equal(mcpAnonymous.headers['www-authenticate'], anonymous.headers['www-authenticate']);
  assert.equal(
    (await verify(gateway, `oat_${randomBytes(32).toString('base64url')}`)).statusCode,
    401,
  );
  await app.inject({
    method: 'PATCH',
    url: `/api/v1/users/${memberId}/access`,
    headers: { cookie: owner, origin },
    payload: { disabled: true },
  });
  assert.equal((await verify(gateway, connection.access_token)).statusCode, 401);
});

test('provider sign-in may return only to the consent page', async () => {
  const { consentReturn } = await import('../server/auth-settings.ts');
  assert.equal(consentReturn('/oauth/authorize?client_id=a&state=b'), true);
  // Long consent addresses (a 2,048-character encoded state and a long client ID) fit.
  const prefix = '/oauth/authorize?state=';
  assert.equal(consentReturn(prefix + 'a'.repeat(16384 - prefix.length)), true);
  assert.equal(consentReturn(prefix + 'a'.repeat(16385 - prefix.length)), false);
  for (const value of [
    '/',
    'https://evil.example/oauth/authorize?x',
    '//evil.example/oauth/authorize?x',
    '/oauth/authorize/../../evil?x',
    '/oauth/authorize?\\@evil.example',
    '/oauth/authorizex?y',
    '/oauth/authorize',
  ])
    assert.equal(consentReturn(value), false, value);
});

// ---- App redirect addresses, ignored scopes, connection length, metadata switch, events ----

const cursorCallback = 'cursor://anysphere.cursor-mcp/oauth/callback';
/** The registration VS Code sends for GitHub Copilot (copied from the Integration Platform's tests). */
const vscodeRegistration = [
  'https://insiders.vscode.dev/redirect',
  'https://vscode.dev/redirect',
  'http://127.0.0.1/',
  'http://127.0.0.1:33418/',
];

test('redirect addresses: https, loopback http and app schemes; nothing that runs or hands off', async () => {
  const { redirectKind, redirectHost } = await import('../server/oauth/clients.ts');
  const accepted: [string, string][] = [
    ['https://claude.ai/api/mcp/auth_callback', 'web'],
    ['https://chatgpt.com/connector_platform_oauth_redirect', 'web'],
    ['https://vscode.dev/redirect', 'web'],
    ['http://localhost:53682/callback', 'loopback'],
    ['http://127.0.0.1/callback', 'loopback'],
    ['http://[::1]:3333/', 'loopback'],
    [cursorCallback, 'app'],
    ['vscode://vscode.github-authentication/did-authenticate', 'app'],
    ['vscode-insiders://vscode.github-authentication/did-authenticate', 'app'],
    ['com.example.agent:/callback', 'app'],
    ['com.example.agent:/callback?x=1', 'app'],
    ['io.github.example-app://oauth/callback', 'app'],
  ];
  for (const [uri, kind] of accepted) assert.equal(redirectKind(uri), kind, uri);
  const refused = [
    // Schemes a browser runs, loads or treats as navigation.
    'javascript:alert(1)',
    'javascript://example.com/%0aalert(1)',
    'JavaScript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'blob:https://trestl.example.test/0f1e',
    'about:blank',
    'view-source:https://evil.example/',
    'ws://127.0.0.1/cb',
    'wss://evil.example/cb',
    'ftp://evil.example/cb',
    'filesystem:https://evil.example/temporary/x',
    'intent://evil.example/#Intent;scheme=https;end',
    // Plain http anywhere but loopback.
    'http://app.example.com/callback',
    'http://localhost.evil.test/callback',
    'http://127.0.0.1.nip.io/callback',
    // Schemes that hand their target to a browser, another host or a program.
    'microsoft-edge:https://evil.example/cb',
    'microsoft-edge-holographic:https://evil.example/cb',
    'ms-word:ofe|u|https://evil.example/x',
    'ms-excel:ofv|u|https://evil.example/x',
    'search-ms:query=x&crumb=location:\\\\evil.example\\share',
    'ms-msdt:/id PCWDiagnostic',
    'x-safari-https://evil.example/cb',
    'googlechromes://evil.example/cb',
    'firefox://evil.example/cb',
    'smb://evil.example/share',
    'mailto:someone@example.com',
    'tel:+4712345678',
    // A short scheme that is not a known agent's, even a harmless-looking one.
    'myapp://callback',
    'claude://callback',
    // App schemes that smuggle a second scheme, a port, or are not in path form.
    'com.example.agent:https://evil.example/cb',
    'com.example.agent:callback',
    'cursor:callback',
    'cursor://evil.example:443/cb',
    'cursor://anysphere.cursor-mcp/cb?next=https://evil.example',
    'Com.Example.App:/callback',
    // Fragments, user information, white space, controls, backslashes, non-ASCII.
    'https://app.example.com/cb#frag',
    'https://app.example.com/cb#',
    'cursor://anysphere.cursor-mcp/oauth/callback#x',
    'https://user:pw@app.example.com/cb',
    'https://user@app.example.com/cb',
    'cursor://user@anysphere.cursor-mcp/oauth/callback',
    'com.example.agent:/call back',
    'com.example.agent:/call\tback',
    'java\nscript:alert(1)',
    ' https://app.example.com/cb',
    'https://app.example.com/cb\u0000',
    'https://app.example.com\\@evil.example/cb',
    'com.example.agent:/café',
    'com.example.agent:/‮evil',
    // Too long, empty, not a string.
    `https://app.example.com/${'x'.repeat(2000)}`,
    `com.example.agent:/${'x'.repeat(2000)}`,
    '',
  ];
  for (const uri of refused) assert.equal(redirectKind(uri), null, JSON.stringify(uri));
  for (const value of [null, undefined, 42, ['https://a.example/cb']])
    assert.equal(redirectKind(value), null);
  assert.equal(redirectHost(cursorCallback), 'cursor://anysphere.cursor-mcp');
  assert.equal(redirectHost('com.example.agent:/callback'), 'com.example.agent:');
  assert.equal(redirectHost('http://127.0.0.1:5555/cb'), '127.0.0.1');
  assert.equal(redirectHost('https://app.example.com:8443/cb'), 'app.example.com:8443');
});

test('registration keeps the usable redirect addresses and refuses one with none', async (t) => {
  const { app, register, authorizeQuery, inspect } = await oauthApp();
  t.after(() => app.close());
  const mixed = await register(
    {
      redirect_uris: [
        cursorCallback,
        'javascript:alert(1)',
        'http://evil.example/cb',
        'microsoft-edge:https://evil.example/cb',
        'https://app.example.com/cb#x',
        cursorCallback,
        'https://app.example.com/cb',
      ],
    },
    '203.0.113.20',
  );
  assert.equal(mixed.statusCode, 201, mixed.body);
  // The response says what was kept (RFC 7591 §3.2.1).
  assert.deepEqual(mixed.json().redirect_uris, [cursorCallback, 'https://app.example.com/cb']);
  const client = mixed.json().client_id as string;
  // A dropped address was never registered: refused without a redirect.
  for (const redirect of ['http://evil.example/cb', 'microsoft-edge:https://evil.example/cb']) {
    const response = await inspect(authorizeQuery(client, { redirect_uri: redirect }));
    assert.equal(response.statusCode, 400, redirect);
    assert.equal(response.json().redirectTo, undefined, redirect);
  }
  // Each refused kind alone is refused with invalid_redirect_uri.
  const alone = [
    'javascript:alert(1)',
    'data:text/html,x',
    'vbscript:x',
    'file:///tmp/x',
    'blob:https://a.example/x',
    'about:blank',
    'view-source:https://a.example/',
    'ws://127.0.0.1/cb',
    'wss://a.example/cb',
    'ftp://a.example/cb',
    'http://a.example/cb',
    'microsoft-edge:https://a.example/cb',
    'ms-word:ofe|u|https://a.example/x',
    'myapp://callback',
  ];
  for (const [index, uri] of alone.entries()) {
    const response = await register({ redirect_uris: [uri] }, `198.51.100.${index + 100}`);
    assert.equal(response.statusCode, 400, uri);
    assert.equal(response.json().error, 'invalid_redirect_uri', uri);
  }
});

test('Cursor signs in with its app address and gets the code back there', async (t) => {
  const { app, register, authorizeQuery, inspect, decide, token, api, owner } = await oauthApp();
  t.after(() => app.close());
  // Cursor's registration.
  const registered = await register({
    client_name: 'Cursor',
    redirect_uris: [cursorCallback],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  });
  assert.equal(registered.statusCode, 201, registered.body);
  assert.deepEqual(registered.json().redirect_uris, [cursorCallback]);
  const client = registered.json().client_id as string;
  const { verifier, challenge } = pkce();
  const query = authorizeQuery(client, { redirect_uri: cursorCallback, code_challenge: challenge });
  const shown = await inspect(query);
  assert.equal(shown.statusCode, 200, shown.body);
  assert.deepEqual(shown.json().client, {
    id: client,
    name: 'Cursor',
    redirectHost: 'cursor://anysphere.cursor-mcp',
    redirectKind: 'app',
    kind: 'registered',
    localOnly: true,
  });
  // Exact match only for app addresses.
  for (const redirect of [
    `${cursorCallback}/`,
    'cursor://anysphere.cursor-mcp/other',
    'cursor://anysphere.cursor-mcp/oauth/callback?x=1',
    'cursor://evil.example/oauth/callback',
    'vscode://anysphere.cursor-mcp/oauth/callback',
    'https://anysphere.cursor-mcp/oauth/callback',
  ]) {
    const response = await inspect(authorizeQuery(client, { redirect_uri: redirect }));
    assert.equal(response.statusCode, 400, redirect);
    assert.equal(response.json().redirectTo, undefined, redirect);
  }
  // An error after the address is trusted goes back to the app.
  const failed = await inspect(
    authorizeQuery(client, { redirect_uri: cursorCallback, response_type: 'token' }),
  );
  assert.ok(failed.json().redirectTo.startsWith(`${cursorCallback}?error=`));

  const approved = await decide(query, 'approve');
  assert.equal(approved.statusCode, 200, approved.body);
  const redirectTo = approved.json().redirectTo as string;
  assert.ok(redirectTo.startsWith(`${cursorCallback}?code=oac_`), redirectTo);
  const back = new URL(redirectTo);
  assert.equal(back.searchParams.get('state'), 'state-123');
  assert.equal(back.searchParams.get('iss'), origin);
  const exchanged = await token({
    grant_type: 'authorization_code',
    code: back.searchParams.get('code')!,
    client_id: client,
    redirect_uri: cursorCallback,
    code_verifier: verifier,
    resource,
  });
  assert.equal(exchanged.statusCode, 200, exchanged.body);
  assert.equal((await api(exchanged.json().access_token)).statusCode, 200);
  const list = await app.inject({ url: '/api/v1/oauth/connections', headers: { cookie: owner } });
  assert.equal(list.json()[0].redirectHost, 'cursor://anysphere.cursor-mcp');
});

test('VS Code registers its relay pages and loopback addresses, with a long state', async (t) => {
  const { app, register, authorizeQuery, inspect, decide } = await oauthApp();
  t.after(() => app.close());
  const registered = await register({
    client_name: 'Visual Studio Code',
    redirect_uris: vscodeRegistration,
    grant_types: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_method: 'none',
  });
  assert.equal(registered.statusCode, 201, registered.body);
  assert.deepEqual(registered.json().redirect_uris, vscodeRegistration);
  const client = registered.json().client_id as string;
  // Desktop VS Code listens on loopback, on another port when 33418 is taken.
  const local = await inspect(authorizeQuery(client, { redirect_uri: 'http://127.0.0.1:61234/' }));
  assert.equal(local.statusCode, 200, local.body);
  assert.equal(local.json().client.localOnly, false);
  // A remote window returns through vscode.dev with its app address in state (up to 2,048).
  const prefix = 'vscode://dynamicauthprovider/trestl.example.test/authorize?nonce=';
  const state = `${prefix}${'n'.repeat(32)}&windowId=${'w'.repeat(2048 - prefix.length - 32 - 10)}`;
  assert.equal(state.length, 2048);
  const query = authorizeQuery(client, { redirect_uri: 'https://vscode.dev/redirect', state });
  const shown = await inspect(query);
  assert.equal(shown.statusCode, 200, shown.body);
  assert.equal(shown.json().client.redirectKind, 'web');
  assert.equal(shown.json().client.redirectHost, 'vscode.dev');
  const approved = await decide(query, 'approve');
  assert.equal(approved.statusCode, 200, approved.body);
  const back = new URL(approved.json().redirectTo);
  assert.equal(back.origin + back.pathname, 'https://vscode.dev/redirect');
  assert.equal(back.searchParams.get('state'), state);
  // One more character is refused, and back to the app it goes, without the state.
  const tooLong = await inspect(
    authorizeQuery(client, { redirect_uri: 'https://vscode.dev/redirect', state: `${state}x` }),
  );
  assert.equal(tooLong.statusCode, 400);
  assert.equal(new URL(tooLong.json().redirectTo).searchParams.get('state'), null);
  // Nothing but the registered relay page.
  const lookalike = await inspect(
    authorizeQuery(client, { redirect_uri: 'https://vscode.dev/redirect/x' }),
  );
  assert.equal(lookalike.statusCode, 400);
  assert.equal(lookalike.json().redirectTo, undefined);
});

test('client metadata documents keep their usable redirect addresses', async (t) => {
  const clientId = 'https://client.example.com/oauth/cursor.json';
  const fetchOptions: FetchOptions = {
    lookup: async () => [{ address: '93.184.215.14', family: 4 }],
    request: async () => ({
      status: 200,
      headers: {},
      body: Buffer.from(
        JSON.stringify({
          client_id: clientId,
          client_name: 'Desktop app',
          redirect_uris: [cursorCallback, 'javascript:alert(1)', 'http://evil.example/cb'],
        }),
      ),
    }),
  };
  const { app, authorizeQuery, inspect } = await oauthApp(fetchOptions);
  t.after(() => app.close());
  const ok = await inspect(authorizeQuery(clientId, { redirect_uri: cursorCallback }));
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(ok.json().client.localOnly, true);
  const dropped = await inspect(
    authorizeQuery(clientId, { redirect_uri: 'http://evil.example/cb' }),
  );
  assert.equal(dropped.statusCode, 400);
  assert.equal(dropped.json().redirectTo, undefined);
});

test('unknown scopes are ignored at authorize, token and refresh, never granted or echoed', async (t) => {
  const { app, register, authorizeQuery, inspect, connect, token } = await oauthApp();
  t.after(() => app.close());
  const client = (await register()).json().client_id as string;
  const scopesFor = async (scope: string) => {
    const response = await inspect(authorizeQuery(client, { scope }));
    assert.equal(response.statusCode, 200, `${scope} ${response.body}`);
    return response.json().scopes;
  };
  assert.deepEqual(await scopesFor('openid read'), ['read']);
  assert.deepEqual(await scopesFor('read admin'), ['read']);
  assert.deepEqual(await scopesFor('openid profile email offline_access'), ['read', 'write']);
  assert.deepEqual(await scopesFor('Read WRITE anything at all'), ['read', 'write']);
  assert.deepEqual(await scopesFor('openid write'), ['read', 'write']);

  const asked = await connect({ requested: 'openid profile read offline_access' });
  assert.equal(asked.scope, 'read');
  const all = await connect({ requested: 'openid email' });
  assert.equal(all.scope, 'read write');
  const refresh = (refreshToken: string, scope: string) =>
    token({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: all.client,
      scope,
    });
  // A refresh asking only for unknown scopes is a refresh without a scope.
  const plain = await refresh(all.refresh_token, 'openid offline_access');
  assert.equal(plain.statusCode, 200, plain.body);
  assert.equal(plain.json().scope, 'read write');
  const narrowed = await refresh(plain.json().refresh_token, 'openid read');
  assert.equal(narrowed.statusCode, 200, narrowed.body);
  assert.equal(narrowed.json().scope, 'read');
  // Registration keeps only scopes Trestl knows.
  const registered = await register({ scope: 'openid read write offline_access' }, '203.0.113.30');
  assert.equal(registered.json().scope, 'read write');
  const onlyUnknown = await register({ scope: 'openid profile' }, '203.0.113.31');
  assert.equal(onlyUnknown.statusCode, 201);
  assert.equal(onlyUnknown.json().scope, undefined);
});

test('a client that discovers through openid-configuration and asks for openid signs in', async (t) => {
  const { app, decide, api } = await oauthApp();
  t.after(() => app.close());
  const metadata = (await app.inject({ url: '/.well-known/openid-configuration' })).json();
  assert.equal(metadata.issuer, origin);
  const client = (
    await app.inject({
      method: 'POST',
      url: new URL(metadata.registration_endpoint).pathname,
      payload: { client_name: 'OIDC-minded app', redirect_uris: [loopback] },
    })
  ).json().client_id as string;
  assert.ok(client);
  const { verifier, challenge } = pkce();
  const authorize = new URL(metadata.authorization_endpoint);
  for (const [key, value] of Object.entries({
    response_type: 'code',
    client_id: client,
    redirect_uri: 'http://127.0.0.1:40000/callback',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: 'openid profile email offline_access',
    state: 's',
  }))
    authorize.searchParams.set(key, value);
  const approved = await decide(authorize.search.slice(1), 'approve');
  assert.equal(approved.statusCode, 200, approved.body);
  const code = new URL(approved.json().redirectTo).searchParams.get('code')!;
  const exchanged = await app.inject({
    method: 'POST',
    url: new URL(metadata.token_endpoint).pathname,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: form({
      grant_type: 'authorization_code',
      code,
      client_id: client,
      code_verifier: verifier,
    }),
  });
  assert.equal(exchanged.statusCode, 200, exchanged.body);
  assert.equal(exchanged.json().scope, 'read write');
  assert.equal(exchanged.json().id_token, undefined);
  assert.equal((await api(exchanged.json().access_token)).statusCode, 200);
});

test('OAUTH_CONNECTION_DAYS accepts whole days from 1 to 365', async () => {
  const { connectionDays } = await import('../server/oauth/lifetime.ts');
  assert.equal(connectionDays(undefined), 30);
  assert.equal(connectionDays(''), 30);
  assert.equal(connectionDays(' 7 '), 7);
  assert.equal(connectionDays('1'), 1);
  assert.equal(connectionDays('365'), 365);
  for (const value of ['0', '366', '-1', '1.5', '30d', 'abc', '1e2', '0x10'])
    assert.throws(() => connectionDays(value), /OAUTH_CONNECTION_DAYS/, value);
});

test('a connection ends OAUTH_CONNECTION_DAYS after approval, however much it is used', async (t) => {
  process.env.OAUTH_CONNECTION_DAYS = '2';
  const realNow = Date.now;
  t.after(() => {
    Date.now = realNow;
    delete process.env.OAUTH_CONNECTION_DAYS;
  });
  const { app, connect, token, api, owner, db, inspect, authorizeQuery, register } =
    await oauthApp();
  t.after(() => app.close());
  const client = (await register()).json().client_id as string;
  assert.equal((await inspect(authorizeQuery(client))).json().connectionDays, 2);
  const started = Date.now();
  const connection = await connect();
  const list = async (url = '/api/v1/oauth/connections') =>
    (await app.inject({ url, headers: { cookie: owner } })).json();
  const [row] = await list();
  const end = new Date(row.expiresAt).getTime();
  assert.ok(Math.abs(end - (started + 2 * 86400_000)) < 60_000, row.expiresAt);
  assert.equal((await list('/api/v1/admin/oauth/connections'))[0].expiresAt, row.expiresAt);

  // Half an hour before the end, a refresh returns tokens that stop at the end.
  Date.now = () => end - 1800_000;
  const late = await token({
    grant_type: 'refresh_token',
    refresh_token: connection.refresh_token,
    client_id: connection.client,
  });
  assert.equal(late.statusCode, 200, late.body);
  assert.ok(late.json().expires_in <= 1800 && late.json().expires_in > 1790, late.body);
  const stored = await db.query<{ kind: string; expires_at: Date }>(
    'SELECT kind, expires_at FROM oauth_tokens WHERE rotated_at IS NULL',
  );
  for (const tokenRow of stored.rows)
    assert.ok(new Date(tokenRow.expires_at).getTime() <= end, tokenRow.kind);
  assert.equal((await api(late.json().access_token)).statusCode, 200);

  // After the end: the access token is refused and the refresh fails; the app signs in again.
  Date.now = () => end + 1000;
  assert.equal((await api(late.json().access_token)).statusCode, 401);
  const after = await token({
    grant_type: 'refresh_token',
    refresh_token: late.json().refresh_token,
    client_id: connection.client,
  });
  assert.equal(after.statusCode, 400);
  assert.equal(after.json().error, 'invalid_grant');
  assert.equal((await db.query('SELECT 1 FROM oauth_tokens')).rows.length, 0);
  Date.now = realNow;

  // A row past its end (the database clock) disappears from the lists and stops working.
  const other = await connect();
  assert.equal((await api(other.access_token)).statusCode, 200);
  await db.query("UPDATE oauth_grants SET expires_at = NOW() - INTERVAL '1 second'");
  assert.equal((await api(other.access_token)).statusCode, 401);
  assert.deepEqual(await list(), []);
  assert.deepEqual(await list('/api/v1/admin/oauth/connections'), []);
});

test('connections made before the end was stored get one from when they were made', async (t) => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { openDatabase } = await import('../server/db.ts');
  const dir = await mkdtemp(join(tmpdir(), 'trestl-oauth-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = await openDatabase({ dataDir: dir });
  // An older database: the column was added, but this row has no end yet.
  await first.query(
    `INSERT INTO oauth_grants(id,user_id,workspace_id,client_id,client_name,redirect_host,scope,
       resource,offline,created_at) VALUES ('old','u','w','c','App','127.0.0.1','read','r',true,
       '2026-11-01T00:00:00Z')`,
  );
  await first.query("UPDATE oauth_grants SET expires_at=NULL WHERE id='old'");
  await first.close();
  const second = await openDatabase({ dataDir: dir });
  const row = (
    await second.query<{ expires_at: Date }>("SELECT expires_at FROM oauth_grants WHERE id='old'")
  ).rows[0];
  assert.equal(new Date(row.expires_at).toISOString(), '2026-12-01T00:00:00.000Z');
  await second.close();
});

test('OAUTH_CLIENT_METADATA=off stops advertising and fetching client metadata documents', async (t) => {
  let requests = 0;
  const fetchOptions: FetchOptions = {
    lookup: async () => {
      requests++;
      return [{ address: '93.184.215.14', family: 4 }];
    },
    request: async () => {
      requests++;
      return { status: 500, headers: {}, body: Buffer.from('') };
    },
  };
  process.env.OAUTH_CLIENT_METADATA = 'off';
  t.after(() => {
    delete process.env.OAUTH_CLIENT_METADATA;
  });
  const { app, authorizeQuery, inspect, connect } = await oauthApp(fetchOptions);
  t.after(() => app.close());
  for (const url of [
    '/.well-known/oauth-authorization-server',
    '/.well-known/openid-configuration',
  ])
    assert.equal((await app.inject({ url })).json().client_id_metadata_document_supported, false);
  const refused = await inspect(
    authorizeQuery('https://client.example.com/oauth/metadata.json', {
      redirect_uri: 'http://localhost:1/callback',
    }),
  );
  assert.equal(refused.statusCode, 400);
  assert.equal(refused.json().error, 'invalid_client');
  assert.equal(refused.json().redirectTo, undefined);
  assert.equal(requests, 0, 'no outbound request');
  // Registration keeps working.
  assert.equal((await connect()).scope, 'read write');
  process.env.OAUTH_CLIENT_METADATA = 'on';
  assert.equal(
    (await app.inject({ url: '/.well-known/oauth-authorization-server' })).json()
      .client_id_metadata_document_supported,
    true,
  );
});

test('connection events are logged once each, with who ended it and no token material', async (t) => {
  const { setOAuthLogger } = await import('../server/oauth/grants.ts');
  const { app, connect, token, owner, member, memberId, db } = await oauthApp();
  const events: Record<string, unknown>[] = [];
  const all: unknown[] = [];
  setOAuthLogger({
    info: (fields, message) => {
      events.push(fields as Record<string, unknown>);
      all.push([fields, message]);
    },
  });
  t.after(() => {
    setOAuthLogger(null);
    return app.close();
  });
  const take = () => events.splice(0);
  const connections = async (cookie: string) =>
    (await app.inject({ url: '/api/v1/oauth/connections', headers: { cookie } })).json();
  const ownerId = (
    await app.inject({ url: '/api/v1/auth/status', headers: { cookie: owner } })
  ).json().user.id;

  const mine = await connect();
  const [approved] = take();
  assert.deepEqual(Object.keys(approved).sort(), [
    'clientKind',
    'clientName',
    'event',
    'expiresAt',
    'grantId',
    'scope',
    'userId',
  ]);
  assert.equal(approved.event, 'oauth.connection.approved');
  assert.equal(approved.userId, ownerId);
  assert.equal(approved.clientName, 'Test app');
  assert.equal(approved.clientKind, 'registered');
  assert.equal(approved.scope, 'write');

  // The person ends it.
  const [own] = await connections(owner);
  await app.inject({
    method: 'DELETE',
    url: `/api/v1/oauth/connections/${own.id}`,
    headers: { cookie: owner, origin },
  });
  assert.deepEqual(take(), [
    {
      event: 'oauth.connection.revoked',
      grantId: own.id,
      userId: ownerId,
      clientName: 'Test app',
      by: 'person',
    },
  ]);
  // An administrator ends someone else's.
  await connect({ cookie: member });
  take();
  const [theirs] = await connections(member);
  await app.inject({
    method: 'DELETE',
    url: `/api/v1/admin/oauth/connections/${theirs.id}`,
    headers: { cookie: owner, origin },
  });
  assert.deepEqual(take(), [
    {
      event: 'oauth.connection.revoked',
      grantId: theirs.id,
      userId: memberId,
      clientName: 'Test app',
      by: 'administrator',
      actorId: ownerId,
    },
  ]);
  // The app ends it through the revocation endpoint; a second call logs nothing.
  const byApp = await connect();
  take();
  for (let i = 0; i < 2; i++)
    await app.inject({
      method: 'POST',
      url: '/oauth/revoke',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: form({ token: byApp.refresh_token, client_id: byApp.client }),
    });
  assert.deepEqual(
    take().map((e) => [e.event, e.by]),
    [['oauth.connection.revoked', 'app']],
  );
  // A refresh token used again after the grace period.
  const reused = await connect();
  take();
  const refresh = () =>
    token({
      grant_type: 'refresh_token',
      refresh_token: reused.refresh_token,
      client_id: reused.client,
    });
  await refresh();
  await db.query(
    "UPDATE oauth_tokens SET rotated_at=NOW() - INTERVAL '11 seconds' WHERE rotated_at IS NOT NULL",
  );
  await refresh();
  assert.deepEqual(
    take().map((e) => [e.event, e.by]),
    [
      ['oauth.refresh_token.reused', undefined],
      ['oauth.connection.revoked', 'refresh-token-reuse'],
    ],
  );
  // A disabled account.
  await connect({ cookie: member });
  take();
  await app.inject({
    method: 'PATCH',
    url: `/api/v1/users/${memberId}/access`,
    headers: { cookie: owner, origin },
    payload: { disabled: true },
  });
  assert.deepEqual(
    take().map((e) => [e.event, e.by, e.userId]),
    [['oauth.connection.revoked', 'account-disabled', memberId]],
  );
  // The end of a connection, once, whether a refresh or cleanup finds it first.
  const expiring = await connect();
  const second = await connect();
  take();
  await db.query("UPDATE oauth_grants SET expires_at = NOW() - INTERVAL '1 second'");
  await token({
    grant_type: 'refresh_token',
    refresh_token: expiring.refresh_token,
    client_id: expiring.client,
  });
  await cleanup(db, true);
  await cleanup(db, true);
  const expired = take();
  assert.deepEqual(
    expired.map((e) => e.event),
    ['oauth.connection.expired', 'oauth.connection.expired'],
  );
  assert.equal(new Set(expired.map((e) => e.grantId)).size, 2);
  assert.ok(second && mine);
  // Nothing secret in any event: no token, code or hash.
  assert.ok(all.length >= 9);
  const everything = JSON.stringify(all);
  assert.doesNotMatch(everything, /oat_|ort_|oac_|[0-9a-f]{64}/);
});
