import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import type { AppContext } from '../server/context.ts';
import { backfillIssueSources } from '../server/integrations.ts';
import { identity, mappingId, type ImportedIssue } from '../server/git-sync.ts';
import { createApp } from '../server/app.ts';
import { testForge } from './git-sync-fixture.ts';
import { initialPolicy } from '../shared/git.ts';
import type { WorkItem } from '../shared/types.ts';
import { repositoryClient } from '../server/integration-provider.ts';

async function setup(t: import('node:test').TestContext) {
  // These tests drive every turn via the manual sync endpoint. Keep a slow
  // run from racing the real scheduler covered in repository-sync.postgres.ts.
  t.mock.timers.enable({ apis: ['setInterval'] });
  const forge = await testForge();
  const env = { ...process.env };
  process.env.APP_SECRET = 'testing-only-not-a-real-credential-12345';
  process.env.GITEA_OAUTH_URL = forge.origin;
  process.env.GITEA_OAUTH_CLIENT_ID = 'test-app';
  process.env.GITEA_OAUTH_CLIENT_SECRET = 'test-secret';
  process.env.APP_ORIGIN = 'http://127.0.0.1:4317';
  const app = await createApp({ dataDir: ':memory:', databaseUrl: '' });
  t.after(async () => {
    await app.close();
    forge.close();
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
  });
  const login = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    payload: { name: 'Admin', email: 'admin@example.test', password: 'local-fixture-password' },
  });
  assert.equal(login.statusCode, 201, login.body);
  const headers = { cookie: login.cookies.map((c) => c.name + '=' + c.value).join('; ') };
  async function request(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    payload?: object,
    expected?: number,
  ) {
    const res = await app.inject({ method, url: '/api/v1' + path, headers, payload });
    if (expected !== undefined) assert.equal(res.statusCode, expected, res.body);
    else assert.ok(res.statusCode < 300, method + ' ' + path + ' ' + res.body);
    return res.body ? res.json() : null;
  }
  const projectId = (await request('POST', '/projects', { name: 'Summer launch', key: 'SUM' })).id;
  const connectionId = (
    await request('POST', '/git/connections', {
      name: 'Team',
      provider: 'gitea',
      shared: true,
      baseUrl: forge.origin,
      token: 'test-token',
    })
  ).id;
  const binding = await request('POST', '/integrations', {
    projectId,
    connectionId,
    name: 'Payments',
    repository: 'acme/payments',
    policy: { ...initialPolicy, syncState: true, label: 'launch', development: true },
  });
  const sync = () => request('POST', '/integrations/' + binding.id + '/sync', {});
  const items = async (): Promise<WorkItem[]> => (await request('GET', '/items')).data;
  const get = async (id: string): Promise<WorkItem> => (await request('GET', '/items/' + id)).item;
  const git = async (item: WorkItem, action: object, expected?: number) =>
    request(
      'POST',
      '/items/' + item.id + '/git',
      { expectedRevision: item.revision, requestId: randomUUID(), ...action },
      expected,
    );
  const ctx = (app as typeof app & { context: AppContext }).context;
  return {
    ctx,
    app,
    forge,
    headers,
    request,
    items,
    get,
    git,
    sync,
    connectionId,
    projectId,
    binding,
  };
}

