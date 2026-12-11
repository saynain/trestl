/**
 * OAuth clients: redirect URI rules, dynamic registration (RFC 7591) and Client ID
 * Metadata Documents (a client_id that is an HTTPS URL the server fetches).
 */
import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import type { IncomingMessage } from 'node:http';
import type { Database } from '../db.ts';
import { clientMetadataEnabled, isPublicAddress, knownScopesOf, reachOf } from './config.ts';

export interface Client {
  id: string;
  name: string;
  uri?: string;
  redirectUris: string[];
  kind: 'registered' | 'metadata';
}

const loopbackHosts = ['127.0.0.1', 'localhost', '[::1]'];
const maxUriLength = 2000;

/**
 * A name people see on the consent page and in the connections list. Removes what can hide
 * or reorder text: control and format characters (Cc, Cf: bidirectional controls, zero-width
 * characters, the byte-order mark, soft hyphens, tag characters), the Hangul fillers and the
 * Braille blank; turns line and paragraph separators and other spaces into one space; and
 * keeps at most 80 characters.
 */
export function cleanName(value: unknown, fallback: string) {
  if (typeof value !== 'string') return fallback;
  const text = value
    .normalize('NFC')
    .replace(/[\p{Cf}\u115F\u1160\u3164\uFFA0\u2800]/gu, '')
    // Controls that are not white space (NUL, DEL, C1); tabs and newlines become spaces below.
    .replace(/[^\P{Cc}\s]/gu, '')
    .replace(/[\s\p{Zs}\p{Zl}\p{Zp}]+/gu, ' ')
    .trim();
  return Array.from(text).slice(0, 80).join('').trim() || fallback;
}

/**
 * Private-use schemes of MCP clients that are not in reverse-domain form. Short schemes are
 * otherwise refused, because many of them hand their target to a browser, another host or
 * a program (`microsoft-edge:`, `ms-word:`, `x-safari-https:`, `search-ms:`, `intent:`).
 */
export const namedAppSchemes = ['cursor', 'vscode', 'vscode-insiders'];

/**
 * Where a redirect URI returns: `web` (https, any host), `loopback` (http on this computer)
 * or `app` (a private-use scheme, RFC 8252 §7.1: an app on this computer).
 */
export type RedirectKind = 'web' | 'loopback' | 'app';

/**
 * The kind of a redirect URI a client may register, or null. Never a fragment, user
 * information, white space, control characters or a backslash (the URL parser would drop or
 * rewrite them, so what is stored would not be what is followed).
 *
 * An app scheme must be lowercase and either reverse-domain (contains a dot, as RFC 8252
 * §7.1 asks: `com.example.app:/callback`) or one of `namedAppSchemes`. That leaves out every
 * scheme a browser runs or loads (`javascript`, `data`, `vbscript`, `file`, `blob`, `about`,
 * `view-source`, `ws`, `wss`, `ftp`), plain `http` to another host, and the handoff schemes
 * above. After the scheme comes a path (`:/`), and nothing later may contain a colon, so the
 * address cannot carry a second scheme or a port.
 */
