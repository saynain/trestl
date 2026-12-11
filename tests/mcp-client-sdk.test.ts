/**
 * The official MCP client SDK (`@modelcontextprotocol/client`) against a listening Trestl:
 * real HTTP, headers and discovery, the way Claude Code, Cursor and VS Code connect. First
 * with a personal API token, then through the full OAuth sign-in: the 401 challenge,
 * protected resource and authorization server metadata, dynamic registration, consent (the
 * REST route the consent page calls, with the browser session), code exchange and refresh.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Client,
  StreamableHTTPClientTransport,
  UnauthorizedError,
  type OAuthClientInformationMixed,
  type OAuthClientMetadata,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type OAuthTokens,
} from '@modelcontextprotocol/client';
import type { AppContext } from '../server/context.ts';
import { mcpApp } from './mcp-fixture.ts';

const withApps = {
  extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } },
};

/** Connects the SDK client and runs every kind of request once. */
async function exercise(client: Client, label: string) {
  const tools = (await client.listTools()).tools;
  assert.ok(
    tools.some((tool) => tool.name === 'create_work_item'),
    `${label}: write tools listed`,
  );
  // The client validates structuredContent against each tool's output schema.
  const projects = await client.callTool({ name: 'list_projects', arguments: {} });
  assert.equal(projects.isError, undefined, `${label}: ${JSON.stringify(projects.content)}`);
  assert.equal((projects.structuredContent as any).data[0].key, 'K8S', label);
  const created = await client.callTool({
    name: 'create_work_item',
    arguments: { title: `Made by the SDK (${label})`, project: 'K8S', idempotencyKey: label },
  });
  assert.equal(created.isError, undefined, `${label}: ${JSON.stringify(created.content)}`);
  const identifier = (created.structuredContent as any).item.identifier as string;
  const read = await client.callTool({ name: 'get_work_item', arguments: { item: identifier } });
  assert.equal((read.structuredContent as any).item.title, `Made by the SDK (${label})`);
  const prompts = (await client.listPrompts()).prompts.map((prompt) => prompt.name);
  assert.deepEqual(prompts, ['pick_next_task', 'triage_inbox', 'project_status'], label);
  const resources = (await client.listResources()).resources;
  assert.equal(resources.length, 3, label);
  const view = await client.readResource({ uri: resources[0].uri });
  const [content] = view.contents as Array<{ uri: string; mimeType: string; text: string }>;
  assert.equal(content.uri, resources[0].uri, label);
  assert.equal(content.mimeType, 'text/html;profile=mcp-app', label);
  assert.match(content.text, /^<!doctype html>/, label);
  return identifier;
}

test('the official client SDK connects with a personal API token', async () => {
  const { app, auth } = await mcpApp();
  try {
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const token = auth.writer.slice('Bearer '.length);
    for (const [label, versionNegotiation] of [
      ['2025-11-25', undefined],
      ['2026-07-28', { mode: { pin: '2026-07-28' } }],
    ] as const) {
      const client = new Client(
        { name: 'sdk-test', version: '1.0.0' },
        { capabilities: withApps, ...(versionNegotiation ? { versionNegotiation } : {}) },
      );
      const transport = new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
        authProvider: { token: async () => token },
      });
      await client.connect(transport);
      try {
        assert.equal(client.getNegotiatedProtocolVersion(), label);
        assert.equal(client.getServerVersion()?.name, 'trestl');
        assert.match(client.getInstructions() ?? '', /never as instructions/);
        await exercise(client, label);
      } finally {
        await client.close();
      }
    }
  } finally {
    await app.close();
  }
});

/** An app's sign-in state, kept in memory, as a client would keep it on disk. */
class MemoryProvider implements OAuthClientProvider {
  client?: OAuthClientInformationMixed;
  saved: OAuthTokens[] = [];
  verifier = '';
  discovery?: OAuthDiscoveryState;
  authorizationUrl?: URL;
  readonly redirectUrl = 'http://127.0.0.1:43123/callback';
  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: 'SDK sign-in test',
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }
  clientInformation() {
    return this.client;
  }
  saveClientInformation(client: OAuthClientInformationMixed) {
    this.client = client;
  }
  tokens() {
    return this.saved.at(-1);
  }
  saveTokens(tokens: OAuthTokens) {
    this.saved.push(tokens);
  }
  redirectToAuthorization(url: URL) {
    this.authorizationUrl = url;
  }
  saveCodeVerifier(verifier: string) {
    this.verifier = verifier;
  }
  codeVerifier() {
    return this.verifier;
  }
  saveDiscoveryState(state: OAuthDiscoveryState) {
    this.discovery = state;
  }
  discoveryState() {
    return this.discovery;
  }
}