test('project repositories, selective backlog intake, two-way fields and local notes', async (t) => {
  const { request, forge, projectId, binding, connectionId, sync, items, get, git } =
    await setup(t);
  assert.equal(
    (await request('GET', '/git/connections/' + connectionId + '/repositories')).length,
    2,
  );
  const [repo] = await request('GET', '/projects/' + projectId + '/repositories');
  assert.equal(repo.canWrite, true);
  assert.equal(repo.policy.label, 'launch');
  await sync();
  const [item] = await items();
  assert.equal((await items()).length, 1);
  assert.equal(item.status, 'backlog');
  await sync();
  assert.equal((await get(item.id)).revision, item.revision);
  const path = '/items/' + item.id;
  await request('POST', path + '/comments', { body: 'internal only' });
  await request('PATCH', path, {
    title: 'Edit from Trestl',
    priority: 'urgent',
    status: 'in_progress',
  });
  forge.issues[0].body = 'Edit from repository';
  await sync();
  assert.equal(forge.issues[0].title, 'Edit from Trestl');
  assert.equal((await get(item.id)).description, 'Edit from repository');
  assert.equal(forge.comments.length, 0);
  const reply = { action: 'reply', body: 'Published reply', requestId: randomUUID() };
  await git(await get(item.id), reply);
  await git(await get(item.id), reply);
  await git(await get(item.id), { ...reply, body: 'different reply' }, 409);
  await sync();
  assert.equal(forge.comments.length, 1);
  assert.ok(
    (await request('GET', path)).activity.some((a: { body: string }) => a.body === reply.body),
  );
  await request('PATCH', path, { status: 'done' });
  await sync();
  assert.equal(forge.issues[0].state, 'closed');
  forge.issues[0].state = 'open';
  await sync();
  assert.equal((await get(item.id)).status, 'backlog');
  assert.equal((await get(item.id)).priority, 'urgent');
  await request('DELETE', '/integrations/' + binding.id);
  assert.equal((await get(item.id)).source?.connected, false);
  const other = await request('POST', '/projects', { name: 'New project', key: 'OTHER' });
  const reconnected = await request('POST', '/integrations', {
    name: 'Payments',
    repository: binding.repository,
    connectionId,
    projectId: other.id,
    policy: binding.policy,
  });
  await request('POST', '/integrations/' + reconnected.id + '/sync', {});
  assert.equal((await get(item.id)).source?.connected, false);
  assert.equal((await items()).find((i) => i.projectId === other.id)?.source?.number, 1);
});

test('publication is explicit, private work stays local, retries and conflicts preserve a single issue', async (t) => {
  const { ctx, request, items, forge, projectId, binding, sync, get, git } = await setup(t);
  const payload = { title: 'New work', projectId, repositoryId: binding.id };
  await request('POST', '/items', { ...payload, visibility: 'private' }, 409);
  await request(
    'POST',
    '/items',
    { ...payload, description: '[internal](#/mention/user/abc)' },
    400,
  );
  const other = await request('POST', '/projects', { key: 'NEW', name: 'Other project' });
  await request('POST', '/items', { ...payload, projectId: other.id }, 403);
  assert.equal((await items()).length, 0);
  const local = await request('POST', '/items', { title: 'Local only', projectId });
  const item = await request('POST', '/items', payload);
  const path = '/items/' + item.id;
  forge.flags.lostResponse = true;
  await sync();
  assert.equal(forge.issues.length, 4);
  await sync();
  assert.equal((await get(item.id)).source?.number, 4);
  assert.equal((await get(local.id)).source, undefined);
  assert.equal(forge.issues.length, 4);
  assert.equal((await items()).filter((row) => row.source?.number === 4).length, 1);
  await request('PATCH', path, { title: 'Local edit' });
  forge.issues[3].title = 'Remote edit';
  await sync();
  const [pending] = await request('GET', path + '/git');
  assert.equal(pending.conflict.title, 'Remote edit');
  assert.equal((await get(item.id)).title, 'Local edit');
  await git(await get(item.id), { action: 'resolve', id: pending.id, choice: 'local' });
  await sync();
  assert.equal(forge.issues[3].title, 'Local edit');
  await git(local, { action: 'publish', repositoryId: binding.id });
  await sync();
  assert.equal((await get(local.id)).source?.number, 5);
  await git(await get(item.id), { action: 'unlink' });
  assert.equal((await request('GET', path)).links[0].url, forge.origin + '/acme/payments/issues/4');
  await backfillIssueSources(ctx);
  forge.issues[3].labels = [{ name: 'launch' }];
  await sync();
  assert.equal((await get(item.id)).source, undefined);
  assert.ok(!(await items()).some((row) => row.source?.number === 4));
  const imported = (await items()).find((row) => row.source?.number === 1)!;
  await request('DELETE', '/items/' + imported.id);
  await sync();
  assert.ok(!(await items()).some((row) => row.source?.number === 1));
});

