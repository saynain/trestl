import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppContext } from '../server/context.ts';
import type { Bootstrap, Project, WorkItem } from '../shared/types.ts';
import { createApp } from '../server/app.ts';
import { makeStore, openDatabase } from '../server/db.ts';
import { matchedFormerIdentifier } from '../shared/identifiers.ts';
import { applyBootstrapItems } from '../src/lib/bootstrap.ts';
import { filterWorkItems } from '../src/lib/model.ts';
import { workItemOptions } from '../src/lib/work-item-options.ts';
import { cookieOf, memberSession } from './installation-fixture.ts';

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
async function installation(t: import('node:test').TestContext) {
  const app = await createApp({ dataDir: ':memory:', integrations: false });
  t.after(() => app.close());
  const client = (cookie: string) => async (method: Method, path: string, payload?: object) => {
    const response = await app.inject({
      method,
      url: `/api/v1${path}`,
      headers: { cookie },
      ...(payload ? { payload } : {}),
    });
    return { status: response.statusCode, body: response.body ? response.json() : null };
  };
  const setup = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    payload: { name: 'Admin', email: 'admin@keys.test', password: 'correct-horse-battery' },
  });
  const other = await memberSession(app, cookieOf(setup), {
    name: 'Other',
    email: 'other@keys.test',
    password: 'correct-horse-battery',
  });
  const admin = client(cookieOf(setup));
  const project = async (key: string, extra: object = {}): Promise<Project> =>
    (await admin('POST', '/projects', { key, name: key, ...extra })).body;
  const item = async (projectId: string | null, extra: object = {}): Promise<WorkItem> =>
    (await admin('POST', '/items', { title: 'Task', projectId, ...extra })).body;
  const found = async (reference: string, api = admin) => {
    const response = await api('GET', `/items/${reference}`);
    return response.status === 200 ? (response.body.item.id as string) : response.status;
  };
  return { app, admin, other: client(cookieOf(other)), project, item, found };
}

test('a renamed project answers to its former keys, and its items only to identifiers they had', async (t) => {
  const { admin, project, item, found } = await installation(t);
  const { id } = await project('OLD');
  const first = await item(id);
  await admin('PATCH', `/projects/${id}`, { key: 'MID' });
  await admin('PATCH', `/projects/${id}`, { key: 'NEW' });
  const second = await item(id);
  assert.equal(second.identifier, 'NEW-02');
  for (const reference of ['OLD-01', 'old-1', 'OLD-001'])
    assert.equal(await found(reference), first.id);
  assert.equal(await found('new-02'), second.id);
  for (const reference of ['OLD-02', 'MID-02', 'NEVER-01'])
    assert.equal(await found(reference), 404);
  assert.deepEqual((await admin('GET', `/projects/${id}`)).body.formerKeys, ['OLD', 'MID']);
  assert.equal((await admin('GET', '/projects/old')).body.id, id);
  assert.equal((await admin('GET', '/items?projectId=MID')).body.data.length, 2);
  assert.equal((await admin('PATCH', `/projects/${id}`, { formerKeys: [] })).status, 400);
  // Taking a former key back keeps the others.
  await admin('PATCH', `/projects/${id}`, { key: 'OLD' });
  assert.deepEqual((await admin('GET', `/projects/${id}`)).body.formerKeys, ['MID', 'NEW']);
  assert.equal(await found('NEW-02'), second.id);
});

test('moved items answer to the identifiers they had, which no project can take over', async (t) => {
  const { admin, project, item, found } = await installation(t);
  const from = await project('FROM');
  const to = await project('TO');
  const inbox = await item(null);
  const moved = await item(from.id, { recurrence: 'daily', dueDate: '2027-01-01' });
  for (const entry of [inbox, moved])
    await admin('PATCH', `/items/${entry.id}`, { projectId: to.id });
  assert.equal(await found('INBOX-01'), inbox.id);
  for (const reference of ['FROM-01', 'from-1', 'TO-02'])
    assert.equal(await found(reference), moved.id);
  await admin('PATCH', `/projects/${from.id}`, { key: 'LAST' });
  assert.equal(await found('FROM-01'), moved.id);
  assert.deepEqual((await admin('GET', `/items/${moved.id}`)).body.item.formerIdentifiers, [
    'FROM-01',
  ]);
  for (const q of ['from-01', 'from-1'])
    assert.deepEqual(
      (await admin('GET', `/items?q=${q}`)).body.data.map((row: WorkItem) => row.id),
      [moved.id],
    );

  // The next occurrence is a different item and must not share its references.
  await admin('PATCH', `/items/${moved.id}`, { status: 'done' });
  const next = (await admin('GET', '/bootstrap')).body.items.find(
    (row: WorkItem) => row.status === 'todo' && row.identifier === 'TO-03',
  );
  assert.ok(next);
  assert.equal(next.formerIdentifiers, undefined);

  // Deleting the project frees its keys, except those a moved item still answers to.
  assert.equal((await admin('DELETE', `/projects/${from.id}`)).status, 204);
  assert.equal((await admin('POST', '/projects', { key: 'FROM', name: 'Again' })).status, 409);
  // That includes the project the item is in now: new items would get the item's old identifiers.
  assert.equal((await admin('PATCH', `/projects/${to.id}`, { key: 'FROM' })).status, 409);
  assert.equal(await found('FROM-01'), moved.id);
});

