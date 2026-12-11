import test from 'node:test';
import assert from 'node:assert/strict';
import { appTools } from '../server/mcp/apps.ts';
import { oauthApiRoutes, tools } from '../server/mcp/tools.ts';
import { mcpApp, oauthToken } from './mcp-fixture.ts';

const origin = 'https://trestl.example.test';

/** A route pattern such as `/api/v1/items/:id` as a regular expression for concrete paths. */
const patternOf = (route: string) => {
  const [method, path] = route.split(' ');
  return {
    route,
    method,
    path: new RegExp(`^${path.replace(/:[A-Za-z]+/g, '[^/]+')}$`),
    // A literal segment wins over a parameter, as in Fastify's router.
    literal: !path.includes(':'),
  };
};
const routeOf = (method: string, path: string) => {
  const matches = oauthApiRoutes
    .map(patternOf)
    .filter((p) => p.method === method && p.path.test(path));
  return (matches.find((p) => p.literal) ?? matches[0])?.route;
};

test('an OAuth connection reaches every route the MCP tools call', async (t) => {
  const previous = process.env.APP_ORIGIN;
  process.env.APP_ORIGIN = origin;
  t.after(() => {
    if (previous === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = previous;
  });
  const { app, cookie, call } = await mcpApp();
  t.after(() => app.close());
  const bearer = await oauthToken(app, cookie, 'write');

  // Record what the tools ask of the REST API while they run.
  const called: string[] = [];
  const inject = app.inject.bind(app);
  (app as { inject: unknown }).inject = (options: { method?: string; url?: string }) => {
    if (options?.url?.startsWith('/api/v1/'))
      called.push(`${options.method ?? 'GET'} ${options.url.split('?')[0]}`);
    return inject(options as never);
  };
  const used = new Set<string>();
  const run = async (name: string, args: object = {}) => {
    used.add(name);
    const result = await call(bearer, name, args);
    assert.equal(result.error, undefined, `${name}: ${result.error}`);
    return result.data;
  };

  await run('get_current_user');
  await run('list_projects');
  await run('list_users');
  const parent = (
    await run('create_work_item', { title: 'Parent', project: 'K8S', idempotencyKey: 'p-1' })
  ).item;
  const child = (
    await run('create_work_item', {
      title: 'Child',
      project: 'K8S',
      parent: parent.identifier,
      assignee: 'me',
      idempotencyKey: 'c-1',
    })
  ).item;
  await run('search_work_items', { query: 'Child', project: 'K8S', assignee: 'me' });
  const read = await run('get_work_item', { item: child.identifier });
  await run('update_work_item', {
    item: child.identifier,
    expectedRevision: read.item.revision,
    title: 'Child, renamed',
    project: 'K8S',
    parent: 'none',
    assignee: 'none',
  });
  await run('add_comment', { item: child.identifier, body: 'Looks good', idempotencyKey: 'm-1' });
  await run('list_ready_work', { project: 'K8S' });
  await run('claim_work_item', { item: child.identifier, idempotencyKey: 'cl-1' });
  await run('hand_off_work_item', {
    item: child.identifier,
    idempotencyKey: 'h-1',
    comment: 'Done',
  });
  await run('claim_work_item', { item: parent.identifier, idempotencyKey: 'cl-2' });
  await run('release_work_item', { item: parent.identifier, idempotencyKey: 'r-1' });
  await run('show_work_item', { item: parent.identifier });
  await run('show_ready_work', { project: 'K8S' });
  await run('show_project_board', { project: 'K8S' });

  // Every tool ran, and succeeded: a route missing from the list would have been a 403.
  assert.deepEqual(
    [...tools, ...appTools].map((tool) => tool.name).filter((name) => !used.has(name)),
    [],
  );
  assert.ok(called.length > 0, 'the tools call the API through app.inject');
  for (const call of called) {
    const [method, path] = call.split(' ');
    assert.ok(routeOf(method, path), `${call} is not in oauthApiRoutes`);
  }
  // And the list holds nothing the tools do not use.
  const reached = new Set(called.map((c) => routeOf(...(c.split(' ') as [string, string]))));
  assert.deepEqual(
    oauthApiRoutes.filter((route) => !reached.has(route)),
    [],
  );
});

test('an OAuth connection is refused everywhere else; a personal API token is not', async (t) => {
  const previous = process.env.APP_ORIGIN;
  process.env.APP_ORIGIN = origin;
  t.after(() => {
    if (previous === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = previous;
  });
  const { app, auth, cookie, projectId } = await mcpApp();
  t.after(() => app.close());
  const bearer = await oauthToken(app, cookie, 'write');
  const tokens = await app.inject({ url: '/api/v1/tokens', headers: { cookie } });
  const tokenId = tokens.json().data[0].id as string;
  const tokenCount = tokens.json().data.length as number;
  const send = (authorization: string, method: string, url: string, payload?: object) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: { authorization },
      ...(payload ? { payload } : {}),
    });

  const refused: Array<[string, string, object?]> = [
    ['GET', '/api/v1/export'],
    ['GET', `/api/v1/projects/${projectId}/export`],
    ['POST', '/api/v1/projects', { key: 'NEW', name: 'New' }],
    ['PATCH', `/api/v1/projects/${projectId}`, { name: 'Renamed' }],
    ['DELETE', `/api/v1/projects/${projectId}`],
    ['GET', '/api/v1/tokens'],
    ['POST', '/api/v1/tokens', { name: 'x', scope: 'write' }],
    ['DELETE', `/api/v1/tokens/${tokenId}`],
    ['GET', '/api/v1/admin/authentication'],
    ['GET', '/api/v1/admin/oauth/connections'],
    ['GET', '/api/v1/oauth/connections'],
    ['PATCH', '/api/v1/auth/account', { name: 'x' }],
    ['POST', '/api/v1/auth/logout', {}],
    ['POST', '/api/v1/users', { name: 'x', email: 'x@example.test', password: 'abcdefghijkl' }],
    ['PATCH', '/api/v1/workspaces/current', { name: 'Renamed' }],
    ['GET', '/api/v1/mcp/info'],
    ['GET', `/api/v1/projects/${projectId}/canvases`],
    ['POST', `/api/v1/projects/${projectId}/canvases`, { title: 'x' }],
    ['POST', '/api/v1/images', {}],
    ['POST', '/api/v1/project-import/preview', { package: {} }],
    ['POST', '/api/v1/items/batch', { ids: [], changes: {} }],
    ['GET', '/api/v1/notifications'],
    ['GET', '/api/v1/no-such-route'],
    ['HEAD', '/api/v1/items'],
  ];
  for (const [method, url, payload] of refused) {
    const response = await send(bearer, method, url, payload);
    assert.equal(response.statusCode, 403, `${method} ${url}: ${response.body}`);
  }
  // The project and the token survived.
  const project = await send(auth.writer, 'GET', `/api/v1/projects/${projectId}`);
  assert.equal(project.statusCode, 200);
  const after = await app.inject({ url: '/api/v1/tokens', headers: { cookie } });
  assert.equal(after.json().data.length, tokenCount);

  // A personal API token keeps its reach.
  for (const [method, url] of [
    ['GET', '/api/v1/export'],
    ['GET', '/api/v1/notifications'],
    ['GET', `/api/v1/projects/${projectId}/canvases`],
  ]) {
    const response = await send(auth.writer, method, url);
    assert.equal(response.statusCode, 200, `${method} ${url}: ${response.body}`);
  }
});
