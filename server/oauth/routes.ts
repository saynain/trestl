/**
 * OAuth 2.1 authorization server for MCP clients (public clients, PKCE S256, rotating
 * refresh tokens), plus the session routes the consent page and Connect page use.
 *
 * Public: /.well-known/* metadata, /oauth/register, /oauth/token, /oauth/revoke.
 * /oauth/authorize is a page of the web app; it validates and approves through
 * /api/v1/oauth/authorize-request with the signed-in browser session.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import type { Workspace } from '../../shared/types.ts';
import { installation } from '../installation.ts';
import {
  ClientError,
  clientResolver,
  isLocalUri,
  redirectHost,
  redirectKind,
  issueClientId,
  redirectMatches,
  registrationInput,
  storeApprovedClient,
  type Client,
  type FetchOptions,
} from './clients.ts';
import {
  clientMetadataEnabled,
  configuredOrigin,
  connectionDays,
  connectPageOf,
  knownScopesOf,
  oauthOrigin,
  reachOf,
  resourceOf,
  supportedScopes,
} from './config.ts';
import {
  cleanup,
  createCode,
  exchangeCode,
  GrantError,
  refreshGrant,
  revokeGrant,
  revokeToken,
  setOAuthLogger,
  type Scope,
} from './grants.ts';

interface OAuthOptions {
  desktop: boolean;
  /** Tests replace DNS and HTTPS for client metadata documents. */
  clientMetadata?: FetchOptions;
}

const authorizePath = '/oauth/authorize';

/** Parameters from a form or JSON body, or from a query string. Repeated names are an error. */
function readParams(body: unknown): Map<string, string> | 'duplicate' | null {
  const out = new Map<string, string>();
  if (body instanceof URLSearchParams) {
    for (const [key, value] of body) {
      if (out.has(key)) return 'duplicate';
      out.set(key, value);
    }
    return out;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  for (const [key, value] of Object.entries(body))
    if (typeof value === 'string') out.set(key, value);
    else if (value !== undefined && value !== null) return null;
  return out;
}

/**
 * The scope a request asks for, or null when it names none Trestl knows. Unknown scopes
 * (`openid`, `offline_access`, …) are ignored: a request of only unknown scopes is a request
 * without a scope.
 */
function parseScope(value: string | null | undefined): Scope | null {
  const known = knownScopesOf(value);
  if (!known.length) return null;
  return known.includes('write') ? 'write' : 'read';
}

type Validated =
  | {
      ok: true;
      client: Client;
      redirectUri: string;
      state: string | null;
      codeChallenge: string;
      scope: Scope;
      resource: string;
    }
  | { ok: false; error: string; message: string; redirectTo?: string };

function withParams(redirectUri: string, params: Record<string, string | null>) {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params))
    if (value !== null) url.searchParams.set(key, value);
  return url.href;
}

