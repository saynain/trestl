import test, { type TestContext } from 'node:test';
import { repairMissingCanvasTargets } from '../server/canvas-links.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AppContext } from '../server/context.ts';
import { createApp } from '../server/app.ts';
import { cookieOf, memberSession } from './installation-fixture.ts';
import type { Bootstrap } from '../shared/types.ts';

async function planningFixture(t: TestContext) {
  const app = await createApp({ dataDir: ':memory:', integrations: false });
  t.after(() => app.close());
  const owner = cookieOf(
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      payload: {
        name: 'Owner',
        email: 'owner@canvas.test',
        password: 'testing-planning',
        seedDemo: false,
      },
    }),
  );
  const peer = cookieOf(
    await memberSession(app, owner, {
      name: 'Peer',
      email: 'peer@canvas.test',
      password: 'testing-planning',
    }),
  );
  const api = (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    payload?: object,
    cookie = owner,
  ) => app.inject({ method, url: '/api/v1' + path, headers: { cookie }, payload });
  const load = async (cookie = owner) =>
    (await api('GET', '/bootstrap', undefined, cookie)).json<Bootstrap>();
  const projectId = (await api('POST', '/projects', { key: 'MAP', name: 'Plan' })).json().id;
  return { context: app.getDecorator<AppContext>('context'), api, load, projectId, peer };
}

