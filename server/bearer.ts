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

export type BearerScope = 'read' | 'write' | 'admin';
export interface Bearer {
  userId: string;
  scope: BearerScope;
  kind: 'api' | 'oauth';
  /** The OAuth grant the access token belongs to (kind `oauth` only). */
  grantId?: string;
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
    await context.db.query<{ user_id: string; scope: string; workspace_id: string }>(
      'SELECT user_id,scope,workspace_id FROM tokens WHERE hash=$1',
      [hash(bearer)],
    )
  ).rows[0];
  if (token)
    return token.workspace_id === site.workspaceId
      ? { userId: token.user_id, scope: token.scope as BearerScope, kind: 'api' }
      : null;
  // OAuth access tokens: valid only for this installation's own resource, never `admin`.
  if (!accessTokenPattern.test(bearer)) return null;
  const origin = await configuredOrigin(context.store);
  if (!oauthAllowed(origin, false)) return null;
  const owner = await resolveAccessToken(context.db, bearer, resourceOf(origin));
  return (
    owner && { userId: owner.userId, scope: owner.scope, kind: 'oauth', grantId: owner.grantId }
  );
}
