import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from './context.ts';
import type { GitConnection } from './git-connections.ts';
import { encryptToken, decryptToken, readJson } from './integration-provider.ts';
import { makeStore } from './db.ts';
import { workspaceOf } from './workspaces.ts';
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const secret = () => process.env.APP_SECRET ?? '';
const providers = ['gitea', 'gitlab'] as const;
type Provider = (typeof providers)[number];

function config(provider: Provider) {
  const prefix = provider.toUpperCase() + '_OAUTH_';
  const clientId = process.env[prefix + 'CLIENT_ID'],
    clientSecret = process.env[prefix + 'CLIENT_SECRET'];
  if (!clientId || !clientSecret || secret().length < 32) return;
  try {
    const origin = new URL(process.env.APP_ORIGIN ?? '');
    const server = new URL(
      process.env[prefix + 'URL'] || (provider === 'gitlab' ? 'https://gitlab.com' : ''),
    );
    if (
      [origin, server].some(
        (u) =>
          u.username ||
          u.password ||
          u.search ||
          u.hash ||
          (u.protocol !== 'https:' &&
            !(u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))),
      ) ||
      origin.pathname !== '/'
    )
      return;
    const baseUrl = server.href.replace(/\/+$/, '');
    const tea = provider === 'gitea';
    return {
      provider,
      clientId,
      clientSecret,
      baseUrl,
      origin: origin.origin,
      root: baseUrl + (tea ? '/login/oauth' : '/oauth'),
      scope: tea ? 'read:user read:repository write:issue' : 'api',
      redirect: origin.origin + '/api/v1/git/oauth/callback',
    };
  } catch {
    return;
  }
}
type Config = NonNullable<ReturnType<typeof config>>;
async function exchange(c: Config, grant: Record<string, string>, id: string, now: string) {
  const tokenPath = c.provider === 'gitea' ? '/access_token' : '/token';
  const response = await fetch(c.root + tokenPath, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: { Accept: 'application/json' },
    body: new URLSearchParams({
      client_id: c.clientId,
      client_secret: c.clientSecret,
      redirect_uri: c.redirect,
      ...grant,
    }),
  });
  if (!response.ok) throw new Error('Authorization failed.');
  const parsed = z
    .object({
      access_token: z.string().min(1).max(8192),
      refresh_token: z.string().min(1).max(8192),
      expires_in: z.number().positive(),
    })
    .parse(await readJson(response));
  return {
    encryptedToken: encryptToken(parsed.access_token, secret(), id),
    encryptedRefreshToken: encryptToken(parsed.refresh_token, secret(), id + ':refresh'),
    expiresAt: Date.parse(now) + parsed.expires_in * 1000,
  };
}
export async function oauthCredential(ctx: AppContext, original: GitConnection) {
  return ctx.db.transaction(async (db) => {
    const s = makeStore(db);
    const connection = (
      await db.query<{ data: GitConnection }>(
        "SELECT data FROM entities WHERE collection='gitConnections' AND id=$1 FOR UPDATE",
        [original.id],
      )
    ).rows[0]?.data;
    const auth = connection?.oauth,
      c = auth && config(auth.provider);
    if (
      !connection ||
      !auth ||
      !c ||
      c.clientId !== auth.clientId ||
      c.baseUrl !== connection.baseUrl ||
      connection.userId !== original.userId
    )
      ctx.fail(403, 'Reconnect this Git account.');
    if (auth.expiresAt < Date.parse(ctx.now()) + 60000) {
      try {
        const { encryptedToken, ...renewed } = await exchange(
          c,
          {
            grant_type: 'refresh_token',
            refresh_token: decryptToken(
              auth.encryptedRefreshToken,
              secret(),
              connection.id + ':refresh',
            ),
          },
          connection.id,
          ctx.now(),
        );
        connection.encryptedToken = encryptedToken;
        connection.oauth = { ...auth, ...renewed };
        connection.updatedAt = ctx.now();
        await s.put('gitConnections', connection);
      } catch {
        ctx.fail(502, 'Provider authorization expired. Reconnect this Git account.');
      }
    }
    return { connection, token: decryptToken(connection.encryptedToken, secret(), connection.id) };
  });
}
interface State {
  id: string;
  user: string;
  workspace: string;
  projectId: string;
  session: string;
  verifier: string;
  provider: Provider;
  client: string;
  expires: number;
}
export function registerGitOAuth(app: FastifyInstance, ctx: AppContext) {
  const browser = (request: FastifyRequest) => {
    const user = ctx.requireUser(request);
    if (request.tokenScope || !request.cookies?.trestl_session)
      ctx.fail(403, 'Connect from a signed-in browser.');
    return user;
  };
  app.get('/api/v1/git/oauth', async (request) => {
    ctx.requireUser(request);
    if (request.tokenScope || !request.cookies?.trestl_session) return [];
    return providers.filter((provider) => config(provider));
  });
  app.post('/api/v1/git/oauth/authorize', async (request) => {
    const user = browser(request);
    const { provider, projectId } = z
      .object({ provider: z.enum(providers), projectId: z.uuid() })
      .parse(request.body);
    const c = config(provider);
    if (!c) ctx.fail(503, 'Configure this OAuth provider first.');
    if (!(await ctx.canProject(user, projectId))) ctx.fail(404, 'Project not found.');
    const state = randomBytes(32).toString('base64url'),
      verifier = randomBytes(32).toString('base64url');
    const id = digest(state),
      session = digest(request.cookies.trestl_session!);
    await ctx.db.query(
      "DELETE FROM entities WHERE collection='gitOAuthStates' AND ((data->>'expires')::bigint<=$1 OR data->>'session'=$2)",
      [Date.parse(ctx.now()), session],
    );
    await ctx.store.put<State>('gitOAuthStates', {
      id,
      user: user.id,
      workspace: workspaceOf(user),
      projectId,
      session,
      verifier: encryptToken(verifier, secret(), id),
      provider,
      client: digest(c.clientId + c.baseUrl),
      expires: Date.parse(ctx.now()) + 600000,
    });
    const params = new URLSearchParams({
      client_id: c.clientId,
      redirect_uri: c.redirect,
      response_type: 'code',
      scope: c.scope,
      state,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    return { authorizationUrl: c.root + '/authorize?' + params };
  });
  app.get('/api/v1/git/oauth/callback', async (request, reply) => {
    const user = browser(request);
    reply.header('Referrer-Policy', 'no-referrer');
    const { state, code } = z
      .object({ state: z.string().regex(/^[\w-]{43}$/), code: z.string().max(2048).optional() })
      .parse(request.query);
    const session = digest(request.cookies.trestl_session!);
    const saved = (
      await ctx.db.query<{ data: State }>(
        "DELETE FROM entities WHERE collection='gitOAuthStates' AND id=$1 AND data->>'session'=$2 AND data->>'user'=$3 AND data->>'workspace'=$4 RETURNING data",
        [digest(state), session, user.id, workspaceOf(user)],
      )
    ).rows[0]?.data;
    const c = saved && config(saved.provider);
    if (
      !saved ||
      !c ||
      saved.expires <= Date.parse(ctx.now()) ||
      saved.client !== digest(c.clientId + c.baseUrl)
    )
      ctx.fail(400, 'Invalid or expired authorization.');
    const destination = c.origin + '/#/project/' + saved.projectId + '?tab=resources&git=';
    try {
      if (!code) throw new Error();
      const grant = {
        grant_type: 'authorization_code',
        code,
        code_verifier: decryptToken(saved.verifier, secret(), saved.id),
      };
      const secured = await exchange(c, grant, saved.id, ctx.now());
      const access = decryptToken(secured.encryptedToken, secret(), saved.id);
      const response = await fetch(
        c.baseUrl + (c.provider === 'gitea' ? '/api/v1/user' : '/api/v4/user'),
        {
          redirect: 'error',
          signal: AbortSignal.timeout(15000),
          headers: { Authorization: 'Bearer ' + access },
        },
      );
      if (!response.ok) throw new Error();
      const profile = z
        .object({
          id: z.number().int().positive(),
          login: z.string().optional(),
          username: z.string().optional(),
        })
        .parse(await readJson(response));
      const login = profile.login || profile.username;
      if (!login) throw new Error();
      const id =
        c.provider +
        ':' +
        digest(JSON.stringify([workspaceOf(user), user.id, c.baseUrl, profile.id]));
      await ctx.db.transaction(async (db) => {
        const s = makeStore(db);
        await db.query(
          "SELECT id FROM entities WHERE collection='system' AND id='mutation-lock' FOR UPDATE",
        );
        if (
          !(
            await db.query(
              'SELECT user_id FROM sessions WHERE hash=$1 AND user_id=$2 AND expires_at>NOW()',
              [session, user.id],
            )
          ).rows.length ||
          !(await ctx.canProject(user, saved.projectId, s))
        )
          throw new Error();
        const old = await s.get<GitConnection>('gitConnections', id);
        await s.put<GitConnection>('gitConnections', {
          id,
          userId: user.id,
          workspaceId: workspaceOf(user),
          name: login + ' · ' + new URL(c.baseUrl).host,
          provider: c.provider,
          baseUrl: c.baseUrl,
          createdAt: old?.createdAt ?? ctx.now(),
          updatedAt: ctx.now(),
          encryptedToken: encryptToken(access, secret(), id),
          oauth: {
            provider: c.provider,
            login,
            accountId: profile.id,
            clientId: c.clientId,
            expiresAt: secured.expiresAt,
            encryptedRefreshToken: encryptToken(
              decryptToken(secured.encryptedRefreshToken, secret(), saved.id + ':refresh'),
              secret(),
              id + ':refresh',
            ),
          },
        });
      });
      return reply.redirect(destination + encodeURIComponent(id), 303);
    } catch {
      return reply.redirect(destination + 'failed', 303);
    }
  });
}
