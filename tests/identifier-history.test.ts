import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppContext } from '../server/context.ts';
import type { Project, WorkItem } from '../shared/types.ts';
import { createApp } from '../server/app.ts';
import { makeStore, openDatabase } from '../server/db.ts';
import { applyProjectKey, findItemByIdentifier } from '../server/item-identifiers.ts';
import { formerIdentifiers, matchedFormerIdentifier } from '../shared/identifiers.ts';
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

test('items answer to every key their project had', async (t) => {
  const { admin, project, item, found } = await installation(t);
  const { id } = await project('OLD');
  const first = await item(id);
  await admin('PATCH', `/projects/${id}`, { key: 'MID' });
  await admin('PATCH', `/projects/${id}`, { key: 'NEW' });
  const second = await item(id);
  assert.equal(second.identifier, 'NEW-02');
  for (const reference of ['OLD-01', 'mid-01', 'NEW-01'])
    assert.equal(await found(reference), first.id);
  for (const reference of ['OLD-02', 'mid-02', 'new-02'])
    assert.equal(await found(reference), second.id);
  assert.equal(await found('OLD-03'), 404);
  assert.equal(await found('NEVER-01'), 404);
  assert.deepEqual((await admin('GET', `/projects/${id}`)).body.formerKeys, ['OLD', 'MID']);
  assert.equal((await admin('GET', '/projects/old')).body.id, id);
  assert.equal((await admin('GET', '/items?projectId=MID')).body.data.length, 2);
  assert.deepEqual(
    (await admin('GET', '/items?q=old-02')).body.data.map((row: WorkItem) => row.id),
    [second.id],
  );
  assert.equal((await admin('PATCH', `/projects/${id}`, { formerKeys: [] })).status, 400);
  // Taking a former key back keeps the others.
  await admin('PATCH', `/projects/${id}`, { key: 'OLD' });
  assert.deepEqual((await admin('GET', `/projects/${id}`)).body.formerKeys, ['MID', 'NEW']);
  assert.equal(await found('NEW-02'), second.id);
});

test('changing a key changes every item, and nothing else about them', async (t) => {
  const { admin, other, project, item, found } = await installation(t);
  const { id } = await project('OLD');
  const sub = await project('SUB', { parentId: id });
  const first = await item(id, { visibility: 'private' });
  const second = await item(id, { parentId: first.id });
  const third = (await other('POST', '/items', { title: 'Theirs', projectId: id })).body;
  await other('PATCH', `/items/${third.id}`, { visibility: 'private' });
  const below = await item(sub.id);
  const loose = await item(null);
  const revision = (await admin('GET', `/items/${second.id}`)).body.item.revision;
  assert.equal((await admin('PATCH', `/projects/${id}`, { key: 'NEW' })).status, 200);

  const read = async (entry: WorkItem, api = admin) =>
    (await api('GET', `/items/${entry.id}`)).body.item as WorkItem;
  const { identifier, ...before } = second;
  const { identifier: renamed, ...after } = await read(second);
  assert.deepEqual([identifier, renamed], ['OLD-02', 'NEW-02']);
  assert.deepEqual(after, before);
  assert.equal((await read(first)).identifier, 'NEW-01');
  // Also items the person changing the key cannot see.
  assert.equal((await read(third, other)).identifier, 'NEW-03');
  assert.equal((await read(below)).identifier, 'SUB-01');
  assert.equal((await read(loose)).identifier, 'INBOX-01');
  assert.equal(await found('OLD-03'), 404);
  // Someone who was editing during the change can still save.
  const edit = { title: 'Edited', expectedRevision: revision };
  assert.equal((await admin('PATCH', `/items/${second.id}`, edit)).status, 200);
  // Changing it back restores the original identifiers.
  await admin('PATCH', `/projects/${id}`, { key: 'OLD' });
  assert.equal((await read(second)).identifier, 'OLD-02');
  assert.equal(await found('NEW-02'), second.id);
  // Edits that leave the key alone do not touch items.
  await admin('PATCH', `/projects/${id}`, { name: 'Renamed' });
  assert.equal((await read(second)).identifier, 'OLD-02');
});