test('canvas planning is atomic, permission filtered and independent from the drawing', async (t) => {
  const { api, load, projectId, peer } = await planningFixture(t);
  const other = (await api('POST', '/projects', { key: 'OUT', name: 'Elsewhere' })).json().id;
  const privateItem = (
    await api('POST', '/items', { title: 'Private', projectId, visibility: 'private' })
  ).json();
  const outside = (await api('POST', '/items', { title: 'Outside', projectId: other })).json();
  const base = '/projects/' + projectId + '/canvases';
  const scene = {
    elements: ['parent', 'child', 'private', 'milestone', 'other'].map((id, i) => ({
      id,
      type: 'rectangle',
      x: 0,
      y: i * 80,
      width: 50,
      height: 40,
      customData: { trestlMap: { parentId: null } },
    })),
    appState: {},
    files: {},
  };
  const canvas = (await api('POST', base, { title: 'Plan', scene, defaultView: 'map' })).json();
  const path = base + '/' + canvas.id;
  const plan = (expectedRevision: number, actions: object[], cookie?: string) =>
    api('POST', path + '/links', { expectedRevision, actions }, cookie);
  const parent = { kind: 'createItem', elementId: 'parent', title: 'Parent' };
  const child = {
    kind: 'createItem',
    elementId: 'child',
    title: 'Child',
    parentElementId: 'parent',
  };
  const secret = { kind: 'item', targetId: privateItem.id, elementId: 'private' };
  const milestone = { kind: 'createMilestone', elementId: 'milestone', title: 'Beta' };
  assert.equal((await plan(1, [parent, { ...child, milestoneId: randomUUID() }])).statusCode, 400);
  assert.equal((await plan(1, [parent, { ...secret, targetId: outside.id }])).statusCode, 404);
  assert.equal((await plan(1, [secret], peer)).statusCode, 404);
  assert.equal((await plan(1, [parent, parent])).statusCode, 400);
  assert.equal((await plan(1, [{ ...parent, elementId: 'missing' }])).statusCode, 400);
  assert.equal((await load()).items.length, 2);
  const created = await plan(1, [parent, child, secret, milestone]);
  assert.equal(created.statusCode, 200, created.body);
  assert.equal((await plan(1, [parent])).statusCode, 409);
  const data = await load();
  assert.equal(data.items.length, 4);
  assert.equal(
    data.items.find((i) => i.title === 'Child')!.parentId,
    data.items.find((i) => i.title === 'Parent')!.id,
  );
  assert.equal(data.canvasLinks?.length, 4);
  const hidden = data.canvasLinks!.find((l) => l.elementId === 'private')!;
  assert.equal((await load(peer)).canvasLinks!.length, 3);
  assert.equal(
    (await plan(2, [{ kind: 'unlink', elementId: 'private', linkId: hidden.id }], peer)).statusCode,
    404,
  );
  const conflict = await plan(
    2,
    [
      { kind: 'createItem', elementId: 'other', title: 'Free' },
      { kind: 'createItem', elementId: 'private', title: 'Hidden link' },
    ],
    peer,
  );
  assert.equal(conflict.statusCode, 409);
  assert.deepEqual(conflict.json().unavailableElementIds, ['private']);
  assert(!conflict.body.includes(privateItem.id));
  assert(!conflict.body.includes(hidden.id));
  assert.equal((await load()).items.length, 4);
  assert.deepEqual((await api('GET', path, undefined, peer)).json().scene, scene);
  const m = data.milestones[0];
  assert.equal(
    (
      await plan(2, [
        { kind: 'createItem', elementId: 'other', title: 'Scoped', milestoneId: m.id },
      ])
    ).statusCode,
    200,
  );
  assert.deepEqual((await load()).milestones[0].progress, { done: 0, total: 1 });
  const pack = (await api('GET', '/projects/' + projectId + '/export', undefined, peer)).json();
  assert.equal(pack.canvasLinks.length, 4);
  assert(!JSON.stringify(pack).includes(privateItem.id));
  const preview = (await api('POST', '/project-import/preview', { package: pack })).json();
  assert.equal(preview.counts.canvasLinks, 4);
  const imported = await api('POST', '/project-import', {
    package: pack,
    options: preview.options,
    requestId: randomUUID(),
  });
  assert.equal(imported.statusCode, 201, imported.body);
  const later = await load();
  const copy = later.canvases!.find((c) => c.projectId === imported.json().projectId)!;
  assert.equal(copy.defaultView, 'map');
  const remapped = later.canvasLinks!.filter((l) => l.canvasId === copy.id);
  assert.equal(remapped.length, 4);
  assert(remapped.every((l) => !data.canvasLinks!.some((a) => a.targetId === l.targetId)));
  const dup = (
    await api('POST', base, { title: 'Copy', scene, copyLinksFrom: canvas.id }, peer)
  ).json();
  assert.equal((await load()).canvasLinks!.filter((l) => l.canvasId === dup.id).length, 4);
  assert.equal((await api('DELETE', base + '/' + dup.id, { expectedRevision: 1 })).statusCode, 204);
  const linked = data.canvasLinks!.find((l) => l.elementId === 'parent')!;
  assert.equal(
    (await plan(3, [{ kind: 'unlink', elementId: 'parent', linkId: linked.id }])).statusCode,
    200,
  );
  assert.equal((await api('GET', '/items/' + linked.targetId)).statusCode, 200);
  scene.elements.splice(1, 1);
  const changed = await api('PATCH', path, { scene, expectedRevision: 4 });
  assert.equal(changed.statusCode, 200);
  assert.equal(changed.json().linksRevision, 5);
  const remaining = async () => (await load()).canvasLinks!.filter((l) => l.canvasId === canvas.id);
  assert.deepEqual((await remaining()).map((l) => l.elementId).sort(), [
    'milestone',
    'other',
    'private',
  ]);
  await api('PATCH', '/items/' + privateItem.id, { projectId: other });
  await api('DELETE', '/milestones/' + m.id);
  assert.deepEqual(
    (await remaining()).map((l) => l.elementId),
    ['other'],
  );
  const latest = (await api('GET', path)).json();
  assert.equal(latest.linksRevision, 7);
  assert.equal(latest.revision, 7);
  assert.equal((await api('DELETE', path, { expectedRevision: 5 })).statusCode, 409);
  assert.equal((await api('DELETE', path, { expectedRevision: 7 })).statusCode, 204);
  assert.equal((await remaining()).length, 0);
});

const label = (id: string, parentId: string | null = null) => ({
  id,
  type: 'text',
  x: 0,
  y: 0,
  width: 120,
  height: 24,
  version: 1,
  versionNonce: 22,
  text: 'Work item',
  customData: { trestlMap: { parentId, idea: true } },
});