test('OAuth binds the project, renews encrypted credentials and maps synced labels and assignees', async (t) => {
  const { ctx, app, headers, projectId, request, forge, binding, sync, items, get } =
    await setup(t);
  const { authorizationUrl } = await request('POST', '/git/oauth/authorize', {
    projectId,
    provider: 'gitea',
  });
  const url = new URL(authorizationUrl);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  const callback = '/api/v1/git/oauth/callback?code=test&state=' + url.searchParams.get('state');
  const result = await app.inject({ method: 'GET', headers, url: callback });
  assert.equal(result.statusCode, 303);
  assert.ok(
    result.headers.location?.includes('/project/' + projectId + '?tab=resources&git=gitea'),
  );
  assert.equal((await app.inject({ method: 'GET', headers, url: callback })).statusCode, 400);
  const accounts = await request('GET', '/git/connections');
  assert.equal(accounts.length, 2);
  assert.ok(!JSON.stringify(accounts).includes('oauth-access'));
  assert.ok(!JSON.stringify(accounts).includes('oauth-refresh'));
  const personal = accounts.find((row: { authType: string }) => row.authType === 'oauth');
  const stored = await ctx.store.get<import('../server/git-connections.ts').GitConnection>(
    'gitConnections',
    personal.id,
  );
  assert.ok(stored?.oauth);
  assert.ok(!JSON.stringify(stored).includes('oauth-access'));
  assert.ok(!JSON.stringify(stored).includes('oauth-refresh'));
  await ctx.store.put('gitConnections', { ...stored, oauth: { ...stored.oauth, expiresAt: 0 } });
  await request('GET', '/git/connections/' + personal.id + '/repositories');
  assert.deepEqual(forge.writes, [
    'POST /login/oauth/access_token',
    'POST /login/oauth/access_token',
  ]);
  await request('PATCH', '/integrations/' + binding.id, {
    ...binding.policy,
    syncAssignees: true,
    syncLabels: true,
  });
  await sync();
  const [item] = await items();
  await request('PATCH', '/items/' + item.id, { labels: ['other'], assigneeId: personal.userId });
  await sync();
  assert.deepEqual(forge.issues[0].assignees, [{ login: 'developer' }]);
  assert.equal(forge.issues[0].labels[0].name, 'other');
  forge.issues[0].assignees = [];
  forge.issues[0].labels = [{ name: 'launch' }];
  await sync();
  assert.deepEqual((await get(item.id)).labels, ['launch']);
  assert.equal((await get(item.id)).assigneeId, null);
});
test('an assignee who loses project access can still be replaced or removed', async (t) => {
  const { ctx, app, headers, projectId, request, forge, binding, sync, items, get } =
    await setup(t);
  const { authorizationUrl } = await request('POST', '/git/oauth/authorize', {
    projectId,
    provider: 'gitea',
  });
  const state = new URL(authorizationUrl).searchParams.get('state');
  await app.inject({
    method: 'GET',
    headers,
    url: '/api/v1/git/oauth/callback?code=test&state=' + state,
  });
  const connections =
    await ctx.store.list<import('../server/git-connections.ts').GitConnection>('gitConnections');
  const mine = connections.find((row) => row.oauth)!;
  const alice = await request('POST', '/users', {
    name: 'Alice',
    email: 'alice@example.test',
    password: 'local-fixture-password',
  });
  await ctx.store.put('gitConnections', {
    ...mine,
    id: 'alice-connection',
    userId: alice.id,
    oauth: { ...mine.oauth!, login: 'alice' },
  });
  await request('PATCH', '/integrations/' + binding.id, { ...binding.policy, syncAssignees: true });
  await sync();
  const [{ id }] = await items();
  const assign = (assigneeId: string) => request('PATCH', '/items/' + id, { assigneeId });
  await assign(alice.id);
  await sync();
  assert.deepEqual(forge.issues[0].assignees, [{ login: 'alice' }]);

  await request('PATCH', '/projects/' + projectId, { visibility: 'private' });
  await assign(mine.userId);
  await sync();
  assert.deepEqual(await request('GET', '/items/' + id + '/git'), []);
  assert.deepEqual(forge.issues[0].assignees, [{ login: 'developer' }]);

  // Someone without access is never assigned from the repository, but is cleared with it.
  forge.issues[0].assignees = [{ login: 'alice' }];
  await sync();
  assert.equal((await get(id)).assigneeId, mine.userId);
  await ctx.store.put<WorkItem>('items', { ...(await get(id)), assigneeId: alice.id });
  forge.issues[0].assignees = [];
  await sync();
  assert.equal((await get(id)).assigneeId, null);
});

