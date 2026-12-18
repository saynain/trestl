import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { AppContext } from '../server/context.ts';
import { pruneActivity } from '../server/mcp/activity.ts';
import type { AgentPage } from '../shared/agent-activity.ts';
import type { WorkItem, Project } from '../shared/types.ts';
import { activityGroups } from '../src/lib/agent-activity.ts';
import { mcpApp, oauthToken } from './mcp-fixture.ts';

const path = '/api/v1/agent-activity';
const create = {
  title: 'Sensitive title',
  project: 'K8S',
  priority: 'high',
  idempotencyKey: 'create-key',
};
async function setup(t: TestContext) {
  const fixture = await mcpApp();
  const { app, cookie } = fixture;
  t.after(() => app.close());
  const ctx = app.getDecorator<AppContext>('context');
  const read = async (query = '') => {
    const response = await app.inject({ url: path + query, headers: { cookie } });
    assert.equal(response.statusCode, 200, response.body);
    assert.match(String(response.headers['cache-control']), /no-store/);
    return response.json<AgentPage>();
  };
  const waitFor = async (outcome: string) => {
    for (let i = 0; i < 100; i++) {
      const page = await read('?view=all&outcome=' + outcome);
      if (page.data.length) return page.data;
      await delay(35);
    }
    assert.fail('Missing activity: ' + outcome);
  };
  return { ...fixture, ...ctx, read, waitFor };
}

test('only MCP tools contribute, browser history belongs to its user and has no raw content', async (t) => {
  const { app, auth, call, db, read, waitFor, projectId, cookie } = await setup(t);
  for (const url of [path, path + '/stream']) {
    assert.equal((await app.inject({ url })).statusCode, 401);
    for (const authorization of [auth.reader, auth.writer]) {
      assert.equal((await app.inject({ url, headers: { authorization, cookie } })).statusCode, 403);
    }
    assert.equal(
      (await app.inject({ url, headers: { cookie, 'sec-fetch-site': 'cross-site' } })).statusCode,
      403,
    );
  }
  const direct = await app.inject({
    method: 'POST',
    url: '/api/v1/items',
    headers: { authorization: auth.writer, 'x-trestl-mcp-tool': 'create_work_item' },
    payload: { title: 'CLI item', projectId },
  });
  assert.equal(direct.statusCode, 201, direct.body);
  await call(auth.member, 'create_work_item', { ...create, title: 'Member item' });
  assert.deepEqual((await read('?view=all')).data, []);
  const item = (await call(auth.writer, 'create_work_item', create)).data.item;
  const event = (await read('?connections=1')).data[0];
  assert.equal(event.item?.title, create.title);
  assert.equal(event.connection.kind, 'token');
  const rev = async () => (await db.query('SELECT revision FROM bootstrap_revision')).rows;
  const before = await rev();
  for (let i = 0; i < 4; i++)
    await call(auth.reader, 'search_work_items', { query: 'Secret query', project: 'K8S' });
  const reads = await waitFor('read');
  assert.equal(reads[0].project?.id, projectId);
  assert.equal(reads[0].connection.scope, 'read');
  assert.deepEqual(await rev(), before);
  assert.equal((await read()).data.length, 1);
  const update = await call(auth.writer, 'update_work_item', {
    item: item.id,
    expectedRevision: item.revision,
    title: 'Changed title',
    description: 'Sensitive description',
    priority: 'low',
  });
  assert.equal(update.error, undefined, update.error);
  const page = await read('?limit=1&connection=' + event.connection.id + '&project=' + projectId);
  assert.ok(page.nextCursor);
  assert.deepEqual(page.data[0].changes, [
    { field: 'priority', before: 'high', after: 'low' },
    { field: 'title' },
    { field: 'description' },
  ]);
  const older = await read('?cursor=' + page.nextCursor);
  assert.equal(older.data[0].id, event.id);
  assert.equal(older.data[0].item?.title, 'Changed title');
  const same = { item: item.id, expectedRevision: update.data.item.revision, priority: 'low' };
  assert.equal((await call(auth.writer, 'update_work_item', same)).error, undefined);
  assert.ok((await call(auth.writer, 'update_work_item', same)).error);
  await waitFor('conflict');
  await waitFor('unchanged');
  const all = await read('?view=all&recent=1');
  assert.equal(all.latestChange, page.data[0].id);
  const recent = await read('?view=all&limit=1&recent=1');
  assert.equal(recent.data.length, 1);
  assert.equal(recent.recentChanges?.length, 2);
  assert.equal(recent.recentChanges?.[0].id, page.data[0].id);
  assert.equal(
    all.data.filter((e) => e.outcome === 'read').reduce((n, e) => n + e.count, 0),
    4,
  );
  assert.equal((await read('?item=' + item.id)).data.length, 2);
  assert.doesNotMatch(
    JSON.stringify((await db.query('SELECT * FROM mcp_activity')).rows),
    /Sensitive|Changed title|Secret query|create-key|Bearer /,
  );
  const calls = await read('?view=all&tool=update_work_item');
  assert.equal(calls.data.length, 3);
  assert.equal(activityGroups(calls.data).length, 3);
  assert.equal(activityGroups((await read()).data).length, 1);
});