test('recurring Undo preserves a linked successor and legacy repair frees only orphaned shapes', async (t) => {
  const { context, api, peer, projectId, load } = await planningFixture(t);
  const original = (
    await api('POST', '/items', {
      title: 'Weekly review',
      projectId,
      recurrence: 'weekly',
      dueDate: '2026-12-18',
    })
  ).json();
  const done = await api('PATCH', '/items/' + original.id, {
    expectedRevision: original.revision,
    status: 'done',
  });
  const next = (await load(peer)).items.find((i) => i.id !== original.id)!;
  assert.equal(next.revision, 1);
  const base = '/projects/' + projectId + '/canvases';
  const canvas = (
    await api('POST', base, {
      title: 'Review',
      scene: { elements: [label('follow'), label('orphan')], appState: {}, files: {} },
    })
  ).json();
  const path = base + '/' + canvas.id;
  const link = await api(
    'POST',
    path + '/links',
    { expectedRevision: 1, actions: [{ kind: 'item', elementId: 'follow', targetId: next.id }] },
    peer,
  );
  assert.equal(link.statusCode, 200, link.body);
  const undo = await api('PATCH', '/items/' + original.id, {
    expectedRevision: done.json().item.revision,
    status: 'todo',
    undoCompletion: true,
  });
  assert.equal(undo.statusCode, 200, undo.body);
  assert.equal((await api('GET', '/items/' + next.id, undefined, peer)).statusCode, 200);
  const current = (await load(peer)).canvasLinks![0];
  assert.equal(current.targetId, next.id);
  await context.store.put('canvasLinks', {
    ...current,
    id: randomUUID(),
    elementId: 'orphan',
    targetId: randomUUID(),
  });
  await repairMissingCanvasTargets(context.db);
  await repairMissingCanvasTargets(context.db);
  const repaired = (await api('GET', path)).json();
  assert.equal(repaired.revision, 3);
  assert.equal(repaired.linksRevision, 3);
  const relink = await api('POST', path + '/links', {
    expectedRevision: 3,
    actions: [{ kind: 'item', elementId: 'orphan', targetId: original.id }],
  });
  assert.equal(relink.statusCode, 200, relink.body);
  assert.equal((await load()).canvasLinks!.length, 2);
});