test('verified development events link the pull request once and move active work into review', async (t) => {
  const { app, request, sync, binding, items, get } = await setup(t);
  await sync();
  const [item] = await items();
  await request('PATCH', '/items/' + item.id, { status: 'in_progress' });
  const hook = await request('GET', '/integrations/' + binding.id + '/webhook');
  const payload = JSON.stringify({
    repository: { full_name: 'acme/payments' },
    pull_request: { number: 7, title: 'Fixes #1', state: 'open' },
  });
  const send = (sig: string) =>
    app.inject({
      method: 'POST',
      url: hook.path,
      payload,
      headers: { 'content-type': 'application/json', 'x-gitea-signature': sig },
    });
  assert.equal((await send('invalid')).statusCode, 401);
  const mac = createHmac('sha256', hook.secret).update(payload).digest('hex');
  assert.equal((await send(mac)).statusCode, 202);
  assert.equal((await send(mac)).statusCode, 202);
  assert.equal((await get(item.id)).status, 'in_review');
  assert.equal((await request('GET', '/items/' + item.id)).links.length, 1);
});
test('a branch named after a former identifier still links to its item', async (t) => {
  const { app, request, sync, binding, items, projectId } = await setup(t);
  await sync();
  const [item] = await items();
  const number = item.identifier.split('-')[1];
  await app
    .getDecorator<AppContext>('context')
    .db.query(
      "INSERT INTO item_former_identifiers(workspace_id,identifier,item_id,project_id) VALUES ('default',$1,$2,$3)",
      [`WINTER-${number}`, item.id, projectId],
    );
  const hook = await request('GET', '/integrations/' + binding.id + '/webhook');
  const short = Number(number);
  for (const name of [
    `winter-${number}`,
    `winter-${short}`,
    `winter-${short}0`,
    `winters-${number}`,
    `autumn-${number}`,
  ]) {
    const payload = JSON.stringify({
      repository: { full_name: 'acme/payments' },
      ref: `refs/heads/${name}-checkout`,
      after: 'a'.repeat(40),
    });
    const response = await app.inject({
      method: 'POST',
      url: hook.path,
      payload,
      headers: {
        'content-type': 'application/json',
        'x-gitea-signature': createHmac('sha256', hook.secret).update(payload).digest('hex'),
      },
    });
    assert.equal(response.statusCode, 202);
  }
  assert.deepEqual(
    (await request('GET', '/items/' + item.id)).links
      .map((link: { title: string }) => link.title)
      .sort(),
    [`Branch · winter-${number}-checkout`, `Branch · winter-${short}-checkout`].sort(),
  );
});
test('GitLab subgroup projects use project paths, local issue numbers, notes and state events', async () => {
  const client = repositoryClient(
    { provider: 'gitlab', baseUrl: 'https://gitlab.com', repository: 'org/team/project' },
    'test',
    {
      fetch: async (url, init) => {
        const path = new URL(String(url)).pathname;
        assert.ok(path.startsWith('/api/v4/projects/org%2Fteam%2Fproject/issues/3'));
        if (path.endsWith('/notes'))
          return Response.json({ id: 44, body: 'Hi', author: { username: 'lee' } });
        if (init?.method === 'PUT')
          assert.equal(JSON.parse(String(init.body)).state_event, 'close');
        return Response.json({
          id: 88,
          iid: 3,
          title: 'Example',
          description: 'Details',
          state: init?.method === 'PUT' ? 'closed' : 'opened',
        });
      },
    },
  );
  const issue = await client.get(3);
  assert.equal(issue.externalUrl, 'https://gitlab.com/org/team/project/-/issues/3');
  assert.equal((await client.save({ closed: true }, issue)).closed, true);
  assert.equal((await client.reply(3, 'Hi')).author, 'lee');
});

