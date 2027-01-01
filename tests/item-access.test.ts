import test from 'node:test';
import assert from 'node:assert/strict';
import type { Project, User, WorkItem } from '../shared/types.ts';
import { createApp } from '../server/app.ts';
import { cookieOf, memberSession } from './installation-fixture.ts';
import { assigneeOptions } from '../src/lib/assignees.ts';
import {
  accessSteps,
  defaultItemVisibility,
  gainedAccess,
  itemAccessMembers,
  joinsProjectPrivately,
  sharedLabel,
} from '../src/lib/project-access.ts';

const user = (id: string, extra: Partial<User> = {}): User => ({
  id,
  name: id,
  email: `${id}@access.test`,
  role: 'member',
  color: '#34775a',
  ...extra,
});
const project = (id: string, extra: Partial<Project> = {}) =>
  ({
    id,
    name: id,
    parentId: null,
    visibility: 'workspace',
    ownerId: 'owner',
    ...extra,
  }) as Project;
const item = (id: string, extra: Partial<WorkItem> = {}) =>
  ({
    id,
    identifier: id,
    projectId: null,
    parentId: null,
    visibility: 'workspace',
    creatorId: 'owner',
    ...extra,
  }) as WorkItem;
const users = [
  user('owner'),
  user('member'),
  user('outsider'),
  user('left', { disabledAt: '2026-12-01' }),
];
const projects = [
  project('open'),
  project('secret', { visibility: 'private', memberIds: ['member', 'left'] }),
  project('nested', { parentId: 'secret' }),
];
const ids = (people: User[] = []) => people.map((entry) => entry.id).sort();

test('items follow their project, and their own setting only narrows access', () => {
  const data = { users, projects, items: [] as WorkItem[] };
  const access = (extra: Partial<WorkItem>) => ids(itemAccessMembers(item('item', extra), data));
  assert.deepEqual(access({ projectId: 'open' }), ['member', 'outsider', 'owner']);
  assert.deepEqual(access({ projectId: 'secret' }), ['member', 'owner']);
  assert.deepEqual(access({ projectId: 'nested' }), ['member', 'owner']);
  assert.deepEqual(access({ projectId: 'secret', visibility: 'private' }), ['owner']);
  assert.deepEqual(access({ projectId: 'missing' }), []);
  assert.equal(sharedLabel('nested', projects), 'Project members');
  assert.equal(sharedLabel('open', projects), 'Workspace');
  assert.equal(sharedLabel(null, projects), 'Workspace');
});

test('new items default to their project, their parent, or private in the inbox', () => {
  assert.equal(defaultItemVisibility('secret'), 'workspace');
  assert.equal(defaultItemVisibility(null), 'private');
  assert.equal(defaultItemVisibility('secret', { visibility: 'private' }), 'private');
});

test('subtasks are limited by their parent, and moves report only people who gain access', () => {
  const parent = item('parent', { projectId: 'secret' });
  const child = item('child', { projectId: 'open', parentId: 'parent' });
  const data = { users, projects, items: [parent, child] };
  assert.deepEqual(ids(itemAccessMembers(child, data)), ['member', 'owner']);
  assert.deepEqual(ids(gainedAccess([child], { parentId: null }, data)), ['outsider']);
  assert.deepEqual(ids(gainedAccess([parent], { projectId: null }, data)), ['outsider']);
  assert.deepEqual(gainedAccess([parent], { projectId: 'nested' }, data), []);
  assert.deepEqual(gainedAccess([item('note')], { projectId: 'secret' }, data), []);
  // Corrupt hierarchies must not hang or grant access.
  const loop = item('loop', { parentId: 'loop' });
  assert.deepEqual(itemAccessMembers(loop, { ...data, items: [loop] }), []);
});

test('sharing is offered only when a private inbox item joins a project', () => {
  const capture = item('capture', { visibility: 'private' });
  const into = { projectId: 'secret' };
  assert.equal(joinsProjectPrivately(capture, into), true);
  assert.equal(joinsProjectPrivately(capture, { ...into, visibility: 'workspace' }), false);
  assert.equal(joinsProjectPrivately(capture, { projectId: null }), false);
  assert.equal(joinsProjectPrivately(item('shared'), into), false);
  // Made private inside a project: a deliberate choice, so moving on does not ask again.
  assert.equal(joinsProjectPrivately({ ...capture, projectId: 'open' }, into), false);
  const data = { users, projects, items: [capture] };
  assert.deepEqual(gainedAccess([capture], into, data), []);
  assert.deepEqual(ids(gainedAccess([capture], { ...into, visibility: 'workspace' }, data)), [
    'member',
  ]);
});