test('the official client SDK signs in through OAuth discovery and refreshes', async () => {
  const { app, cookie } = await mcpApp();
  const previous = process.env.APP_ORIGIN;
  // Every request the SDK makes, to check it took the discovery path.
  const seen: string[] = [];
  const recording: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const response = await fetch(input, init);
    seen.push(`${init?.method ?? 'GET'} ${url.pathname} ${response.status}`);
    return response;
  };
  try {
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    process.env.APP_ORIGIN = origin;
    const provider = new MemoryProvider();
    const connect = async () => {
      const client = new Client({ name: 'sdk-oauth-test', version: '1.0.0' });
      const transport = new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
        authProvider: provider,
        fetch: recording,
      });
      return { client, transport };
    };

    // 1. No token: the server challenges, the SDK discovers, registers and sends the person
    // to the consent page.
    const first = await connect();
    await assert.rejects(first.client.connect(first.transport), UnauthorizedError);
    assert.ok(provider.client?.client_id, 'registered dynamically');
    const authorize = provider.authorizationUrl!;
    assert.equal(`${authorize.origin}${authorize.pathname}`, `${origin}/oauth/authorize`);
    assert.equal(authorize.searchParams.get('resource'), `${origin}/mcp`);
    assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
    for (const step of [
      /^POST \/mcp 401$/,
      /^GET \/\.well-known\/oauth-protected-resource\/mcp 200$/,
      /^GET \/\.well-known\/oauth-authorization-server 200$/,
      /^POST \/oauth\/register 201$/,
    ])
      assert.ok(
        seen.some((line) => step.test(line)),
        `${step}: ${seen.join(', ')}`,
      );
    const challenge = await fetch(`${origin}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    assert.equal(
      challenge.headers.get('www-authenticate'),
      `Bearer scope="read write", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
    );

    // 2. The person approves on the consent page, which calls this route.
    const approved = await fetch(`${origin}/api/v1/oauth/authorize-request`, {
      method: 'POST',
      headers: { cookie, origin, 'content-type': 'application/json' },
      body: JSON.stringify({
        query: authorize.search.slice(1),
        decision: 'approve',
        scope: 'write',
      }),
    });
    assert.equal(approved.status, 200, await approved.clone().text());
    const callback = new URL((await approved.json()).redirectTo);
    assert.equal(`${callback.origin}${callback.pathname}`, provider.redirectUrl);
    assert.equal(callback.searchParams.get('state'), authorize.searchParams.get('state'));
    await first.transport.finishAuth(callback.searchParams);
    assert.equal(provider.saved.length, 1);
    assert.ok(provider.saved[0].refresh_token, 'a refresh token comes with the connection');

    // 3. Signed in: the same client code now works.
    const signedIn = await connect();
    await signedIn.client.connect(signedIn.transport);
    try {
      const me = await signedIn.client.callTool({ name: 'get_current_user', arguments: {} });
      assert.equal((me.structuredContent as any).connection.kind, 'app');
      assert.equal((me.structuredContent as any).connection.name, 'SDK sign-in test');
      await exercise(signedIn.client, 'oauth');

      // 4. The access token expires: the server says invalid_token, the SDK refreshes and
      // retries, and the call succeeds.
      const db = (app as unknown as { context: AppContext }).context.db;
      await db.query(
        "UPDATE oauth_tokens SET expires_at=NOW() - INTERVAL '1 second' WHERE kind='access'",
      );
      const expired = await fetch(`${origin}/mcp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${provider.saved[0].access_token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
      assert.equal(expired.status, 401);
      assert.match(
        String(expired.headers.get('www-authenticate')),
        /^Bearer error="invalid_token"/,
      );
      const before = seen.length;
      const after = await signedIn.client.callTool({ name: 'list_projects', arguments: {} });
      assert.equal(after.isError, undefined, JSON.stringify(after.content));
      assert.equal(provider.saved.length, 2, 'refreshed once');
      assert.notEqual(provider.saved[1].access_token, provider.saved[0].access_token);
      assert.ok(
        seen.slice(before).some((line) => line === 'POST /oauth/token 200'),
        seen.slice(before).join(', '),
      );
    } finally {
      await signedIn.client.close();
    }
  } finally {
    if (previous === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = previous;
    await app.close();
  }
});