export function redirectKind(value: unknown): RedirectKind | null {
  if (typeof value !== 'string' || !value || value.length > maxUriLength) return null;
  if (/[\u0000- \u007F-\u009F\\#]/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password || url.hash) return null;
  if (url.protocol === 'https:') return url.hostname ? 'web' : null;
  if (url.protocol === 'http:') return loopbackHosts.includes(url.hostname) ? 'loopback' : null;
  const scheme = url.protocol.slice(0, -1);
  if (!/^[a-z][a-z0-9+.-]{0,62}$/.test(scheme) || !value.startsWith(`${scheme}:/`)) return null;
  if (!scheme.includes('.') && !namedAppSchemes.includes(scheme)) return null;
  if (!/^[\x21-\x7E]+$/.test(value) || value.slice(scheme.length + 1).includes(':')) return null;
  return 'app';
}

export function validRedirectUri(value: unknown): value is string {
  return redirectKind(value) !== null;
}

export const isLoopbackUri = (value: string) => redirectKind(value) === 'loopback';

/** Loopback and app redirects both return to the computer the browser runs on. */
export const isLocalUri = (value: string) => {
  const kind = redirectKind(value);
  return kind === 'loopback' || kind === 'app';
};

/**
 * Exact string match, except that a loopback http URI may use any port (RFC 8252 §7.3):
 * scheme, host, path and query must still be identical. App and web redirects match only
 * exactly.
 */
export function redirectMatches(registered: string[], requested: string) {
  if (!validRedirectUri(requested)) return false;
  if (registered.includes(requested)) return true;
  const asked = new URL(requested);
  if (!isLoopbackUri(requested)) return false;
  return registered.some((candidate) => {
    if (!validRedirectUri(candidate) || !isLoopbackUri(candidate)) return false;
    const known = new URL(candidate);
    return (
      known.hostname === asked.hostname &&
      known.pathname === asked.pathname &&
      known.search === asked.search
    );
  });
}

/**
 * Where a person is told the app returns: the host for web addresses, the host without its
 * port for loopback (the port changes per run), and the scheme with any host for an app
 * (`cursor://anysphere.cursor-mcp`, `com.example.app:`).
 */
export const redirectHost = (uri: string) => {
  const url = new URL(uri);
  const kind = redirectKind(uri);
  if (kind === 'loopback') return url.hostname;
  if (kind === 'app') return url.host ? `${url.protocol}//${url.host}` : url.protocol;
  return url.host;
};

/**
 * Keep the redirect URIs Trestl accepts, without duplicates. RFC 7591 §3.2.1 lets the server
 * replace requested metadata, so a registration that also lists addresses Trestl refuses
 * still works with the rest; the response says what was kept.
 */
export function acceptedRedirectUris(values: unknown[]) {
  return [...new Set(values.filter(validRedirectUri))];
}

const redirectRule =
  'Use https, http on 127.0.0.1, localhost or [::1], or an app scheme such as com.example.app:/callback, without a fragment';

export class ClientError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

const optionalUri = (value: unknown, field: string) => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > maxUriLength)
    throw new ClientError('invalid_client_metadata', `${field} must be a URL`);
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && reachOf(url.hostname) === 'loopback')
    )
      throw new Error();
  } catch {
    throw new ClientError('invalid_client_metadata', `${field} must be an https URL`);
  }
  return value;
};

/** Validate an RFC 7591 registration request. Public clients only. */
export function registrationInput(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new ClientError('invalid_client_metadata', 'Send the client metadata as a JSON object');
  const input = body as Record<string, unknown>;
  const listed = input.redirect_uris;
  if (!Array.isArray(listed) || listed.length < 1 || listed.length > 20)
    throw new ClientError('invalid_redirect_uri', 'redirect_uris must list 1 to 20 URIs');
  const uris = acceptedRedirectUris(listed);
  if (!uris.length)
    throw new ClientError('invalid_redirect_uri', `No redirect URI can be used. ${redirectRule}.`);
  if (uris.length > 10)
    throw new ClientError('invalid_redirect_uri', 'Register at most 10 redirect URIs');
  const method = input.token_endpoint_auth_method;
  if (method !== undefined && method !== 'none')
    throw new ClientError(
      'invalid_client_metadata',
      'Only public clients are supported: token_endpoint_auth_method must be "none"',
    );
  const grantTypes = input.grant_types ?? ['authorization_code', 'refresh_token'];
  if (
    !Array.isArray(grantTypes) ||
    !grantTypes.includes('authorization_code') ||
    grantTypes.some((g) => g !== 'authorization_code' && g !== 'refresh_token')
  )
    throw new ClientError(
      'invalid_client_metadata',
      'grant_types may contain only authorization_code and refresh_token',
    );
  const responseTypes = input.response_types ?? ['code'];
  if (!Array.isArray(responseTypes) || responseTypes.length !== 1 || responseTypes[0] !== 'code')
    throw new ClientError('invalid_client_metadata', 'response_types must be ["code"]');
  if (input.scope !== undefined && (typeof input.scope !== 'string' || input.scope.length > 200))
    throw new ClientError('invalid_client_metadata', 'scope must be a short string');
  // Scopes Trestl does not know (openid, offline_access, …) are dropped, never echoed.
  const scope = knownScopesOf(input.scope as string | undefined).join(' ');
  return {
    name: cleanName(input.client_name, 'Unnamed app'),
    redirectUris: uris,
    clientUri: optionalUri(input.client_uri, 'client_uri'),
    logoUri: optionalUri(input.logo_uri, 'logo_uri'),
    grantTypes: grantTypes as string[],
    scope: scope || undefined,
  };
}