test('handoff effects stay together, replays are distinct, item history uses the scoped query', async (t) => {
  const { app, cookie, auth, call, read, waitFor, db, store } = await setup(t);
  const item = (await call(auth.writer, 'create_work_item', create)).data.item;
  const input = { item: item.identifier, body: 'Private comment', idempotencyKey: 'comment-key' };
  const comment = (await call(auth.writer, 'add_comment', input)).data.comment;
  assert.equal((await call(auth.writer, 'add_comment', input)).data.comment.id, comment.id);
  await call(auth.writer, 'claim_work_item', { item: item.identifier, idempotencyKey: 'claim-it' });
  const pullRequestUrl = 'https://example.test/repo/pull/12';
  const response = await call(auth.writer, 'hand_off_work_item', {
    item: item.identifier,
    idempotencyKey: 'hand-off',
    comment: 'Handoff note',
    pullRequestUrl,
  });
  assert.equal(response.error, undefined, response.error);
  const events = (await read()).data;
  assert.equal(events.length, 4);
  assert.equal(events[0].pullRequest?.url, pullRequestUrl);
  assert.deepEqual(
    events[0].changes?.map((c) => c.field),
    ['status', 'pullRequest', 'comment'],
  );
  assert.equal(events[2].commentId, comment.id);
  assert.equal((await waitFor('replayed')).length, 1);
  assert.doesNotMatch(
    JSON.stringify((await db.query('SELECT * FROM mcp_activity')).rows),
    /Private comment|Handoff note|example.test/,
  );
  await db.query(
    `INSERT INTO entities(collection,id,data) SELECT 'activity','unrelated-'||n,'{"itemId":"elsewhere"}'::jsonb FROM generate_series(1,10000) AS n`,
  );
  const list = t.mock.method(store, 'list');
  const detail = await app.inject({ url: '/api/v1/items/' + item.id, headers: { cookie } });
  assert.equal(detail.statusCode, 200);
  assert.ok(detail.json().activity.some((a: { id: string }) => a.id === events[0].activityId));
  assert.ok(detail.json().activity.every((a: { itemId: string }) => a.itemId === item.id));
  assert.ok(!list.mock.calls.some((c) => c.arguments[0] === 'activity'));
  await store.remove('links', response.data.link.id);
  assert.equal((await read()).data[0].pullRequest, undefined);
  await store.remove('items', item.id);
  assert.deepEqual((await read('?view=all')).data, []);
});

test('current item and ancestor membership gate old events, including successful reads', async (t) => {
  const { call, auth, store, read, waitFor, projectId } = await setup(t);
  const item = (await call(auth.member, 'create_work_item', create)).data.item as WorkItem;
  await call(auth.reader, 'get_work_item', { item: item.id });
  await call(auth.writer, 'add_comment', { item: item.id, body: 'Hi', idempotencyKey: 'comment' });
  await waitFor('read');
  assert.equal((await read('?view=all')).data.length, 2);
  const project = (await store.get<Project>('projects', projectId))!;
  await store.put('projects', {
    ...project,
    visibility: 'private',
    ownerId: item.creatorId,
    memberIds: [],
  });
  assert.equal((await read('?view=all')).data.length, 0);
  await store.put('projects', project);
  await store.put('items', { ...item, visibility: 'private' });
  assert.equal((await read('?view=all')).data.length, 0);
});

test('transaction rollback is atomic and retention favors changes over diagnostics', async (t) => {
  const { call, auth, db, read, waitFor } = await setup(t);
  await db.query('ALTER TABLE mcp_activity ADD CONSTRAINT reject_change CHECK (NOT changed)');
  assert.ok((await call(auth.writer, 'create_work_item', create)).error);
  assert.equal((await db.query("SELECT id FROM entities WHERE collection='items'")).rows.length, 0);
  await db.query('ALTER TABLE mcp_activity DROP CONSTRAINT reject_change');
  assert.equal((await call(auth.writer, 'create_work_item', create)).error, undefined);
  await call(auth.reader, 'list_projects');
  await waitFor('read');
  const failed = (await waitFor('failed'))[0];
  assert.equal(failed.item, undefined);
  assert.equal(failed.changes, undefined);
  await pruneActivity(db, 1);
  const all = await read('?view=all');
  assert.equal(all.data.length, 1);
  assert.equal(all.data[0].outcome, 'changed');
  await db.query("UPDATE mcp_activity SET occurred_at=now()-interval '31 days'");
  assert.equal((await read()).data.length, 0);
  await pruneActivity(db, 10);
  assert.equal((await db.query('SELECT * FROM mcp_activity')).rows.length, 0);
});

