/**
 * Authorization codes, grants and tokens.
 *
 * A grant is one approval: a user, a client, a scope and the resource. Every access and
 * refresh token belongs to one grant; revoking the grant ends all of them. Codes and tokens
 * are random strings stored only as SHA-256 hashes.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { makeStore, type Database } from '../db.ts';
import { installation } from '../installation.ts';
import { workspaceUser } from '../workspaces.ts';
import {
  accessLifetimeSeconds,
  codeLifetimeMs,
  refreshLifetimeMs,
  rotationGraceMs,
} from './config.ts';
import { redirectHost } from './clients.ts';

export type Scope = 'read' | 'write';
export const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const secret = (prefix: string) => `${prefix}${randomBytes(32).toString('base64url')}`;
export const accessTokenPattern = /^oat_[A-Za-z0-9_-]{43}$/;
const refreshTokenPattern = /^ort_[A-Za-z0-9_-]{43}$/;
const codePattern = /^oac_[A-Za-z0-9_-]{43}$/;

export class GrantError extends Error {
  constructor(
    public code: 'invalid_grant' | 'invalid_request' | 'invalid_scope' | 'invalid_target',
    message: string,
  ) {
    super(message);
  }
}

/** Constant-time comparison of two strings of possibly different length. */
export function sameSecret(a: string, b: string) {
  const x = createHash('sha256').update(a).digest();
  const y = createHash('sha256').update(b).digest();
  return timingSafeEqual(x, y) && a.length === b.length;
}

/** RFC 7636: verifier of 43–128 unreserved characters; challenge = BASE64URL(SHA256(verifier)). */
export function pkceMatches(verifier: string, challenge: string) {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  return sameSecret(createHash('sha256').update(verifier).digest('base64url'), challenge);
}