/** A client_id that names a metadata document: https, a path, no fragment, credentials or dot segments. */
export function isMetadataClientId(clientId: string) {
  if (!clientId.startsWith('https://') || clientId.length > maxUriLength) return false;
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return false;
  }
  return (
    url.href === clientId &&
    url.pathname !== '/' &&
    !url.hash &&
    !url.username &&
    !url.password &&
    !/\/\.\.?(\/|$)/.test(url.pathname)
  );
}

export interface FetchOptions {
  /** Resolve a host name; tests replace it. */
  lookup?: (host: string) => Promise<{ address: string; family: number }[]>;
  /** Make the HTTPS request to one already-checked address; tests replace it. */
  request?: (
    url: URL,
    address: { address: string; family: number },
    signal: AbortSignal,
  ) => Promise<{
    status: number;
    headers: Record<string, string | string[] | undefined>;
    body: Buffer;
  }>;
  timeoutMs?: number;
  allowPrivate?: boolean;
}
export const maxDocumentBytes = 64 * 1024;

/** GET over HTTPS to a pinned address: no redirects, no proxies, stops reading at the size limit. */
function pinnedRequest(
  url: URL,
  address: { address: string; family: number },
  signal: AbortSignal,
): Promise<{ status: number; headers: IncomingMessage['headers']; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      url,
      {
        method: 'GET',
        headers: { accept: 'application/json', 'user-agent': 'Trestl-OAuth' },
        // Connect to the address that was checked, never a second DNS answer.
        lookup: (_host, options, done) => {
          if ((options as { all?: boolean }).all)
            (done as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [
              address,
            ]);
          else done(null, address.address, address.family);
        },
        signal,
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxDocumentBytes) {
            req.destroy(new Error('Client metadata document is too large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end();
  });
}

const defaultLookup = async (host: string) => dnsLookup(host, { all: true, verbatim: true });

/** Fetch and validate a Client ID Metadata Document. Throws ClientError('invalid_client'). */
export async function fetchMetadataDocument(clientId: string, options: FetchOptions = {}) {
  const fail = (message: string): never => {
    throw new ClientError('invalid_client', message);
  };
  if (!isMetadataClientId(clientId)) fail('The client ID is not a valid metadata document URL');
  const url = new URL(clientId);
  const allowPrivate =
    options.allowPrivate ?? process.env.OAUTH_ALLOW_PRIVATE_CLIENT_METADATA === 'true';
  if (url.port && url.port !== '443' && !allowPrivate)
    fail('Client metadata documents must be served on port 443');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 5000);
  try {
    const timeout = new Promise<never>((_, reject) =>
      controller.signal.addEventListener('abort', () =>
        reject(
          new ClientError('invalid_client', 'The client metadata document did not load in time'),
        ),
      ),
    );
    const addresses = await Promise.race([(options.lookup ?? defaultLookup)(host), timeout]);
    if (!addresses.length) fail('The client metadata host does not resolve');
    // Every answer must be public: an attacker controlling DNS may mix addresses.
    if (!allowPrivate && addresses.some((a) => !isPublicAddress(a.address)))
      fail('The client metadata host resolves to a private address');
    const response = await Promise.race([
      (options.request ?? pinnedRequest)(url, addresses[0], controller.signal),
      timeout,
    ]);
    if (response.status !== 200)
      fail(`The client metadata document answered ${response.status} (redirects are not followed)`);
    if (response.body.length > maxDocumentBytes) fail('Client metadata document is too large');
    let document: Record<string, unknown>;
    try {
      document = JSON.parse(response.body.toString('utf8'));
    } catch {
      return fail('The client metadata document is not JSON');
    }
    if (!document || typeof document !== 'object' || Array.isArray(document))
      fail('The client metadata document is not a JSON object');
    if (document.client_id !== clientId)
      fail('The client metadata document names a different client_id');
    for (const secret of ['client_secret', 'client_secret_expires_at'])
      if (secret in document) fail('A client metadata document must not contain a client secret');
    if (
      document.token_endpoint_auth_method !== undefined &&
      document.token_endpoint_auth_method !== 'none'
    )
      fail('Only public clients (token_endpoint_auth_method "none") are supported');
    const listed = document.redirect_uris;
    if (!Array.isArray(listed) || !listed.length || listed.length > 20)
      fail('The client metadata document must list 1 to 20 redirect_uris');
    // As with registration: keep the addresses Trestl accepts, refuse only when none is left.
    const uris = acceptedRedirectUris(listed as unknown[]);
    if (!uris.length) fail('The client metadata document has no redirect_uris Trestl can use');
    const grantTypes = document.grant_types,
      responseTypes = document.response_types;
    if (
      grantTypes !== undefined &&
      !(Array.isArray(grantTypes) && grantTypes.includes('authorization_code'))
    )
      fail('The client does not use the authorization code grant');
    if (
      responseTypes !== undefined &&
      !(Array.isArray(responseTypes) && responseTypes.includes('code'))
    )
      fail('The client does not use the code response type');
    const cacheControl = String(response.headers['cache-control'] ?? '');
    const maxAge = Number(/(?:^|,)\s*max-age=(\d+)/i.exec(cacheControl)?.[1] ?? 0) * 1000;
    const client: Client = {
      id: clientId,
      name: cleanName(document.client_name, url.hostname),
      uri:
        typeof document.client_uri === 'string'
          ? optionalUriOrUndefined(document.client_uri)
          : undefined,
      redirectUris: uris,
      kind: 'metadata',
    };
    return { client, cacheMs: Math.min(Math.max(maxAge, 5 * 60_000), 24 * 3600_000) };
  } catch (error) {
    if (error instanceof ClientError) throw error;
    throw new ClientError('invalid_client', 'The client metadata document could not be loaded');
  } finally {
    clearTimeout(timer);
  }
}