export function registerOAuth(app: FastifyInstance, ctx: AppContext, options: OAuthOptions) {
  const { db, store } = ctx;
  // Connection events (approved, revoked, refresh token reuse, expired) go to the server log.
  setOAuthLogger(app.log);
  // A wrong OAUTH_CONNECTION_DAYS stops start-up here rather than at the first sign-in.
  connectionDays();
  const resolveClient = clientResolver(db, () => options.clientMetadata ?? {});
  /** The issuer origin when OAuth is on, else null. */
  const issuer = () => oauthOrigin(store, options.desktop);
  const acceptableResource = (origin: string, value: string | undefined) =>
    value === undefined || [resourceOf(origin), origin, `${origin}/`].includes(value)
      ? resourceOf(origin)
      : null;

  async function validate(query: string, origin: string): Promise<Validated> {
    const params = new URLSearchParams(query.replace(/^\?/, ''));
    const single = (name: string) => {
      const values = params.getAll(name);
      return values.length === 1 ? values[0] : values.length ? undefined : null;
    };
    const clientId = single('client_id');
    if (!clientId)
      return {
        ok: false,
        error: 'invalid_request',
        message: 'The app did not say which app it is (client_id).',
      };
    // A client must never pose as this server (CIMD §10.1).
    if (clientId === origin || clientId.startsWith(`${origin}/`))
      return { ok: false, error: 'invalid_client', message: 'This app is not valid.' };
    let client: Client;
    try {
      client = await resolveClient(clientId);
    } catch (error) {
      return {
        ok: false,
        error: 'invalid_client',
        message: error instanceof ClientError ? error.message : 'This app could not be identified.',
      };
    }
    const redirectUri = single('redirect_uri');
    if (!redirectUri)
      return {
        ok: false,
        error: 'invalid_request',
        message: 'The app did not say where to return (redirect_uri).',
      };
    if (!redirectMatches(client.redirectUris, redirectUri))
      return {
        ok: false,
        error: 'invalid_request',
        message: 'The return address is not one this app registered.',
      };
    // From here on the redirect URI is trusted: errors go back to the app.
    const state = single('state') ?? null;
    const fail = (error: string, message: string): Validated => ({
      ok: false,
      error,
      message,
      redirectTo: withParams(redirectUri, {
        error,
        error_description: message,
        state: state && state.length <= 2048 ? state : null,
        iss: origin,
      }),
    });
    for (const key of new Set(params.keys()))
      if (params.getAll(key).length > 1) return fail('invalid_request', `${key} was sent twice`);
    if (state && state.length > 2048) return fail('invalid_request', 'state is too long');
    if (single('response_type') !== 'code')
      return fail('unsupported_response_type', 'Only response_type=code is supported');
    const codeChallenge = single('code_challenge');
    if (single('code_challenge_method') !== 'S256' || !codeChallenge)
      return fail('invalid_request', 'PKCE with code_challenge_method=S256 is required');
    if (!/^[A-Za-z0-9_-]{43}$/.test(codeChallenge))
      return fail('invalid_request', 'code_challenge is not a S256 challenge');
    // No known scope asks for everything the person may grant.
    const scope = parseScope(single('scope')) ?? 'write';
    const resource = acceptableResource(origin, single('resource') ?? undefined);
    if (!resource) return fail('invalid_target', `The resource must be ${resourceOf(origin)}`);
    return { ok: true, client, redirectUri, state, codeChallenge, scope, resource };
  }

  const browserUser = (request: FastifyRequest) => {
    const user = ctx.requireUser(request);
    if (request.tokenScope) ctx.fail(403, 'Use a signed-in browser for this.');
    return user;
  };
  const installationName = async () =>
    (await store.get<Workspace>('workspaces', (await installation(store))?.workspaceId ?? ''))
      ?.name ?? 'Trestl';

  // Session routes ---------------------------------------------------------------------

  app.get('/api/v1/oauth/authorize-request', async (request, reply) => {
    const user = browserUser(request);
    const origin = await issuer();
    if (!origin) return ctx.fail(404, 'Sign-in for apps is not available on this installation.');
    const result = await validate(request.url.split('?')[1] ?? '', origin);
    if (!result.ok) return reply.code(400).send(stripOk(result));
    return {
      client: {
        id: result.client.id,
        name: result.client.name,
        ...(result.client.uri ? { uri: result.client.uri } : {}),
        redirectHost: redirectHost(result.redirectUri),
        redirectKind: redirectKind(result.redirectUri),
        kind: result.client.kind,
        localOnly: result.client.redirectUris.every(isLocalUri),
      },
      scopes: result.scope === 'write' ? ['read', 'write'] : ['read'],
      resource: result.resource,
      connectionDays: connectionDays(),
      user: { name: user.name, email: user.email },
      installationName: await installationName(),
    };
  });

  app.post('/api/v1/oauth/authorize-request', async (request, reply) => {
    const user = browserUser(request);
    const origin = await issuer();
    if (!origin) return ctx.fail(404, 'Sign-in for apps is not available on this installation.');
    // The global guard rejects a foreign Origin; approval also requires one to be present.
    if (request.headers.origin !== origin) ctx.fail(403, 'Request origin is not allowed');
    const input = z
      .object({
        query: z.string().max(16384),
        decision: z.enum(['approve', 'deny']),
        scope: z.enum(['read', 'write']).optional(),
      })
      .strict()
      .parse(request.body);
    const result = await validate(input.query, origin);
    if (!result.ok) return reply.code(400).send(stripOk(result));
    reply.header('Cache-Control', 'no-store');
    if (input.decision === 'deny')
      return {
        redirectTo: withParams(result.redirectUri, {
          error: 'access_denied',
          state: result.state,
          iss: origin,
        }),
      };
    const site = await installation(store);
    if (!site) return ctx.fail(404, 'Complete installation setup first');
    await storeApprovedClient(db, result.client);
    // Never more than the app asked for, the person chose, or "write".
    const scope: Scope =
      result.scope === 'write' && (input.scope ?? 'write') === 'write' ? 'write' : 'read';
    const code = await createCode(db, {
      clientId: result.client.id,
      clientName: result.client.name,
      clientUri: result.client.uri,
      redirectUri: result.redirectUri,
      codeChallenge: result.codeChallenge,
      userId: user.id,
      workspaceId: site.workspaceId,
      scope,
      resource: result.resource,
    });
    return {
      redirectTo: withParams(result.redirectUri, { code, state: result.state, iss: origin }),
    };
  });

  app.get('/api/v1/mcp/info', async (request) => {
    ctx.requireUser(request);
    const configured = await configuredOrigin(store);
    // The desktop gateway admits only its own loopback host, so echoing it is safe there.
    const origin = options.desktop
      ? `http://${request.headers.host}`
      : (configured ?? `${request.protocol}://${request.host}`);
    const url = new URL(origin);
    return {
      url: `${origin}/mcp`,
      origin,
      oauth: (await issuer()) !== null,
      desktop: options.desktop,
      https: url.protocol === 'https:',
      reach: reachOf(url.hostname),
      // OAUTH_CONNECTION_DAYS: the Connect page says how long a connection lasts.
      connectionDays: connectionDays(),
    };
  });

  const connectionColumns = `g.id, g.client_name AS "clientName", g.client_uri AS "clientUri",
    g.redirect_host AS "redirectHost",
    CASE WHEN g.client_id LIKE 'https://%' THEN 'metadata' ELSE 'registered' END AS "clientKind", g.scope, g.created_at AS "createdAt", g.last_used_at AS "lastUsedAt",
    g.expires_at AS "expiresAt"`;
  const live = `g.revoked_at IS NULL AND g.expires_at > NOW() AND EXISTS (SELECT 1 FROM oauth_tokens t WHERE t.grant_id=g.id
    AND t.kind='refresh' AND t.rotated_at IS NULL AND t.expires_at > NOW())`;
  const tidy = <T extends { clientUri?: string | null }>(row: T) => {
    const { clientUri, ...rest } = row;
    return clientUri ? { ...rest, clientUri } : rest;
  };

  app.get('/api/v1/oauth/connections', async (request) => {
    const user = browserUser(request);
    const rows = await db.query<{ clientUri: string | null }>(
      `SELECT ${connectionColumns} FROM oauth_grants g WHERE g.user_id=$1 AND ${live}
       ORDER BY g.created_at DESC`,
      [user.id],
    );
    return rows.rows.map(tidy);
  });
  app.delete<{ Params: { id: string } }>(
    '/api/v1/oauth/connections/:id',
    async (request, reply) => {
      const user = browserUser(request);
      const owned = await db.query('SELECT 1 FROM oauth_grants WHERE id=$1 AND user_id=$2', [
        request.params.id,
        user.id,
      ]);
      if (!owned.rows.length) ctx.fail(404, 'Connection not found');
      await db.transaction((tx) => revokeGrant(tx, request.params.id, 'person'));
      return reply.code(204).send();
    },
  );

  const administrator = (request: FastifyRequest) => {
    const user = browserUser(request);
    if (user.role !== 'admin') ctx.fail(403, 'Administrator browser access is required');
    return user;
  };
  app.get('/api/v1/admin/oauth/connections', async (request) => {
    administrator(request);
    const site = await installation(store);
    const rows = await db.query<{ clientUri: string | null; userId: string }>(
      `SELECT ${connectionColumns}, g.user_id AS "userId" FROM oauth_grants g
       WHERE g.workspace_id=$1 AND ${live} ORDER BY g.created_at DESC`,
      [site?.workspaceId ?? ''],
    );
    const people = new Map<string, { id: string; name: string; email: string }>();
    for (const row of rows.rows)
      if (!people.has(row.userId)) {
        const person = await store.get<{ id: string; name: string; email: string }>(
          'users',
          row.userId,
        );
        people.set(row.userId, {
          id: row.userId,
          name: person?.name ?? 'Unknown',
          email: person?.email ?? '',
        });
      }
    return rows.rows.map(({ userId, ...row }) => ({ ...tidy(row), user: people.get(userId)! }));
  });
  app.delete<{ Params: { id: string } }>(
    '/api/v1/admin/oauth/connections/:id',
    async (request, reply) => {
      const admin = administrator(request);
      const site = await installation(store);
      const found = await db.query('SELECT 1 FROM oauth_grants WHERE id=$1 AND workspace_id=$2', [
        request.params.id,
        site?.workspaceId ?? '',
      ]);
      if (!found.rows.length) ctx.fail(404, 'Connection not found');
      await db.transaction((tx) => revokeGrant(tx, request.params.id, 'administrator', admin.id));
      return reply.code(204).send();
    },
  );

  // The consent page must not be framed by another site (clickjacking).
  app.addHook('onSend', async (request, reply) => {
    if (request.url.split('?')[0] !== authorizePath) return;
    // Keep a stricter policy another layer set (the desktop gateway sets a full one).
    if (!reply.getHeader('content-security-policy'))
      reply.header('Content-Security-Policy', "frame-ancestors 'none'");
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Cache-Control', 'no-store');
  });

  // Public routes ----------------------------------------------------------------------

  app.register(async (scope) => {
    scope.addContentTypeParser(
      'application/x-www-form-urlencoded',
      { parseAs: 'string', bodyLimit: 16 * 1024 },
      (_request, body, done) => done(null, new URLSearchParams(body as string)),
    );
    const cors = (reply: FastifyReply) =>
      reply
        .header('Access-Control-Allow-Origin', '*')
        .header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        .header('Access-Control-Allow-Headers', 'Content-Type, Authorization, MCP-Protocol-Version')
        .header('Access-Control-Max-Age', '600');
    const notFound = (reply: FastifyReply) =>
      reply
        .code(404)
        .send({ error: 'not_found', message: 'OAuth is not enabled on this installation' });
    const oauthError = (reply: FastifyReply, status: number, error: string, description: string) =>
      reply
        .code(status)
        .header('Cache-Control', 'no-store')
        .send({ error, error_description: description });

    // Discovery documents are public and the same for everyone: cacheable, and limited
    // apart from the app-wide 300 a minute per address so a busy client still finds them.
    const discovery = { config: { rateLimit: { max: 3000, timeWindow: '1 minute' } } };
    // The other public routes have limits of their own too, per address: behind a sign-in
    // proxy that address is the proxy's, shared by everyone, so none of them may draw on
    // the app-wide 300 a minute that signed-in traffic uses. Apps refresh a token about
    // once an hour per connection; sign-ins come in bursts when several people connect.
    const preflight = { config: { rateLimit: { max: 300, timeWindow: '1 minute' } } };
    const tokenRoute = {
      bodyLimit: 16 * 1024,
      config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
    };
    const revokeRoute = {
      bodyLimit: 16 * 1024,
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    };
    const cacheable = (reply: FastifyReply) => reply.header('Cache-Control', 'public, max-age=300');
    const protectedResource = async (_request: FastifyRequest, reply: FastifyReply) => {
      cors(reply);
      const origin = await issuer();
      if (!origin) return notFound(reply);
      cacheable(reply);
      return {
        resource: resourceOf(origin),
        authorization_servers: [origin],
        scopes_supported: [...supportedScopes],
        bearer_methods_supported: ['header'],
        resource_name: await installationName(),
        resource_documentation: connectPageOf(origin),
      };
    };
    const authorizationServer = async (_request: FastifyRequest, reply: FastifyReply) => {
      cors(reply);
      const origin = await issuer();
      if (!origin) return notFound(reply);
      cacheable(reply);
      return {
        issuer: origin,
        authorization_endpoint: `${origin}${authorizePath}`,
        token_endpoint: `${origin}/oauth/token`,
        registration_endpoint: `${origin}/oauth/register`,
        revocation_endpoint: `${origin}/oauth/revoke`,
        response_types_supported: ['code'],
        response_modes_supported: ['query'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        revocation_endpoint_auth_methods_supported: ['none'],
        // Refresh tokens come with every connection, so offline_access is not a scope here.
        scopes_supported: [...supportedScopes],
        client_id_metadata_document_supported: clientMetadataEnabled(),
        authorization_response_iss_parameter_supported: true,
        service_documentation: connectPageOf(origin),
      };
    };
    const publicPaths = [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp',
      '/.well-known/oauth-authorization-server',
      '/.well-known/openid-configuration',
      '/oauth/register',
      '/oauth/token',
      '/oauth/revoke',
    ];
    for (const path of publicPaths)
      scope.options(
        path,
        path.startsWith('/.well-known/') ? discovery : preflight,
        async (_request, reply) => cors(reply).code(204).send(),
      );
    scope.get(publicPaths[0], discovery, protectedResource);
    scope.get(publicPaths[1], discovery, protectedResource);
    scope.get(publicPaths[2], discovery, authorizationServer);
    scope.get(publicPaths[3], discovery, authorizationServer);

    scope.post(
      '/oauth/register',
      { bodyLimit: 16 * 1024, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
      async (request, reply) => {
        cors(reply);
        if (!(await issuer())) return notFound(reply);
        let input: ReturnType<typeof registrationInput>;
        try {
          input = registrationInput(request.body);
        } catch (error) {
          if (error instanceof ClientError)
            return oauthError(reply, 400, error.code, error.message);
          throw error;
        }
        // Nothing is stored until a person approves the app: the ID carries the metadata.
        const issuedAt = Math.floor(Date.now() / 1000);
        const clientId = await issueClientId(db, input, issuedAt);
        if (!clientId)
          return oauthError(
            reply,
            400,
            'invalid_client_metadata',
            'The registration is too large: use fewer or shorter redirect URIs',
          );
        return reply
          .code(201)
          .header('Cache-Control', 'no-store')
          .send({
            client_id: clientId,
            client_id_issued_at: issuedAt,
            client_name: input.name,
            redirect_uris: input.redirectUris,
            grant_types: input.grantTypes,
            response_types: ['code'],
            token_endpoint_auth_method: 'none',
            ...(input.clientUri ? { client_uri: input.clientUri } : {}),
            ...(input.scope ? { scope: input.scope } : {}),
          });
      },
    );

    scope.post('/oauth/token', tokenRoute, async (request, reply) => {
      cors(reply);
      const origin = await issuer();
      if (!origin) return notFound(reply);
      const params = readParams(request.body);
      if (params === 'duplicate')
        return oauthError(reply, 400, 'invalid_request', 'A parameter was sent twice');
      if (!params) return oauthError(reply, 400, 'invalid_request', 'Send a form-encoded body');
      // Public clients only: a client that tries to authenticate is not one of ours.
      if (
        request.headers.authorization ||
        params.has('client_secret') ||
        params.has('client_assertion')
      )
        return oauthError(
          reply,
          401,
          'invalid_client',
          'Client authentication is not supported; use a public client',
        );
      const clientId = params.get('client_id');
      if (!clientId) return oauthError(reply, 400, 'invalid_request', 'client_id is required');
      const resource = acceptableResource(origin, params.get('resource'));
      if (!resource)
        return oauthError(
          reply,
          400,
          'invalid_target',
          `The resource must be ${resourceOf(origin)}`,
        );
      void cleanup(db).catch(() => {});
      try {
        const grantType = params.get('grant_type');
        let tokens;
        if (grantType === 'authorization_code') {
          const code = params.get('code'),
            verifier = params.get('code_verifier');
          if (!code || !verifier)
            return oauthError(reply, 400, 'invalid_request', 'code and code_verifier are required');
          tokens = await exchangeCode(db, {
            code,
            clientId,
            redirectUri: params.get('redirect_uri'),
            verifier,
            resource,
          });
        } else if (grantType === 'refresh_token') {
          const refreshToken = params.get('refresh_token');
          if (!refreshToken)
            return oauthError(reply, 400, 'invalid_request', 'refresh_token is required');
          // Unknown scopes are ignored; none known means the connection's own scope.
          const scope = parseScope(params.get('scope')) ?? undefined;
          tokens = await refreshGrant(db, { refreshToken, clientId, scope, resource });
        } else
          return oauthError(
            reply,
            400,
            grantType ? 'unsupported_grant_type' : 'invalid_request',
            'grant_type must be authorization_code or refresh_token',
          );
        return reply.header('Cache-Control', 'no-store').header('Pragma', 'no-cache').send(tokens);
      } catch (error) {
        if (error instanceof GrantError) return oauthError(reply, 400, error.code, error.message);
        throw error;
      }
    });

    scope.post('/oauth/revoke', revokeRoute, async (request, reply) => {
      cors(reply);
      if (!(await issuer())) return notFound(reply);
      const params = readParams(request.body);
      if (!params || params === 'duplicate')
        return oauthError(reply, 400, 'invalid_request', 'Send a form-encoded body');
      const token = params.get('token');
      if (!token) return oauthError(reply, 400, 'invalid_request', 'token is required');
      await revokeToken(db, token, params.get('client_id'));
      return reply.code(200).header('Cache-Control', 'no-store').send({});
    });
  });
}

function stripOk(result: { ok: false; error: string; message: string; redirectTo?: string }) {
  const { ok: _ok, ...rest } = result;
  return rest;
}