test('moved items answer to the identifiers they had, which no project can take over', async (t) => {
  const { admin, project, item, found } = await installation(t);
  const from = await project('FROM');
  const to = await project('TO');
  const inbox = await item(null);
  const moved = await item(from.id, { recurrence: 'daily', dueDate: '2027-01-01' });
  await admin('PATCH', `/projects/${from.id}`, { key: 'LATER' });
  await admin('PATCH', `/projects/${from.id}`, { key: 'THEN' });
  for (const entry of [inbox, moved])
    await admin('PATCH', `/items/${entry.id}`, { projectId: to.id });
  assert.equal(await found('INBOX-01'), inbox.id);
  for (const reference of ['FROM-01', 'LATER-01', 'THEN-01', 'TO-02'])
    assert.equal(await found(reference), moved.id);
  // A later rename of the project it left does not lose the item.
  await admin('PATCH', `/projects/${from.id}`, { key: 'LAST' });
  assert.equal(await found('FROM-01'), moved.id);

  // The next occurrence is a different item and must not share its references.
  await admin('PATCH', `/items/${moved.id}`, { status: 'done' });
  const next = (await admin('GET', '/items')).body.data.find(
    (row: WorkItem) => row.status === 'todo' && row.identifier === 'TO-03',
  );
  assert.ok(next);
  assert.equal(next.formerIdentifiers, undefined);
  assert.equal(await found('FROM-01'), moved.id);

  assert.equal((await admin('DELETE', `/projects/${from.id}`)).status, 204);
  assert.equal((await admin('POST', '/projects', { key: 'FROM', name: 'Again' })).status, 409);
  assert.equal(await found('FROM-01'), moved.id);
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

test('search matches former identifiers, but not every item for a former key', () => {
  const project = { id: 'p', name: 'Project', key: 'NEW', formerKeys: ['OLD'] } as Project;
  const entry = (identifier: string, extra: Partial<WorkItem> = {}) =>
    ({
      id: identifier,
      identifier,
      title: 'Task',
      description: '',
      labels: [],
      status: 'todo',
      projectId: 'p',
      parentId: null,
      ...extra,
    }) as unknown as WorkItem;
  const items = [entry('NEW-12'), entry('NEW-13'), entry('NEW-14', { formerIdentifiers: ['X-3'] })];
  assert.deepEqual(formerIdentifiers(items[2], project), ['X-3', 'OLD-14']);
  const search = (text: string) =>
    filterWorkItems(items, 'me', { search: text }, false, items, [project]).map((row) => row.id);
  assert.deepEqual(search('old-12'), ['NEW-12']);
  assert.deepEqual(search('OLD-1'), ['NEW-12', 'NEW-13', 'NEW-14']);
  assert.deepEqual(search('x-3'), ['NEW-14']);
  assert.deepEqual(search('old'), []);
  assert.equal(matchedFormerIdentifier('task', items[0], project), undefined);
  const [option] = workItemOptions(items, [project], { query: 'OLD-13' });
  assert.equal(option.label, 'NEW-13');
  assert.equal(option.detail, 'Formerly OLD-13 · Task · Project (NEW)');
});

test('earlier renames are recovered once, and contested keys are reported instead', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'trestl-keys-'));
  let db = await openDatabase({ dataDir: directory });
  const warnings: string[] = [];
  const logged: string[] = [];
  const { warn, log } = console;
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
    await store.remove('system', 'project-item-keys-v1');
    await db.close();
    console.warn = (message: string) => warnings.push(message);
    console.log = (message: string) => logged.push(message);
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
    const identifiers = async () =>
      Object.fromEntries(
        (await makeStore(db).list<WorkItem>('items')).map((i) => [
          i.id,
          [i.identifier, ...(i.formerIdentifiers ?? [])].join(' '),
        ]),
      );
    const current = {
      a: 'NEW-01',
      b: 'NEW-02',
      c: 'MOVED-01 TAKEN-01',
      d: 'TAKEN-01',
      e: 'ELSE-01',
    };
    assert.deepEqual(await identifiers(), current);
    assert.equal(logged.length, 3);
    const lookup = async (reference: string, workspace = 'default') =>
      (await findItemByIdentifier(db, workspace, reference))?.id;
    assert.equal(await lookup('OLD-01'), 'a');
    assert.equal(await lookup('OLD-01', 'other'), 'e');
    assert.equal(await lookup('TAKEN-01'), 'd');
    await db.close();
    db = await openDatabase({ dataDir: directory });
    assert.deepEqual(await keys(), expected);
    assert.deepEqual(await identifiers(), current);
    assert.equal(warnings.length, 1);
    assert.equal(logged.length, 3);
  } finally {
    Object.assign(console, { warn, log });
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('an identifier that belongs to another item is never taken over', async (t) => {
  const { app, project, item, found } = await installation(t);
  const { store, db } = app.getDecorator<AppContext>('context');
  const holder = await project('KEY');
  const other = await project('OTHER');
  const [mixed, clean] = [await item(holder.id), await item(holder.id)];
  const [kept, moved] = [await item(other.id), await item(other.id)];
  // What an installation could hold after two projects had used the same key.
  await store.put<WorkItem>('items', { ...mixed, identifier: 'OLD-01' });
  await store.put<WorkItem>('items', { ...clean, identifier: 'OLD-02' });
  await store.put<WorkItem>('items', { ...kept, identifier: 'KEY-01' });
  await store.put<WorkItem>('items', { ...moved, identifier: 'KEY-03' });
  assert.deepEqual(await applyProjectKey(db, holder.id), { changed: 1, skipped: 1 });
  assert.deepEqual(await applyProjectKey(db, other.id), { changed: 2, skipped: 0 });
  assert.deepEqual(await applyProjectKey(db, holder.id), { changed: 0, skipped: 1 });
  assert.equal(await found('KEY-01'), kept.id);
  assert.equal(await found('OLD-01'), mixed.id);
  assert.equal(await found('KEY-02'), clean.id);
  assert.equal(await found('OLD-02'), clean.id);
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