function optionalUriOrUndefined(value: string) {
  try {
    return optionalUri(value, 'client_uri');
  } catch {
    return undefined;
  }
}

// ---- Self-contained client IDs (dynamic registration) --------------------------------------
//
// Registration stores nothing: the client_id carries the validated metadata, the time it
// was issued and a version, authenticated with an HMAC. A row in oauth_clients is written
// only when a signed-in person approves the app (storeApprovedClient), so grants and the
// connections list keep a stable record and anonymous registrations cannot fill storage.

const signedPrefix = 'tc1.';
/** Longer IDs are refused before any decoding or MAC work. */
export const maxClientIdLength = 4096;
/** An ID nobody approved is accepted this long, like the unused registrations it replaces. */
export const unapprovedClientLifetimeMs = 24 * 3600_000;
const keyEntity = 'oauth-client-id-key';

/**
 * The MAC key: HKDF over a random per-installation key kept in the database, salted with
 * APP_SECRET when one is configured, with a label used for nothing else.
 */
async function clientIdKey(db: Database) {
  const read = async () =>
    (
      await db.query<{ data: { secret: string } }>(
        "SELECT data FROM entities WHERE collection='system' AND id=$1",
        [keyEntity],
      )
    ).rows[0]?.data.secret;
  let secret = await read();
  if (!secret) {
    await db.query(
      "INSERT INTO entities(collection,id,data) VALUES('system',$1,$2::jsonb) ON CONFLICT DO NOTHING",
      [keyEntity, JSON.stringify({ id: keyEntity, secret: randomBytes(32).toString('base64url') })],
    );
    secret = await read();
  }
  const appSecret = process.env.APP_SECRET ?? '';
  return Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(secret!, 'base64url'),
      appSecret.length >= 32 ? appSecret : '',
      'trestl oauth client_id v1',
      32,
    ),
  );
}
const mac = (key: Buffer, body: string) => createHmac('sha256', key).update(body).digest();

interface ClientClaims {
  v: 1;
  iat: number;
  /** Makes every registration a distinct client, even with identical metadata. */
  j: string;
  n: string;
  r: string[];
  u?: string;
}

