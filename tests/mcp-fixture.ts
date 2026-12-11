import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../server/app.ts';
import { cookieOf, memberSession } from './installation-fixture.ts';

/**
 * An installation with an owner (write and read tokens), a member (write token) and a K8S
 * project, plus helpers that speak MCP to it through app.inject.
 */
export async function mcpApp(
  options: { seedDemo?: boolean; beforeReady?: (app: FastifyInstance) => void } = {},
) {
  const app = await createApp({ dataDir: ':memory:', integrations: false });
  options.beforeReady?.(app);
  const setup = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    payload: {
      name: 'Agent owner',
      email: 'owner@example.test',
      password: 'agent-owner-password',
      seedDemo: options.seedDemo ?? false,
    },
  });
  assert.equal(setup.statusCode, 201, setup.body);
  const cookie = cookieOf(setup);
  const token = async (session: string, scope: 'read' | 'write') => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/tokens',
      headers: { cookie: session },
      payload: { name: `MCP ${scope}`, scope },
    });
    assert.equal(response.statusCode, 201, response.body);
    return `Bearer ${response.json().token}`;
  };
  const member = await memberSession(app, cookie, {
    name: 'Second agent',
    email: 'member@example.test',
    password: 'agent-member-password',
  });
  assert.equal(member.statusCode, 200, member.body);
  const auth = {
    writer: await token(cookie, 'write'),
    reader: await token(cookie, 'read'),
    member: await token(cookieOf(member), 'write'),
  };
  const project = await app.inject({
    method: 'POST',
    url: '/api/v1/projects',
    headers: { authorization: auth.writer },
    // The demo data already has a K8S project.
    payload: { key: options.seedDemo ? 'MCPT' : 'K8S', name: 'Kubernetes' },
  });
  assert.equal(project.statusCode, 201, project.body);
  let id = 0;
  /** One raw POST; `body` is sent as given (a string is not re-encoded). */
  const post = (body: unknown, headers: Record<string, string> = {}, url = '/mcp') =>
    app.inject({
      method: 'POST',
      url,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...headers,
      },
      payload: typeof body === 'string' ? body : JSON.stringify(body),
    });
  const rpc = async (authorization: string, method: string, params?: object) => {
    const response = await post(
      { jsonrpc: '2.0', id: ++id, method, ...(params ? { params } : {}) },
      { authorization, 'mcp-protocol-version': '2025-11-25' },
    );
    assert.equal(response.statusCode, 200, response.body);
    assert.match(String(response.headers['content-type']), /^application\/json/);
    return response.json();
  };
  const call = async (authorization: string, name: string, args: object = {}) => {
    const { result, error } = await rpc(authorization, 'tools/call', { name, arguments: args });
    assert.equal(error, undefined, JSON.stringify(error));
    const text = result.content[0].text as string;
    return result.isError
      ? { error: text, text, data: undefined as any }
      : { data: result.structuredContent as any, text, error: undefined as string | undefined };
  };
  return { app, auth, cookie, post, rpc, call, projectId: project.json().id as string };
}

/** Signs in through the OAuth flow (register, approve, exchange) and returns an access token. */
export async function oauthToken(
  app: FastifyInstance,
  cookie: string,
  scope: 'read' | 'write',
  origin = 'https://trestl.example.test',
) {
  const redirect = 'http://127.0.0.1:43123/callback';
  const registered = await app.inject({
    method: 'POST',
    url: '/oauth/register',
    payload: { client_name: 'Scope test', redirect_uris: [redirect] },
  });
  assert.equal(registered.statusCode, 201, registered.body);
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: registered.json().client_id,
    redirect_uri: redirect,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    scope: 'read write',
    resource: `${origin}/mcp`,
    state: 'state-1',
  }).toString();
  const approved = await app.inject({
    method: 'POST',
    url: '/api/v1/oauth/authorize-request',
    headers: { cookie, origin },
    payload: { query, decision: 'approve', scope },
  });
  assert.equal(approved.statusCode, 200, approved.body);
  const code = new URL(approved.json().redirectTo).searchParams.get('code')!;
  const exchanged = await app.inject({
    method: 'POST',
    url: '/oauth/token',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirect,
      client_id: registered.json().client_id,
      code_verifier: verifier,
      resource: `${origin}/mcp`,
    }).toString(),
  });
  assert.equal(exchanged.statusCode, 200, exchanged.body);
  return `Bearer ${exchanged.json().access_token}`;
}
