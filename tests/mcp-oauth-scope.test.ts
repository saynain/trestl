import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.ts';
import { cookieOf } from './installation-fixture.ts';
import { oauthToken } from './mcp-fixture.ts';

const origin = 'https://trestl.example.test';

test('MCP asks a read-only OAuth grant to step up instead of failing the tool', async () => {
  const previous = process.env.APP_ORIGIN;
  process.env.APP_ORIGIN = origin;
  const app = await createApp({ dataDir: ':memory:', integrations: false });
  try {
    const setup = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      payload: { name: 'Owner', email: 'owner@example.test', password: 'owner-password-1' },
    });
    assert.equal(setup.statusCode, 201, setup.body);
    const cookie = cookieOf(setup);
    const post = (authorization: string, body: object) =>
      app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-11-25',
        },
        payload: JSON.stringify(body),
      });
    const create = {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'create_work_item', arguments: { title: 'Hi', idempotencyKey: 'k-1' } },
    };

    const reader = await oauthToken(app, cookie, 'read');
    const listed = await post(reader, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.equal(listed.statusCode, 200, listed.body);
    const names = listed.json().result.tools.map((tool: { name: string }) => tool.name);
    assert.ok(names.includes('list_ready_work'));
    assert.ok(!names.includes('create_work_item'), 'write tools are hidden');
    const stepUp = await post(reader, create);
    assert.equal(stepUp.statusCode, 403, stepUp.body);
    assert.equal(
      stepUp.headers['www-authenticate'],
      `Bearer error="insufficient_scope", scope="read write", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
    );
    assert.equal(stepUp.json().id, 7);

    const writer = await oauthToken(app, cookie, 'write');
    const created = await post(writer, create);
    assert.equal(created.statusCode, 200, created.body);
    assert.equal(created.json().result.structuredContent.item.title, 'Hi');
    // The same access token works on the REST routes the tools call.
    const items = await app.inject({ url: '/api/v1/items', headers: { authorization: writer } });
    assert.equal(items.json().data.length, 1);
  } finally {
    if (previous === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = previous;
    await app.close();
  }
});