test('the overview narrows level by level', () => {
  const parent = item('parent', { projectId: 'secret' });
  const child = item('child', { projectId: 'secret', parentId: 'parent', visibility: 'private' });
  const data = { users, projects, items: [parent, child] };
  assert.deepEqual(
    accessSteps({ item: child }, data).map((step) => [step.title, step.kind, step.people?.length]),
    [
      ['Workspace', 'workspace', 3],
      ['secret', 'project', 2],
      ['Parent item parent', 'items', 2],
      ['child', 'private', 1],
    ],
  );
  assert.deepEqual(
    accessSteps({ project: projects[2] }, data).map((step) => [step.title, step.people?.length]),
    [
      ['Workspace', 3],
      ['secret', 2],
      ['nested', 2],
      ['Work items', 2],
      ['Items set to private', undefined],
    ],
  );
});

test('a parent in a more open project never widens the overview', () => {
  const parent = item('parent', { projectId: 'open' });
  const child = item('child', { projectId: 'secret', parentId: 'parent' });
  const data = { users, projects, items: [parent, child] };
  assert.deepEqual(
    accessSteps({ item: child }, data).map((step) => step.people?.length),
    [3, 2, 2, 2],
  );
});

test('people without access are not offered as assignees, but a current one stays visible', () => {
  const allowed = users.slice(0, 2);
  assert.deepEqual(
    assigneeOptions(users, null, allowed).map((option) => option.id),
    ['owner', 'member'],
  );
  assert.deepEqual(assigneeOptions(users, 'outsider', allowed)[2], {
    id: 'outsider',
    label: 'outsider (no access)',
    disabled: true,
  });
});

test('the API enforces project access and rejects assignees who cannot open the item', async () => {
  const app = await createApp({ dataDir: ':memory:', integrations: false });
  try {
    const setup = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      payload: { name: 'Owner', email: 'owner@access.test', password: 'correct-horse-battery' },
    });
    const as =
      (cookie: string) => (method: 'GET' | 'POST' | 'PATCH', path: string, payload?: object) =>
        app.inject({
          method,
          url: `/api/v1${path}`,
          headers: { cookie },
          ...(payload ? { payload } : {}),
        });
    const join = async (name: string) => {
      const session = await memberSession(app, cookieOf(setup), {
        name,
        email: `${name}@access.test`,
        password: 'correct-horse-battery',
      });
      return { api: as(cookieOf(session)), id: session.json().id as string };
    };
    const owner = as(cookieOf(setup));
    const member = await join('member');
    const outsider = await join('outsider');
    const secret = (
      await owner('POST', '/projects', {
        key: 'SEC',
        name: 'Secret',
        visibility: 'private',
        memberIds: [member.id],
      })
    ).json();
    const create = (fields: object) =>
      owner('POST', '/items', { title: 'Plan', projectId: secret.id, ...fields });

    // Even an explicit "workspace" setting does not reach beyond the project.
    for (const fields of [{}, { visibility: 'workspace' }]) {
      const created = (await create(fields)).json();
      assert.equal((await member.api('GET', `/items/${created.id}`)).statusCode, 200);
      assert.equal((await outsider.api('GET', `/items/${created.id}`)).statusCode, 404);
    }
    const hidden = (await create({ visibility: 'private' })).json();
    assert.equal((await member.api('GET', `/items/${hidden.id}`)).statusCode, 404);

    assert.equal((await create({ assigneeId: outsider.id })).statusCode, 400);
    assert.equal((await create({ assigneeId: member.id, visibility: 'private' })).statusCode, 400);
    const assigned = await create({ assigneeId: member.id });
    assert.equal(assigned.statusCode, 201, assigned.body);
    const path = `/items/${assigned.json().id}`;
    const rejected = await owner('PATCH', path, { assigneeId: outsider.id });
    assert.equal(rejected.statusCode, 400);
    assert.match(rejected.json().message, /cannot open this work item/);
    // The check uses the item as it will be saved, so one request can move and assign it.
    const moved = await owner('PATCH', path, { projectId: null, assigneeId: outsider.id });
    assert.equal(moved.statusCode, 200, moved.body);

    // Without a project, items are personal unless they are shared or join a shared parent.
    const capture = async (fields: object) => {
      const response = await owner('POST', '/items', { title: 'Capture', ...fields });
      assert.equal(response.statusCode, 201, response.body);
      return response.json();
    };
    const personal = await capture({});
    assert.equal(personal.visibility, 'private');
    assert.equal((await outsider.api('GET', `/items/${personal.id}`)).statusCode, 404);
    assert.equal((await capture({ parentId: personal.id })).visibility, 'private');
    const shared = await capture({ visibility: 'workspace' });
    assert.equal((await outsider.api('GET', `/items/${shared.id}`)).statusCode, 200);
    assert.equal((await capture({ parentId: shared.id })).visibility, 'workspace');

    // Losing access later does not block unrelated edits.
    const other = (await create({ assigneeId: member.id })).json();
    await owner('PATCH', `/projects/${secret.id}`, { memberIds: [] });
    assert.equal(
      (await owner('PATCH', `/items/${other.id}`, { priority: 'high' })).statusCode,
      200,
    );
  } finally {
    await app.close();
  }
});
