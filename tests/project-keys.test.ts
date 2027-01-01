import test from 'node:test';
import assert from 'node:assert/strict';
import type { AppContext } from '../server/context.ts';
import type { Project } from '../shared/types.ts';
import { createApp } from '../server/app.ts';
import { cookieOf, memberSession } from './installation-fixture.ts';

async function installation() {
  const app = await createApp({ dataDir: ':memory:', integrations: false });
  const client =
    (cookie: string) =>
    (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, payload?: object) =>
      app.inject({
        method,
        url: `/api/v1${path}`,
        headers: { cookie },
        ...(payload ? { payload } : {}),
      });
  const setup = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    payload: { name: 'Admin', email: 'admin@keys.test', password: 'correct-horse-battery' },
  });
  assert.equal(setup.statusCode, 201, setup.body);
  const join = async (name: string) => {
    const session = await memberSession(app, cookieOf(setup), {
      name,
      email: `${name.toLowerCase()}@keys.test`,
      password: 'correct-horse-battery',
    });
    return { api: client(cookieOf(session)), id: session.json().id as string };
  };
  return { app, admin: client(cookieOf(setup)), join };
}

test('only the owner or an admin with access can change a project key', async () => {
  const { app, admin, join } = await installation();
  try {
    const owner = await join('Owner');
    const member = await join('Member');
    const project = (await owner.api('POST', '/projects', { key: 'OLD', name: 'Shared' })).json();
    const path = `/projects/${project.id}`;
    assert.equal((await member.api('PATCH', path, { key: 'MINE' })).statusCode, 403);
    // Forms that resubmit the current key still work for everyone.
    const edit = await member.api('PATCH', path, { key: 'old', description: 'Edited' });
    assert.equal(edit.statusCode, 200, edit.body);
    assert.equal((await owner.api('PATCH', path, { key: 'NEW' })).json().key, 'NEW');
    assert.equal((await admin('PATCH', path, { key: 'ADMIN' })).json().key, 'ADMIN');
    await owner.api('PATCH', path, { visibility: 'private' });
    assert.equal((await admin('PATCH', path, { key: 'HIDDEN' })).statusCode, 404);
  } finally {
    await app.close();
  }
});

test('a key stays unavailable while items in another project still use it', async () => {
  const { app, admin, join } = await installation();
  try {
    const first = (
      await admin('POST', '/projects', { key: 'OLD', name: 'First', visibility: 'private' })
    ).json();
    const item = (await admin('POST', '/items', { title: 'Task', projectId: first.id })).json();
    assert.equal(item.identifier, 'OLD-01');
    assert.equal((await admin('PATCH', `/projects/${first.id}`, { key: 'NEW' })).statusCode, 200);

    const other = await join('Other');
    const second = (await other.api('POST', '/projects', { key: 'SECOND', name: 'Second' })).json();
    const rejected = [
      await other.api('POST', '/projects', { key: 'OLD', name: 'Third' }),
      await other.api('PATCH', `/projects/${second.id}`, { key: 'OLD' }),
      await other.api('POST', '/projects', { key: 'NEW', name: 'Third' }),
    ];
    for (const response of rejected) {
      assert.equal(response.statusCode, 409, response.body);
      assert.equal(response.json().message, 'Project key is already in use');
    }
    // A longer key that merely starts the same way is unrelated.
    assert.equal(
      (await other.api('POST', '/projects', { key: 'OLDER', name: 'Older' })).statusCode,
      201,
    );
    // The project can take its own key back.
    assert.equal((await admin('PATCH', `/projects/${first.id}`, { key: 'OLD' })).statusCode, 200);
    await admin('PATCH', `/projects/${first.id}`, { key: 'NEW' });
    // Deleting the items does not free the key: old references must never reach another item.
    assert.equal((await admin('DELETE', `/items/${item.id}`)).statusCode, 204);
    const taken = { key: 'OLD' };
    assert.equal((await other.api('PATCH', `/projects/${second.id}`, taken)).statusCode, 409);
    // Deleting the whole project does.
    assert.equal((await admin('DELETE', `/projects/${first.id}`)).statusCode, 204);
    assert.equal((await other.api('PATCH', `/projects/${second.id}`, taken)).statusCode, 200);
    // A key that never numbered an item is free as soon as the project changes it.
    await other.api('PATCH', `/projects/${second.id}`, { key: 'THIRD' });
    assert.equal(
      (await other.api('POST', '/projects', { key: 'OLD', name: 'Fresh' })).statusCode,
      201,
    );
  } finally {
    await app.close();
  }
});

test('INBOX is reserved, without locking existing projects that use it', async () => {
  const { app, admin } = await installation();
  try {
    assert.equal(
      (await admin('POST', '/projects', { key: 'inbox', name: 'Inbox' })).statusCode,
      409,
    );
    const project = (await admin('POST', '/projects', { key: 'WORK', name: 'Work' })).json();
    const path = `/projects/${project.id}`;
    assert.equal((await admin('PATCH', path, { key: 'INBOX' })).statusCode, 409);
    const { store } = app.getDecorator<AppContext>('context');
    await store.put<Project>('projects', { ...project, key: 'INBOX' });
    const edit = await admin('PATCH', path, { key: 'INBOX', name: 'Renamed' });
    assert.equal(edit.statusCode, 200, edit.body);

    const pack = (await admin('GET', `${path}/export`)).json();
    // Only the reservation can now reject INBOX: no stored project shares its key or name.
    const moved = await admin('PATCH', path, { key: 'WORK', name: 'Work' });
    assert.equal(moved.statusCode, 200, moved.body);
    const preview = await admin('POST', '/project-import/preview', { package: pack });
    assert.equal(preview.json().options.projects[0].key, 'INBOX2');
    const options = preview.json().options;
    options.projects[0].key = 'INBOX';
    const requestId = crypto.randomUUID();
    const imported = await admin('POST', '/project-import', { package: pack, options, requestId });
    assert.equal(imported.statusCode, 409, imported.body);
  } finally {
    await app.close();
  }
});