test('OAuth scope denial is captured without the rejected input and reads can be disabled', async (t) => {
  const previous = {
    APP_ORIGIN: process.env.APP_ORIGIN,
    MCP_ACTIVITY_READS: process.env.MCP_ACTIVITY_READS,
  };
  t.after(() => {
    for (const [key, value] of Object.entries(previous))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  });
  process.env.APP_ORIGIN = 'https://trestl.example.test';
  process.env.MCP_ACTIVITY_READS = 'false';
  const { app, cookie, post, read, waitFor, auth, call } = await setup(t);
  await call(auth.reader, 'list_projects');
  const authorization = await oauthToken(app, cookie, 'read');
  const result = await post(
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'create_work_item', arguments: create },
    },
    { authorization, 'mcp-protocol-version': '2025-11-25' },
  );
  assert.equal(result.statusCode, 403);
  const denied = await waitFor('denied');
  assert.equal(denied[0].connection.kind, 'registered');
  assert.equal(denied[0].item, undefined);
  const page = await read('?view=all');
  assert.equal(page.readsEnabled, false);
  assert.equal(page.data.length, 1);
});

test(
  'SSE only invalidates the owner after commit and releases the connection on shutdown',
  { timeout: 12000 },
  async (t) => {
    const { app, cookie, auth, call } = await setup(t);
    const origin = await app.listen({ port: 0, host: '127.0.0.1' });
    const res = await fetch(origin + path + '/stream', {
      headers: { cookie, accept: 'text/event-stream' },
      signal: AbortSignal.timeout(8000),
    });
    assert.equal(res.status, 200);
    const stream = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    assert.match((await stream.read()).value!, /data: ready/);
    await call(auth.member, 'create_work_item', create);
    await call(auth.reader, 'list_projects');
    assert.equal((await stream.read()).value, 'data: activity\n\n');
    await call(auth.writer, 'create_work_item', create);
    assert.equal((await stream.read()).value, 'data: changed\n\n');
    await app.close();
    assert.ok((await stream.read()).done);
  },
);

test('600 reads share the MCP connection budget, leave the browser quota intact and coalesce', async (t) => {
  // Keep the burst inside one rate window and flush interval even on a busy
  // test host. The limiter's window rollover has its own test.
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
  const { auth, db, read, call, post } = await setup(t);
  const rev = async () => (await db.query('SELECT revision FROM bootstrap_revision')).rows;
  const before = await rev();
  for (let n = 0; n < 600; n++) {
    const response = await call(auth.reader, 'list_projects');
    assert.equal(response.error, undefined, response.error);
  }
  const limited = await post(
    {
      jsonrpc: '2.0',
      id: 601,
      method: 'tools/call',
      params: { name: 'list_projects', arguments: {} },
    },
    { authorization: auth.reader },
  );
  assert.equal(limited.statusCode, 429);
  t.mock.timers.tick(500);
  for (let n = 0; n < 50; n++) {
    const page = await read('?view=all&limit=100');
    if (page.data.reduce((total, event) => total + event.count, 0) === 600) {
      assert.ok(page.data.length < 600);
      assert.deepEqual(await rev(), before);
      return;
    }
    await delay(40);
  }
  assert.fail('All successful reads must be accounted for after the batch flush');
});

test('moves and completions include side effects and follow current project permissions', async (t) => {
  const { auth, app, store, projectId, call, read } = await setup(t);
  const project = (await store.get<Project>('projects', projectId))!;
  const createProject = await app.inject({
    method: 'POST',
    url: '/api/v1/projects',
    headers: { authorization: auth.writer },
    payload: { key: 'OPS', name: 'Operations' },
  });
  assert.equal(createProject.statusCode, 201, createProject.body);
  const item = (await call(auth.writer, 'create_work_item', create)).data.item as WorkItem;
  await store.put('canvasLinks', { id: 'canvas-link', kind: 'item', targetId: item.id });
  const initial = await store.put('items', {
    ...item,
    milestoneId: '12345678-1234-4234-8234-123456789abc',
    recurrence: 'weekly' as const,
  });
  const moved = await call(auth.writer, 'update_work_item', {
    item: item.id,
    project: 'OPS',
    expectedRevision: initial.revision,
  });
  assert.equal(moved.error, undefined, moved.error);
  const completed = await call(auth.writer, 'update_work_item', {
    item: item.id,
    status: 'done',
    expectedRevision: moved.data.item.revision,
  });
  assert.equal(completed.error, undefined, completed.error);
  const events = (await read()).data;
  assert.equal(events.length, 3);
  assert.deepEqual(
    events[1].changes?.map((c) => c.field),
    ['projectId', 'milestoneId', 'identifier', 'canvasLinks'],
  );
  assert.deepEqual(
    events[0].changes?.map((c) => c.field),
    ['status', 'recurring'],
  );
  assert.equal(events[2].item?.identifier, moved.data.item.identifier);
  assert.ok(events.every((e) => e.project?.id === createProject.json().id));
  assert.equal((await read('?project=' + projectId)).data.length, 0);
  assert.equal((await read('?project=' + createProject.json().id)).data.length, 3);
  await store.put('projects', {
    ...project,
    visibility: 'private',
    ownerId: 'a different user',
    memberIds: [],
  });
  assert.deepEqual(
    (await read()).data.map((e) => e.id),
    events.map((e) => e.id),
  );
});