test('placing existing work commits the drawing and links together and rejects duplicate retries', async (t) => {
  const { api, load, projectId, peer } = await planningFixture(t);
  const item = (await api('POST', '/items', { projectId, title: 'Investigate' })).json();
  const secret = (
    await api('POST', '/items', { projectId, title: 'Private project work', visibility: 'private' })
  ).json();
  const base = '/projects/' + projectId + '/canvases';
  const scene = { elements: [label('root')], appState: {}, files: {} };
  const canvas = (await api('POST', base, { title: 'Map', scene })).json();
  const path = base + '/' + canvas.id;
  const edge = {
    id: 'edge',
    type: 'arrow',
    x: 0,
    y: 0,
    width: 80,
    height: 20,
    startBinding: { elementId: 'root' },
    endBinding: { elementId: 'placed' },
    customData: { trestlBranch: true },
  };
  const placement = [label('placed', 'root'), edge];
  const actions = [{ kind: 'item', elementId: 'placed', targetId: item.id }];
  const request = { expectedRevision: 1, placement, actions };
  const send = (payload: object) => api('POST', path + '/links', payload, peer);
  const denied = await send({
    ...request,
    placement: [...placement, label('denied')],
    actions: [...actions, { kind: 'item', elementId: 'denied', targetId: secret.id }],
  });
  assert.equal(denied.statusCode, 404, denied.body);
  assert.equal(
    (await send({ ...request, placement: [label('placed', 'missing')] })).statusCode,
    400,
  );
  assert.equal(
    (await send({ ...request, placement: [...placement, label('root')] })).statusCode,
    400,
  );
  assert.equal(
    (await send({ ...request, placement: [...placement, { ...edge, id: 'second' }] })).statusCode,
    400,
  );
  assert.equal(
    (await send({ ...request, placement: [{ ...label('placed'), text: 'Private title' }] }))
      .statusCode,
    400,
  );
  assert.deepEqual((await api('GET', path)).json().scene, scene);
  assert.equal((await load()).canvasLinks!.length, 0);
  await api('PATCH', path, { title: 'Peer rename', expectedRevision: 1 });
  const conversion = await send({
    expectedRevision: 1,
    actions: [{ kind: 'createItem', elementId: 'root', title: 'Changed idea' }],
  });
  assert.equal(conversion.statusCode, 409);
  assert.equal((await send({ ...request, expectedRevision: 5 })).statusCode, 409);
  const success = await send(request);
  assert.equal(success.statusCode, 200, success.body);
  const saved = success.json().canvas;
  assert.equal(saved.title, 'Peer rename');
  assert.equal(saved.revision, 3);
  assert.equal(saved.linksRevision, 3);
  assert.equal(saved.scene.elements.length, 3);
  assert.deepEqual(saved.scene.elements[0].boundElements, [{ id: 'edge', type: 'arrow' }]);
  assert.equal(saved.scene.elements[0].version, 2);
  assert(!JSON.stringify(saved.scene).includes(item.id));
  assert.equal((await send(request)).statusCode, 409);
  const other = (await api('POST', '/items', { projectId, title: 'Other' })).json();
  const staleLinks = await send({
    expectedRevision: 2,
    placement: [label('other')],
    actions: [{ kind: 'item', elementId: 'other', targetId: other.id }],
  });
  assert.equal(staleLinks.statusCode, 409);
  const retry = await send({
    expectedRevision: 3,
    placement: [label('retry')],
    actions: [{ ...actions[0], elementId: 'retry' }],
  });
  assert.equal(retry.statusCode, 409);
  assert.equal((await load()).canvasLinks!.length, 1);
  assert.deepEqual((await api('GET', path)).json().scene, saved.scene);
  assert.equal((await api('DELETE', path, { expectedRevision: 3 })).statusCode, 204);
  assert.equal(
    (await api('POST', base, { title: 'Rescue', scene: saved.scene, copyLinksFrom: canvas.id }))
      .statusCode,
    404,
  );
  assert.equal((await api('POST', base, { title: 'Rescue', scene: saved.scene })).statusCode, 201);
});

test('converting and placing deep branches reuse authorization reads within each transaction', async (t) => {
  const { context, api, projectId, load } = await planningFixture(t);
  const base = '/projects/' + projectId + '/canvases';
  const elements = Array.from({ length: 60 }, (_, i) =>
    label('shape' + i, i ? 'shape' + (i - 1) : null),
  );
  const canvas = (
    await api('POST', base, { title: 'Chain', scene: { elements, appState: {}, files: {} } })
  ).json();
  const actions = elements.map((e, i) => ({
    kind: 'createItem',
    title: 'Task ' + i,
    elementId: e.id,
    ...(i ? { parentElementId: 'shape' + (i - 1) } : {}),
  }));
  const db = context.db,
    transaction = db.transaction.bind(db);
  let queries = 0;
  db.transaction = (fn) =>
    transaction((tx) =>
      fn({
        ...tx,
        query: (sql, params) => {
          queries++;
          return tx.query(sql, params);
        },
      }),
    );
  t.after(() => {
    db.transaction = transaction;
  });
  const result = await api('POST', base + '/' + canvas.id + '/links', {
    actions,
    expectedRevision: 1,
  });
  assert.equal(result.statusCode, 200, result.body);
  assert(queries < elements.length * 15, 'Too many SQL calls for a chain: ' + queries);
  const tasks = new Map((await load()).items.map((i) => [i.title, i]));
  for (let i = 1; i < elements.length; i++)
    assert.equal(tasks.get('Task ' + i)?.parentId, tasks.get('Task ' + (i - 1))?.id);

  const second = (await api('POST', base, { title: 'Place existing chain' })).json();
  queries = 0;
  const placed = await api('POST', base + '/' + second.id + '/links', {
    expectedRevision: 1,
    placement: elements,
    actions: elements.map((el, i) => ({
      kind: 'item',
      elementId: el.id,
      targetId: tasks.get('Task ' + i)!.id,
    })),
  });
  assert.equal(placed.statusCode, 200, placed.body);
  assert(queries < elements.length * 6, 'Too many SQL calls for placement: ' + queries);
});