test('a reused key continues its numbers, so deleted items are never replaced', async (t) => {
  const { admin, project, item, found } = await installation(t);
  const first = await project('KEY');
  const items = [await item(first.id), await item(first.id), await item(first.id)];
  for (const entry of items) await admin('DELETE', `/items/${entry.id}`);
  assert.equal(await found('KEY-02'), 404);
  await admin('DELETE', `/projects/${first.id}`);
  const second = await project('KEY');
  assert.equal(await found('KEY-02'), 404);
  const next = [await item(second.id), await item(second.id)];
  assert.deepEqual(
    next.map((entry) => entry.identifier),
    ['KEY-04', 'KEY-05'],
  );
  assert.equal(await found('KEY-01'), 404);
});

test('an item that moves back keeps every identifier it had', async (t) => {
  const { admin, project, item, found } = await installation(t);
  const a = await project('AA');
  const b = await project('BB');
  const { id } = await item(a.id);
  for (const projectId of [b.id, a.id, null, a.id])
    await admin('PATCH', `/items/${id}`, { projectId });
  const { item: saved } = (await admin('GET', `/items/${id}`)).body;
  assert.equal(saved.identifier, 'AA-03');
  assert.deepEqual(saved.formerIdentifiers, ['AA-01', 'AA-02', 'BB-01', 'INBOX-01']);
  for (const reference of saved.formerIdentifiers) assert.equal(await found(reference), id);
});

test('an old identifier never reveals an item the person cannot open', async (t) => {
  const { admin, other, project, item, found } = await installation(t);
  const secret = await project('SECRET', { visibility: 'private' });
  await item(secret.id);
  await admin('PATCH', `/projects/${secret.id}`, { key: 'HIDDEN' });
  for (const reference of ['SECRET-01', 'HIDDEN-01', 'ABSENT-01']) {
    const response = await other('GET', `/items/${reference}`);
    assert.equal(response.status, 404);
    assert.equal(response.body.message, 'Work item not found');
  }
  assert.equal((await other('GET', '/projects/SECRET')).status, 404);
  assert.deepEqual((await other('GET', '/items?q=SECRET-01')).body.data, []);
  assert.equal(typeof (await found('SECRET-01')), 'string');
});

test('an item that leaves a private project does not reveal where it came from', async (t) => {
  const { admin, other, project, item, found } = await installation(t);
  const secret = await project('SECRET', { visibility: 'private' });
  const open = await project('OPEN');
  const { id } = await item(secret.id);
  await admin('PATCH', `/items/${id}`, { projectId: open.id });
  const listed = async (api = admin) => [
    (await api('GET', `/items/${id}`)).body.item.formerIdentifiers,
    (await api('GET', '/bootstrap')).body.items.find((row: WorkItem) => row.id === id)
      .formerIdentifiers,
    (await api('GET', '/items?q=SECRET-01')).body.data[0]?.formerIdentifiers,
  ];
  assert.deepEqual(await listed(), [['SECRET-01'], ['SECRET-01'], ['SECRET-01']]);
  assert.deepEqual(await listed(other), [undefined, undefined, undefined]);
  // Someone who already has the reference can still follow it.
  assert.equal(await found('SECRET-01', other), id);
});