export async function createCode(
  db: Database,
  input: {
    clientId: string;
    clientName: string;
    clientUri?: string;
    redirectUri: string;
    codeChallenge: string;
    userId: string;
    workspaceId: string;
    scope: Scope;
    resource: string;
    offline: boolean;
  },
) {
  const code = secret('oac_');
  await db.query(
    `INSERT INTO oauth_codes(hash,client_id,redirect_uri,code_challenge,user_id,workspace_id,scope,
       resource,offline,client_name,client_uri,expires_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      hash(code),
      input.clientId,
      input.redirectUri,
      input.codeChallenge,
      input.userId,
      input.workspaceId,
      input.scope,
      input.resource,
      input.offline,
      input.clientName,
      input.clientUri ?? null,
      new Date(Date.now() + codeLifetimeMs).toISOString(),
    ],
  );
  await db.query('UPDATE oauth_clients SET last_used_at=NOW() WHERE id=$1', [input.clientId]);
  return code;
}

export interface TokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}
const scopeString = (scope: Scope, offline: boolean) =>
  `${scope === 'write' ? 'read write' : 'read'}${offline ? ' offline_access' : ''}`;

async function issuePair(tx: Database, grantId: string, scope: Scope, offline: boolean) {
  const access = secret('oat_'),
    refresh = secret('ort_');
  await tx.query(
    `INSERT INTO oauth_tokens(hash,grant_id,kind,scope,expires_at,created_at) VALUES
     ($1,$3,'access',$4,$5,NOW()), ($2,$3,'refresh',$4,$6,NOW())`,
    [
      hash(access),
      hash(refresh),
      grantId,
      scope,
      new Date(Date.now() + accessLifetimeSeconds * 1000).toISOString(),
      new Date(Date.now() + refreshLifetimeMs).toISOString(),
    ],
  );
  return {
    access_token: access,
    token_type: 'Bearer' as const,
    expires_in: accessLifetimeSeconds,
    refresh_token: refresh,
    scope: scopeString(scope, offline),
  };
}

export async function revokeGrant(db: Database, grantId: string) {
  await db.query('UPDATE oauth_grants SET revoked_at=NOW() WHERE id=$1 AND revoked_at IS NULL', [
    grantId,
  ]);
  await db.query('DELETE FROM oauth_tokens WHERE grant_id=$1', [grantId]);
}

/** Called when an account is disabled or removed. */
export async function revokeUserGrants(db: Database, userId: string) {
  const grants = await db.query<{ id: string }>(
    'UPDATE oauth_grants SET revoked_at=NOW() WHERE user_id=$1 AND revoked_at IS NULL RETURNING id',
    [userId],
  );
  for (const grant of grants.rows) await revokeGrant(db, grant.id);
  await db.query('DELETE FROM oauth_codes WHERE user_id=$1', [userId]);
}

/** The user must still belong to this installation and be enabled. */
async function activeUser(tx: Database, userId: string, workspaceId: string) {
  const s = makeStore(tx);
  const site = await installation(s);
  if (!site || site.workspaceId !== workspaceId) return null;
  const user = await workspaceUser(s, userId, workspaceId);
  return user && !user.disabledAt ? user : null;
}

/**
 * Exchange a code once. A second, otherwise valid use (same client, correct verifier)
 * revokes everything issued from it (OAuth 2.1 §4.1.3, §7.5.3). redirect_uri is optional,
 * as in OAuth 2.1, but must match when sent.
 */
export async function exchangeCode(
  db: Database,
  input: {
    code: string;
    clientId: string;
    redirectUri?: string;
    verifier: string;
    resource: string;
  },
): Promise<TokenResponse> {
  if (!codePattern.test(input.code)) throw new GrantError('invalid_grant', 'Unknown code');
  const outcome = await db.transaction(async (tx) => {
    const row = (
      await tx.query<{
        client_id: string;
        redirect_uri: string;
        code_challenge: string;
        user_id: string;
        workspace_id: string;
        scope: Scope;
        resource: string;
        offline: boolean;
        client_name: string;
        client_uri: string | null;
        expires_at: Date | string;
      }>('UPDATE oauth_codes SET used_at=NOW() WHERE hash=$1 AND used_at IS NULL RETURNING *', [
        hash(input.code),
      ])
    ).rows[0];
    if (!row) {
      const used = (
        await tx.query<{ grant_id: string | null; client_id: string; code_challenge: string }>(
          'SELECT grant_id,client_id,code_challenge FROM oauth_codes WHERE hash=$1',
          [hash(input.code)],
        )
      ).rows[0];
      if (
        used?.grant_id &&
        sameSecret(used.client_id, input.clientId) &&
        pkceMatches(input.verifier, used.code_challenge)
      )
        await revokeGrant(tx, used.grant_id);
      return { error: 'This code was already used or does not exist' };
    }
    if (new Date(row.expires_at).getTime() <= Date.now()) return { error: 'The code expired' };
    if (!sameSecret(row.client_id, input.clientId))
      return { error: 'The code was issued to another client' };
    if (input.redirectUri !== undefined && !sameSecret(row.redirect_uri, input.redirectUri))
      return { error: 'redirect_uri does not match the authorization request' };
    if (!pkceMatches(input.verifier, row.code_challenge))
      return { error: 'code_verifier does not match the code challenge' };
    if (row.resource !== input.resource)
      return { error: 'The resource does not match the authorization request' };
    if (!(await activeUser(tx, row.user_id, row.workspace_id)))
      return { error: 'The account is no longer available' };
    const grantId = randomUUID();
    await tx.query(
      `INSERT INTO oauth_grants(id,user_id,workspace_id,client_id,client_name,client_uri,
         redirect_host,scope,resource,offline,created_at,last_used_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW(),NOW())`,
      [
        grantId,
        row.user_id,
        row.workspace_id,
        row.client_id,
        row.client_name,
        row.client_uri,
        redirectHost(row.redirect_uri),
        row.scope,
        row.resource,
        row.offline,
      ],
    );
    await tx.query('UPDATE oauth_codes SET grant_id=$1 WHERE hash=$2', [grantId, hash(input.code)]);
    return { tokens: await issuePair(tx, grantId, row.scope, row.offline) };
  });
  if ('error' in outcome) throw new GrantError('invalid_grant', outcome.error!);
  return outcome.tokens;
}

/**
 * The new pair and the scope the rotating request asked for (null: none), encrypted with
 * a key only the holder of the old refresh token can derive.
 */
interface Successor {
  pair: TokenResponse;
  requested: Scope | null;
}
function sealSuccessor(oldRefresh: string, successor: Successor) {
  const key = Buffer.from(hkdfSync('sha256', oldRefresh, 'trestl-oauth', 'successor', 32));
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(successor)), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString('base64url')).join('.');
}
function openSuccessor(oldRefresh: string, sealed: string): Successor | null {
  try {
    const [iv, tag, data] = sealed.split('.').map((part) => Buffer.from(part, 'base64url'));
    const key = Buffer.from(hkdfSync('sha256', oldRefresh, 'trestl-oauth', 'successor', 32));
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const opened = JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).toString());
    return opened?.pair ? opened : null;
  } catch {
    return null;
  }
}

/**
 * Rotate a refresh token. Refreshes of one grant are serialised by locking the grant row.
 * A token rotated out less than ten seconds ago returns the same new pair (clients refresh
 * concurrently); after that, presenting it is treated as theft and revokes the grant.
 */
export async function refreshGrant(
  db: Database,
  input: { refreshToken: string; clientId: string; scope?: Scope; resource: string },
): Promise<TokenResponse> {
  if (!refreshTokenPattern.test(input.refreshToken))
    throw new GrantError('invalid_grant', 'Unknown refresh token');
  const outcome = await db.transaction(async (tx) => {
    const tokenHash = hash(input.refreshToken);
    const first = (
      await tx.query<{ grant_id: string }>(
        "SELECT grant_id FROM oauth_tokens WHERE hash=$1 AND kind='refresh'",
        [tokenHash],
      )
    ).rows[0];
    if (!first) return { error: 'Unknown refresh token' };
    const grant = (
      await tx.query<{
        id: string;
        user_id: string;
        workspace_id: string;
        client_id: string;
        scope: Scope;
        resource: string;
        offline: boolean;
        revoked_at: Date | string | null;
      }>('SELECT * FROM oauth_grants WHERE id=$1 FOR UPDATE', [first.grant_id])
    ).rows[0];
    if (!grant || grant.revoked_at) return { error: 'This connection was revoked' };
    const token = (
      await tx.query<{
        scope: Scope;
        expires_at: Date | string;
        rotated_at: Date | string | null;
        successor: string | null;
      }>('SELECT scope,expires_at,rotated_at,successor FROM oauth_tokens WHERE hash=$1', [
        tokenHash,
      ])
    ).rows[0];
    if (!token) return { error: 'Unknown refresh token' };
    if (!sameSecret(grant.client_id, input.clientId))
      return { error: 'The refresh token was issued to another client' };
    if (grant.resource !== input.resource)
      return { error: 'The resource does not match this connection' };
    if (input.scope === 'write' && grant.scope !== 'write')
      return { scopeError: 'The connection was approved for read access only' };
    if (token.rotated_at) {
      const within = Date.now() - new Date(token.rotated_at).getTime() <= rotationGraceMs;
      const replay =
        within && token.successor ? openSuccessor(input.refreshToken, token.successor) : null;
      const successorLive =
        replay &&
        (
          await tx.query(
            "SELECT 1 FROM oauth_tokens WHERE hash=$1 AND kind='refresh' AND rotated_at IS NULL",
            [hash(replay.pair.refresh_token)],
          )
        ).rows.length > 0;
      // The concurrent request must be the same request: a different scope gets nothing.
      if (replay && successorLive && replay.requested !== (input.scope ?? null))
        return { error: 'This refresh token was just rotated by a different request' };
      if (replay && successorLive) return { tokens: replay.pair };
      await revokeGrant(tx, grant.id);
      return { error: 'This refresh token was already used; the connection has been revoked' };
    }
    if (new Date(token.expires_at).getTime() <= Date.now())
      return { error: 'The refresh token expired' };
    if (!(await activeUser(tx, grant.user_id, grant.workspace_id))) {
      await revokeGrant(tx, grant.id);
      return { error: 'The account is no longer available' };
    }
    const pair = await issuePair(tx, grant.id, input.scope ?? grant.scope, grant.offline);
    // A narrowed access token keeps the grant's scope on its refresh token.
    if (input.scope && input.scope !== grant.scope)
      await tx.query('UPDATE oauth_tokens SET scope=$1 WHERE hash=$2', [
        grant.scope,
        hash(pair.refresh_token),
      ]);
    await tx.query('UPDATE oauth_tokens SET rotated_at=NOW(), successor=$1 WHERE hash=$2', [
      sealSuccessor(input.refreshToken, { pair, requested: input.scope ?? null }),
      tokenHash,
    ]);
    await tx.query('UPDATE oauth_grants SET last_used_at=NOW() WHERE id=$1', [grant.id]);
    return { tokens: pair };
  });
  if ('scopeError' in outcome) throw new GrantError('invalid_scope', outcome.scopeError!);
  if ('error' in outcome) throw new GrantError('invalid_grant', outcome.error!);
  return outcome.tokens;
}

/** RFC 7009: revoke the grant behind an access or refresh token; unknown tokens are ignored. */
export async function revokeToken(db: Database, token: string, clientId?: string) {
  if (typeof token !== 'string' || token.length > 200) return;
  const row = (
    await db.query<{ grant_id: string; client_id: string }>(
      `SELECT t.grant_id, g.client_id FROM oauth_tokens t JOIN oauth_grants g ON g.id=t.grant_id
       WHERE t.hash=$1`,
      [hash(token)],
    )
  ).rows[0];
  if (!row) return;
  if (clientId !== undefined && !sameSecret(row.client_id, clientId)) return;
  await db.transaction((tx) => revokeGrant(tx, row.grant_id));
}

export interface AccessTokenOwner {
  userId: string;
  workspaceId: string;
  scope: Scope;
  grantId: string;
}

/**
 * Look up an access token for a resource. Expired, revoked, other-resource and
 * other-installation tokens resolve to null. Updates last use at most once a minute.
 */
export async function resolveAccessToken(
  db: Database,
  token: string,
  resource: string,
): Promise<AccessTokenOwner | null> {
  if (!accessTokenPattern.test(token)) return null;
  const row = (
    await db.query<{
      scope: Scope;
      expires_at: Date | string;
      grant_id: string;
      user_id: string;
      workspace_id: string;
      resource: string;
      last_used_at: Date | string | null;
    }>(
      `SELECT t.scope, t.expires_at, t.grant_id, g.user_id, g.workspace_id, g.resource, g.last_used_at
       FROM oauth_tokens t JOIN oauth_grants g ON g.id=t.grant_id
       WHERE t.hash=$1 AND t.kind='access' AND g.revoked_at IS NULL`,
      [hash(token)],
    )
  ).rows[0];
  if (!row || new Date(row.expires_at).getTime() <= Date.now() || row.resource !== resource)
    return null;
  const site = await installation(makeStore(db));
  if (!site || site.workspaceId !== row.workspace_id) return null;
  if (!row.last_used_at || Date.now() - new Date(row.last_used_at).getTime() > 60_000)
    await db.query('UPDATE oauth_grants SET last_used_at=NOW() WHERE id=$1', [row.grant_id]);
  return {
    userId: row.user_id,
    workspaceId: row.workspace_id,
    scope: row.scope,
    grantId: row.grant_id,
  };
}

let lastCleanup = 0;
/** Remove expired codes and tokens, dead grants and abandoned registrations, at most once a minute. */
export async function cleanup(db: Database, force = false) {
  if (!force && Date.now() - lastCleanup < 60_000) return;
  lastCleanup = Date.now();
  await db.query("DELETE FROM oauth_codes WHERE expires_at < NOW() - INTERVAL '1 hour'");
  // Rotated refresh tokens stay until they expire: presenting one later is theft and must be recognised.
  await db.query('DELETE FROM oauth_tokens WHERE expires_at < NOW()');
  await db.query(
    `DELETE FROM oauth_grants g WHERE (g.revoked_at IS NOT NULL AND g.revoked_at < NOW() - INTERVAL '30 days')
       OR (g.revoked_at IS NULL AND NOT EXISTS (SELECT 1 FROM oauth_tokens t WHERE t.grant_id=g.id))`,
  );
  await db.query(
    `DELETE FROM oauth_clients c WHERE (c.last_used_at IS NULL AND c.created_at < NOW() - INTERVAL '24 hours')
       OR (c.last_used_at < NOW() - INTERVAL '90 days'
           AND NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.client_id=c.id AND g.revoked_at IS NULL))`,
  );
}
