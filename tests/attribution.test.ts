/**
 * Changes say which app or personal API token made them ("Ada via Claude Code"), copied when
 * the change is made; changes made in the web app say nothing.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { openDatabase } from '../server/db.ts';
import { cookieOf } from './installation-fixture.ts';
import { mcpApp, oauthToken } from './mcp-fixture.ts';
import { authorVia, viaText, viaTitle } from '../shared/via.ts';
import { openapi } from '../server/openapi.ts';

const origin = 'https://trestl.example.test';

async function attributionApp() {
  const fixture = await mcpApp();
  const previous = process.env.APP_ORIGIN;
  process.env.APP_ORIGIN = origin;
  const restore = async () => {
    if (previous === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = previous;
    await fixture.app.close();
  };
  const detail = async (item: string) =>
    (
      await fixture.app.inject({
        url: `/api/v1/items/${item}`,
        headers: { cookie: fixture.cookie },
      })
    ).json();
  return { ...fixture, restore, detail };
}

test('a change through an app connection records the app and the short connection ID', async () => {
  const { app, cookie, call, restore, detail } = await attributionApp();
  try {
    const oauth = await oauthToken(app, cookie, 'write', origin);
    const me = (await call(oauth, 'get_current_user')).data.connection;
    const via = { kind: 'app', name: 'Scope test', connectionId: me.id };

    const created = await call(oauth, 'create_work_item', {
      title: 'Rotate certificates',
      project: 'K8S',
      idempotencyKey: 'create-1',
    });
    assert.equal(created.error, undefined, created.error);
    assert.deepEqual(created.data.item.createdVia, via);
    const claimed = await call(oauth, 'claim_work_item', {
      item: 'K8S-01',
      idempotencyKey: 'claim-1',
    });
    assert.equal(claimed.error, undefined, claimed.error);
    await call(oauth, 'add_comment', {
      item: 'K8S-01',
      body: 'Started on the staging cluster.',
      idempotencyKey: 'comment-1',
    });
    const handedOff = await call(oauth, 'hand_off_work_item', {
      item: 'K8S-01',
      comment: 'Validated with kubectl.',
      idempotencyKey: 'handoff-1',
    });
    assert.equal(handedOff.error, undefined, handedOff.error);
    assert.deepEqual(handedOff.data.comment.via, via);

    const read = await detail('K8S-01');
    assert.equal(read.activity.length, 4);
    for (const entry of read.activity) assert.deepEqual(entry.via, via, entry.body);
    assert.deepEqual(read.item.createdVia, via);

    // An agent reading the item sees which entries another agent wrote, and how.
    const item = await call(oauth, 'get_work_item', { item: 'K8S-01' });
    assert.equal(item.error, undefined, item.error);
    for (const entry of item.data.activity) assert.deepEqual(entry.via, via);
    assert.ok(item.text.includes(`Agent owner via Scope test (${me.id}) commented:`));
    assert.doesNotMatch(JSON.stringify(read), /oat_|ort_/, 'no token material is stored');

    // The value is a copy: it stays after the connection is ended.
    const connections = await app.inject({ url: '/api/v1/oauth/connections', headers: { cookie } });
    const rows = (connections.json().data ?? connections.json()) as { id: string }[];
    const row = rows.find((c) => c.id.startsWith(me.id))!;
    const ended = await app.inject({
      method: 'DELETE',
      url: `/api/v1/oauth/connections/${row.id}`,
      headers: { cookie, origin },
    });
    assert.equal(ended.statusCode, 204, ended.body);
    const after = await detail('K8S-01');
    for (const entry of after.activity) assert.deepEqual(entry.via, via);
    assert.deepEqual(after.item.createdVia, via);
  } finally {
    await restore();
  }
});

test('a personal API token records its name; the web app records nothing', async () => {
  const { app, auth, cookie, call, restore, detail } = await attributionApp();
  try {
    await call(auth.writer, 'create_work_item', {
      title: 'Tidy alerts',
      project: 'K8S',
      idempotencyKey: 'create-1',
    });
    await call(auth.writer, 'add_comment', {
      item: 'K8S-01',
      body: 'From the token.',
      idempotencyKey: 'comment-1',
    });
    const web = await app.inject({
      method: 'POST',
      url: '/api/v1/items/K8S-01/comments',
      headers: { cookie, origin },
      payload: { body: 'From the browser.' },
    });
    assert.equal(web.statusCode, 201, web.body);
    assert.equal(web.json().via, undefined);
    const read = await detail('K8S-01');
    assert.deepEqual(read.item.createdVia, { kind: 'token', name: 'MCP write' });
    const [token, browser] = read.activity;
    assert.deepEqual(token.via, { kind: 'token', name: 'MCP write' });
    assert.equal(browser.via, undefined);
    assert.ok(!('via' in browser), 'nothing is stored for the web app');

    const item = await call(auth.reader, 'get_work_item', { item: 'K8S-01' });
    assert.deepEqual(item.data.activity[0].via, { kind: 'token', name: 'MCP write' });
    assert.equal(item.data.activity[1].via, undefined);
    assert.match(item.text, /Agent owner via MCP write \(personal API token\) commented:/);
    assert.match(item.text, /· Agent owner commented:/);
  } finally {
    await restore();
  }
});

test('a mention made through an app says so in the notification', async () => {
  const { app, cookie, auth, call, restore } = await attributionApp();
  try {
    const member = (
      await app.inject({ url: '/api/v1/users', headers: { authorization: auth.member } })
    )
      .json()
      .data.find((user: { name: string }) => user.name === 'Second agent');
    const oauth = await oauthToken(app, cookie, 'write', origin);
    await call(oauth, 'create_work_item', {
      title: 'Ask for a review',
      project: 'K8S',
      idempotencyKey: 'create-1',
    });
    const comment = await call(oauth, 'add_comment', {
      item: 'K8S-01',
      body: `Please look, [@Second agent](#/mention/user/${member.id}).`,
      idempotencyKey: 'comment-1',
    });
    assert.equal(comment.error, undefined, comment.error);
    const notifications = await app.inject({
      url: '/api/v1/notifications',
      headers: { authorization: auth.member },
    });
    const [notification] = notifications.json().data;
    assert.equal(notification.via.kind, 'app');
    assert.equal(notification.via.name, 'Scope test');
  } finally {
    await restore();
  }
});

test('a database written before attribution existed opens and reads as before', async () => {
  // Activity, work items and notifications are JSON documents in the entities table: an
  // older record simply has no via. Make one, reopen the data folder, and read it.
  const dataDir = await mkdtemp(join(tmpdir(), 'trestl-attribution-'));
  try {
    let app = await createApp({ dataDir, integrations: false });
    const setup = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      payload: { name: 'Ada Admin', email: 'ada@example.test', password: 'ada-admin-password' },
    });
    assert.equal(setup.statusCode, 201, setup.body);
    const cookie = cookieOf(setup);
    const item = await app.inject({
      method: 'POST',
      url: '/api/v1/items',
      headers: { cookie, origin: 'http://localhost:80' },
      payload: { title: 'Older work' },
    });
    assert.equal(item.statusCode, 201, item.body);
    await app.close();
    const db = await openDatabase({ dataDir });
    const olderId = randomUUID();
    await db.query(`INSERT INTO entities(collection,id,data) VALUES ('activity',$1,$2::jsonb)`, [
      olderId,
      JSON.stringify({
        id: olderId,
        itemId: item.json().id,
        userId: item.json().creatorId,
        kind: 'comment',
        body: 'Written before this release.',
        createdAt: '2025-01-01T00:00:00.000Z',
      }),
    ]);
    await db.close();
    app = await createApp({ dataDir, integrations: false });
    try {
      const read = await app.inject({
        url: `/api/v1/items/${item.json().id}`,
        headers: { cookie },
      });
      assert.equal(read.statusCode, 200, read.body);
      const [entry] = read.json().activity;
      assert.equal(entry.body, 'Written before this release.');
      assert.equal(entry.via, undefined);
      assert.equal(read.json().item.createdVia, undefined);
    } finally {
      await app.close();
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('the wording names the person first and the app quietly after', () => {
  const app = { kind: 'app' as const, name: 'Claude Code', connectionId: '1a2b3c4d' };
  const token = { kind: 'token' as const, name: 'CI' };
  assert.equal(viaText(app), 'via Claude Code');
  assert.equal(viaText(undefined), '');
  assert.equal(viaTitle(app), 'Claude Code, connection 1a2b3c4d');
  assert.equal(viaTitle(token), 'CI, a personal API token');
  assert.equal(authorVia('Ada Admin', app), 'Ada Admin via Claude Code (1a2b3c4d)');
  assert.equal(authorVia('Ada Admin', token), 'Ada Admin via CI (personal API token)');
  assert.equal(authorVia('Ada Admin', undefined), 'Ada Admin');
});

test('OpenAPI describes via on activity, work items and notifications', () => {
  const schemas = openapi.components.schemas as Record<string, any>;
  for (const [schema, field] of [
    ['Activity', 'via'],
    ['WorkItem', 'createdVia'],
    ['MentionNotification', 'via'],
  ])
    assert.deepEqual(schemas[schema].properties[field].properties.kind.enum, ['app', 'token']);
});