test('search matches former identifiers, but not every item for a former key', () => {
  const project = { id: 'p', name: 'Project', key: 'NEW', formerKeys: ['OLD'] } as Project;
  const entry = (identifier: string, formerIdentifiers?: string[]) =>
    ({
      id: identifier,
      identifier,
      title: 'Task',
      description: '',
      labels: [],
      status: 'todo',
      projectId: 'p',
      parentId: null,
      formerIdentifiers,
    }) as unknown as WorkItem;
  const items = [
    entry('NEW-12', ['OLD-12']),
    entry('NEW-13', ['OLD-13']),
    entry('NEW-14', ['OLD-14', 'X-3']),
    entry('NEW-15'),
  ];
  const search = (text: string) =>
    filterWorkItems(items, 'me', { search: text }).map((row) => row.id);
  assert.deepEqual(search('old-12'), ['NEW-12']);
  assert.deepEqual(search('OLD-1'), ['NEW-12', 'NEW-13', 'NEW-14']);
  for (const text of ['x-3', 'X-03']) assert.deepEqual(search(text), ['NEW-14']);
  assert.deepEqual(search('OLD-012'), ['NEW-12']);
  assert.deepEqual(search('old'), []);
  assert.equal(matchedFormerIdentifier('task', items[0]), undefined);
  const padded = workItemOptions(items, [project], { query: 'OLD-013' });
  assert.deepEqual(
    padded.map((entry) => entry.label),
    ['NEW-13'],
  );
  const [option] = workItemOptions(items, [project], { query: 'OLD-13' });
  assert.equal(option.label, 'NEW-13');
  assert.equal(option.detail, 'Formerly OLD-13 · Task · Project (NEW)');

  // Update responses leave former identifiers out, which must not drop them from the page.
  const data = { user: { id: 'me' }, items, milestones: [] } as unknown as Bootstrap;
  const updated = applyBootstrapItems(data, [
    { ...entry('NEW-12'), title: 'Changed', revision: 2 },
  ]);
  assert.equal(updated.items[0].title, 'Changed');
  assert.deepEqual(updated.items[0].formerIdentifiers, ['OLD-12']);
  // A moved item is found by the identifier it just had, before the page reloads.
  const moved = { ...updated.items[0], identifier: 'TO-01', formerIdentifiers: undefined };
  const { items: after } = applyBootstrapItems(updated, [{ ...moved, revision: 3 }]);
  assert.deepEqual(after[0].formerIdentifiers, ['OLD-12', 'NEW-12']);
});

test('earlier renames are recovered once, and contested keys are reported instead', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'trestl-keys-'));
  let db = await openDatabase({ dataDir: directory });
  const warnings: string[] = [];
  const warn = console.warn;
  try {
    const store = makeStore(db);
    await store.put('projects', { id: 'renamed', key: 'NEW' });
    await store.put('projects', { id: 'contested', key: 'MOVED' });
    await store.put('projects', { id: 'owner', key: 'TAKEN' });
    await store.put('projects', { id: 'elsewhere', key: 'ELSE', workspaceId: 'other' });
    const items = [
      ['a', 'OLD-01', 'renamed'],
      ['b', 'NEW-02', 'renamed'],
      ['c', 'TAKEN-01', 'contested'],
      ['d', 'TAKEN-01', 'owner'],
      ['e', 'OLD-01', 'elsewhere', 'other'],
    ];
    for (const [id, identifier, projectId, workspaceId] of items)
      await store.put('items', { id, identifier, projectId, workspaceId });
    await store.remove('system', 'project-former-keys-v1');
    await db.close();
    console.warn = (message: string) => warnings.push(message);
    db = await openDatabase({ dataDir: directory });
    const keys = async () =>
      Object.fromEntries(
        (await makeStore(db).list<Project>('projects')).map((p) => [p.id, p.formerKeys]),
      );
    const expected = {
      renamed: ['OLD'],
      contested: undefined,
      owner: undefined,
      elsewhere: ['OLD'],
    };
    assert.deepEqual(await keys(), expected);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /^Project MOVED: 1 work item\(s\) still use the earlier key TAKEN/);
    await db.close();
    db = await openDatabase({ dataDir: directory });
    assert.deepEqual(await keys(), expected);
    assert.equal(warnings.length, 1);
  } finally {
    console.warn = warn;
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('a duplicate identifier from before keys were reserved leads to the project that has the key', async (t) => {
  const { app, project, item, found } = await installation(t);
  const { store } = app.getDecorator<AppContext>('context');
  const holder = await project('KEY');
  const earlier = await project('OTHER');
  const mine = await item(holder.id);
  const duplicate = await item(earlier.id);
  await store.put<WorkItem>('items', { ...duplicate, identifier: mine.identifier });
  assert.equal(await found('KEY-01'), mine.id);
});

test('a project that got the INBOX key before it was reserved cannot record or reclaim it', async (t) => {
  const { app, admin, project, item, found } = await installation(t);
  const { store } = app.getDecorator<AppContext>('context');
  const legacy = await project('LEGACY');
  await item(legacy.id);
  await store.put('projects', { ...legacy, key: 'INBOX' });
  await admin('PATCH', `/projects/${legacy.id}`, { key: 'FIXED' });
  assert.deepEqual((await admin('GET', `/projects/${legacy.id}`)).body.formerKeys, []);
  assert.equal((await admin('PATCH', `/projects/${legacy.id}`, { key: 'INBOX' })).status, 409);
  const inbox = await item(null);
  assert.equal(await found(inbox.identifier), inbox.id);
});