/** Issue a client_id for validated registration metadata, or null when it would be too long. */
export async function issueClientId(
  db: Database,
  input: { name: string; redirectUris: string[]; clientUri?: string },
  issuedAt: number,
) {
  const claims: ClientClaims = {
    v: 1,
    iat: issuedAt,
    j: randomBytes(9).toString('base64url'),
    n: input.name,
    r: input.redirectUris,
    ...(input.clientUri ? { u: input.clientUri } : {}),
  };
  const body = signedPrefix + Buffer.from(JSON.stringify(claims)).toString('base64url');
  const id = `${body}.${mac(await clientIdKey(db), body).toString('base64url')}`;
  return id.length <= maxClientIdLength ? id : null;
}

/** The client a self-contained ID describes, or null when it is forged, altered, expired or malformed. */
export async function openClientId(db: Database, clientId: string): Promise<Client | null> {
  if (clientId.length > maxClientIdLength || !clientId.startsWith(signedPrefix)) return null;
  const parts = clientId.split('.');
  if (parts.length !== 3 || !/^[A-Za-z0-9_-]+$/.test(parts[1] + parts[2])) return null;
  const given = Buffer.from(parts[2], 'base64url');
  const expected = mac(await clientIdKey(db), `${parts[0]}.${parts[1]}`);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let claims: ClientClaims;
  try {
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const now = Date.now();
  if (
    !claims ||
    claims.v !== 1 ||
    !Number.isInteger(claims.iat) ||
    claims.iat * 1000 > now + 60_000 ||
    claims.iat * 1000 + unapprovedClientLifetimeMs <= now ||
    typeof claims.n !== 'string' ||
    !Array.isArray(claims.r) ||
    claims.r.length < 1 ||
    claims.r.length > 10 ||
    !claims.r.every(validRedirectUri)
  )
    return null;
  const uri = typeof claims.u === 'string' ? optionalUriOrUndefined(claims.u) : undefined;
  return {
    id: clientId,
    name: cleanName(claims.n, 'Unnamed app'),
    ...(uri ? { uri } : {}),
    redirectUris: claims.r,
    kind: 'registered',
  };
}

/** Keep a record of a self-registered client once a person approves it. */
export async function storeApprovedClient(db: Database, client: Client) {
  if (client.kind !== 'registered') return;
  await db.query(
    `INSERT INTO oauth_clients(id,name,client_uri,redirect_uris,grant_types,created_at)
     VALUES($1,$2,$3,$4,$5,NOW()) ON CONFLICT(id) DO NOTHING`,
    [
      client.id,
      client.name,
      client.uri ?? null,
      JSON.stringify(client.redirectUris),
      JSON.stringify(['authorization_code', 'refresh_token']),
    ],
  );
}

/** Resolves client IDs to clients; metadata documents are cached in memory. */
export function clientResolver(db: Database, fetchOptions: () => FetchOptions) {
  const cache = new Map<string, { client: Client; until: number }>();
  return async function resolveClient(clientId: string): Promise<Client> {
    if (typeof clientId !== 'string' || !clientId || clientId.length > maxClientIdLength)
      throw new ClientError('invalid_client', 'Unknown client');
    if (clientId.startsWith('https://')) {
      // Turned off: refuse before any cache lookup or outbound request.
      if (!clientMetadataEnabled())
        throw new ClientError(
          'invalid_client',
          'This app identified itself by a web address, which this Trestl server is set up not to look up. Remove Trestl in the app and add it again so the app registers itself.',
        );
      const cached = cache.get(clientId);
      if (cached && cached.until > Date.now()) return cached.client;
      const { client, cacheMs } = await fetchMetadataDocument(clientId, fetchOptions());
      if (cache.size >= 500) cache.delete(cache.keys().next().value!);
      cache.set(clientId, { client, until: Date.now() + cacheMs });
      return client;
    }
    const row = (
      await db.query<{
        id: string;
        name: string;
        client_uri: string | null;
        redirect_uris: string[];
      }>('SELECT id,name,client_uri,redirect_uris FROM oauth_clients WHERE id=$1', [clientId])
    ).rows[0];
    if (!row) {
      // Not approved yet: a self-contained ID from /oauth/register.
      const signed = await openClientId(db, clientId);
      if (!signed) throw new ClientError('invalid_client', 'Unknown or expired client');
      return signed;
    }
    return {
      id: row.id,
      name: row.name,
      ...(row.client_uri ? { uri: row.client_uri } : {}),
      redirectUris: row.redirect_uris,
      kind: 'registered',
    };
  };
}
