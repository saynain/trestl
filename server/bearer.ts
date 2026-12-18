/**
 * Resolves the bearer token on a request to the Trestl user it acts for.
 *
 * Used by the `/api` guard in app.ts and by the MCP endpoint, which authenticates by
 * itself. Personal API tokens (`kind: 'api'`) are stored as SHA-256 hashes in the
 * `tokens` table and are valid only for the installation's own workspace.
 */
import { createHash } from 'node:crypto';
import type { Database, Store } from './db.ts';
import { installation } from './installation.ts';
import { configuredOrigin, oauthAllowed, resourceOf } from './oauth/config.ts';
import { accessTokenPattern, resolveAccessToken } from './oauth/grants.ts';

type BearerScope = 'read' | 'write' | 'admin';
export interface Bearer {
  userId: string;
  scope: BearerScope;
  kind: 'api' | 'oauth';
  /** The OAuth grant the access token belongs to (kind `oauth` only). */
  grantId?: string;
  clientKind?: 'registered' | 'metadata';
  /** The personal API token's row (kind `api` only). */
  tokenId?: string;
  /** The token's name, or the app's name for an OAuth grant. Recorded with changes. */
  name?: string;
}

/** What a connection is, as `get_current_user` reports it. Never a secret. */
export type Connection =
  | {
      kind: 'app';
      /** The name the app registered with. */
      name: string;
      /** The first 8 characters of the connection's ID, as the connections list shows it. */
      id: string;
      scope: 'read' | 'write';
      /** When the connection ends and the app must sign in again, ISO 8601. */
      expiresAt: string;
    }
  | { kind: 'token'; name: string; scope: BearerScope };

/** Describes the connection a resolved bearer token belongs to, or null if it is gone. */
export async function describeConnection(db: Database, bearer: Bearer): Promise<Connection | null> {
  if (bearer.kind === 'oauth' && bearer.grantId) {
    const grant = (
      await db.query<{
        client_name: string;
        scope: 'read' | 'write';
        expires_at: Date | string;
      }>('SELECT client_name,scope,expires_at FROM oauth_grants WHERE id=$1', [bearer.grantId])
    ).rows[0];
    return grant
      ? {
          kind: 'app',
          name: grant.client_name,
          id: bearer.grantId.slice(0, 8),
          scope: grant.scope,
          expiresAt: new Date(grant.expires_at).toISOString(),
        }
      : null;
  }
  if (bearer.kind === 'api' && bearer.tokenId) {
    const token = (
      await db.query<{ name: string; scope: BearerScope }>(
        'SELECT name,scope FROM tokens WHERE id=$1',
        [bearer.tokenId],
      )
    ).rows[0];
    return token ? { kind: 'token', name: token.name, scope: token.scope } : null;
  }
  return null;
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

/** The token in an `Authorization: Bearer <token>` header, or null. */
export function bearerToken(request: { headers: { authorization?: string } }) {
  return request.headers.authorization?.match(/^Bearer (.+)$/i)?.[1] ?? null;
}

/**
 * The user and scope a bearer token grants, or null when the request carries no
 * bearer token or the token is unknown, revoked or belongs to another installation.
 * It does not check whether the user is disabled; callers load the user and do that.
 */
export async function resolveBearer(
  context: { db: Database; store: Store },
  request: { headers: { authorization?: string } },
): Promise<Bearer | null> {
  const bearer = bearerToken(request);
  if (!bearer) return null;
  const site = await installation(context.store);
  if (!site) return null;
  const token = (
    await context.db.query<{
      id: string;
      user_id: string;
      name: string;
      scope: string;
      workspace_id: string;
    }>('SELECT id,user_id,name,scope,workspace_id FROM tokens WHERE hash=$1', [hash(bearer)])
  ).rows[0];
  if (token)
    return token.workspace_id === site.workspaceId
      ? {
          userId: token.user_id,
          scope: token.scope as BearerScope,
          kind: 'api',
          tokenId: token.id,
          name: token.name,
        }
      : null;
  // OAuth access tokens: valid only for this installation's own resource, never `admin`.
  if (!accessTokenPattern.test(bearer)) return null;
  const origin = await configuredOrigin(context.store);
  if (!oauthAllowed(origin, false)) return null;
  const owner = await resolveAccessToken(context.db, bearer, resourceOf(origin));
  return (
    owner && {
      userId: owner.userId,
      scope: owner.scope,
      kind: 'oauth',
      grantId: owner.grantId,
      clientKind: owner.clientKind,
      name: owner.clientName,
    }
  );
}