test('startup scopes legacy import IDs and preserves removed mappings and local items', async (t) => {
  const { ctx, sync, binding, items, get } = await setup(t);
  await sync();
  const [item] = await items();
  const old = identity(binding, '100');
  const { store } = ctx;
  const scoped = { ...binding, id: randomUUID() };
  await store.put('integrations', scoped);
  const mapping = (await store.get<ImportedIssue>('importedIssues', old))!;
  await store.put('importedIssues', { ...mapping, integrationId: scoped.id, removed: true });
  await store.put('items', { ...item, source: undefined });
  await backfillIssueSources(ctx);
  await backfillIssueSources(ctx);
  assert.equal((await get(item.id)).source, undefined);
  assert.equal(await store.get('importedIssues', old), null);
  assert.equal(
    (await store.get<ImportedIssue>('importedIssues', mappingId(scoped, '100')))?.removed,
    true,
  );
});

test('one default per project, local planning and recovery after write access is restored', async (t) => {
  const { request, forge, connectionId, projectId, binding, sync, items, get, git } =
    await setup(t);
  const policy = { ...initialPolicy, defaultDestination: true, label: 'launch' };
  await request('PATCH', '/integrations/' + binding.id, policy);
  const mobile = await request('POST', '/integrations', {
    connectionId,
    projectId,
    repository: 'acme/mobile',
    name: 'Mobile',
    policy,
  });
  const repositories = await request('GET', '/projects/' + projectId + '/repositories');
  assert.deepEqual(
    repositories
      .filter((r: typeof binding) => r.policy.defaultDestination)
      .map((r: typeof binding) => r.id),
    [mobile.id],
  );
  const native = await request('POST', '/items', { title: 'Private planning', projectId });
  await sync();
  assert.equal((await get(native.id)).source, undefined);
  const item = (await items()).find((i) => i.source)!;
  const path = '/items/' + item.id;
  forge.flags.forbidden = true;
  await request('PATCH', path, { title: 'Retry me', status: 'done' });
  await sync();
  const [job] = await request('GET', path + '/git');
  assert.match(job.error, /403/);
  assert.ok(!job.error.includes('provider secret'));
  assert.equal((await get(item.id)).title, 'Retry me');
  forge.flags.forbidden = false;
  await git(await get(item.id), { action: 'resolve', id: job.id, choice: 'retry' });
  await sync();
  assert.equal(forge.issues[0].title, 'Retry me');
  assert.equal(forge.issues[0].state, 'open');
  assert.equal((await get(item.id)).status, 'done');
  assert.deepEqual(await request('GET', path + '/git'), []);
});

test('GitHub uses the issue number for edits and the stable ID for identity', async () => {
  const calls: string[] = [];
  const client = repositoryClient(
    { provider: 'github', baseUrl: 'https://api.github.com', repository: 'acme/api' },
    'test',
    {
      fetch: async (url, init) => {
        const path = new URL(String(url)).pathname;
        assert.equal(path, '/repos/acme/api/issues/17');
        calls.push(init?.method ?? 'GET');
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        return Response.json({
          id: 7654,
          number: 17,
          title: 'Issue',
          body: 'old',
          state: 'open',
          ...body,
        });
      },
    },
  );
  const item = await client.get(17);
  const result = await client.save({ description: 'new', closed: true }, item);
  assert.equal(result.description, 'new');
  assert.equal(result.closed, true);
  assert.equal(result.id, '7654');
  assert.equal(result.externalUrl, 'https://github.com/acme/api/issues/17');
  assert.deepEqual(calls, ['GET', 'PATCH']);
});
