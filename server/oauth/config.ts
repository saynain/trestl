/**
 * Where OAuth lives: the installation's configured public origin, never the Host header.
 *
 * The issuer is `<origin>` and the one protected resource is `<origin>/mcp`. Without a
 * configured origin, on the desktop app, or on a public host over plain HTTP, OAuth is off.
 */
import { BlockList, isIP } from 'node:net';
import type { Store } from '../db.ts';
import { authSettings } from '../auth-settings.ts';

export { connectionDays, connectionLifetimeMs } from './lifetime.ts';

export const accessLifetimeSeconds = 3600;
/** An unused refresh token lapses after this; the connection's own end comes first by default. */
export const refreshLifetimeMs = 60 * 86400_000;
export const codeLifetimeMs = 60_000;
/** A rotated-out refresh token still returns the same new pair for this long. */
export const rotationGraceMs = 10_000;

export type Reach = 'public' | 'private' | 'loopback';

const loopback = new BlockList();
loopback.addSubnet('127.0.0.0', 8, 'ipv4');
loopback.addAddress('::1', 'ipv6');

/**
 * Addresses a server must never be asked to contact on a client's behalf: every entry of
 * the IANA IPv4 and IPv6 Special-Purpose Address Registries (checked December 2026), even
 * the few marked globally reachable, plus multicast and the deprecated site-local range.
 * Prefixes that embed an IPv4 address (mapped, compatible, translated, NAT64, 6to4,
 * Teredo) are refused whole, whatever the embedded address.
 */
const nonPublic = { ipv4: new BlockList(), ipv6: new BlockList() };
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.31.196.0', 24],
  ['192.52.193.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['192.175.48.0', 24],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  nonPublic.ipv4.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [
  ['::', 96], // unspecified, loopback and IPv4-compatible (::a.b.c.d)
  ['::ffff:0:0', 96], // IPv4-mapped
  ['::ffff:0:0:0', 96], // IPv4-translated
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['100:0:0:1::', 64],
  ['2001::', 23], // includes Teredo 2001::/32
  ['2001:db8::', 32],
  ['2002::', 16],
  ['2620:4f:8000::', 48],
  ['3fff::', 20],
  ['5f00::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const)
  nonPublic.ipv6.addSubnet(net, bits, 'ipv6');

const family = (address: string) => (isIP(address) === 6 ? 'ipv6' : 'ipv4');

/** True only for globally routable unicast addresses; zone IDs (fe80::1%en0) are refused. */
export function isPublicAddress(address: string) {
  if (!isIP(address) || address.includes('%')) return false;
  // Separate lists: a BlockList with IPv6 rules would also match IPv4 addresses as mapped.
  try {
    return !nonPublic[family(address)].check(address, family(address));
  } catch {
    return false;
  }
}

/** How far a host name or address can be reached from: used for the Connect page and HTTPS policy. */
export function reachOf(hostname: string): Reach {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost')) return 'loopback';
  if (isIP(host)) {
    if (loopback.check(host, family(host))) return 'loopback';
    return isPublicAddress(host) ? 'public' : 'private';
  }
  if (
    !host.includes('.') ||
    ['.local', '.internal', '.lan', '.home.arpa'].some((suffix) => host.endsWith(suffix))
  )
    return 'private';
  return 'public';
}

/** The configured public origin, from authentication settings or APP_ORIGIN, or null. */
export async function configuredOrigin(store: Store): Promise<string | null> {
  const value = (await authSettings(store))?.origin || process.env.APP_ORIGIN || '';
  if (!value) return null;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** OAuth needs an origin, and refuses plain HTTP on a public host (tokens would cross the internet). */
export function oauthAllowed(origin: string | null, desktop: boolean): origin is string {
  if (desktop || !origin) return false;
  const url = new URL(origin);
  return url.protocol === 'https:' || reachOf(url.hostname) !== 'public';
}

/** The scopes Trestl grants. `write` includes `read`. */
export const supportedScopes = ['read', 'write'] as const;

/**
 * The known scopes in a space-separated scope string, in order, without duplicates. Anything
 * else (`openid`, `profile`, `email`, `offline_access`, free text) is dropped, never granted
 * or echoed (RFC 6749 §3.3 lets the server grant less than asked and say so).
 */
export function knownScopesOf(value: string | undefined | null) {
  const parts = (value ?? '').split(' ');
  return supportedScopes.filter((scope) => parts.includes(scope));
}

/**
 * `OAUTH_CLIENT_METADATA=off`: never fetch client metadata documents, for servers without
 * outbound internet. Apps then register (RFC 7591) instead. On by default.
 */
export const clientMetadataEnabled = () =>
  (process.env.OAUTH_CLIENT_METADATA ?? '').trim().toLowerCase() !== 'off';

export const resourceOf = (origin: string) => `${origin}/mcp`;

/** The installation's own Connect page: the documentation both metadata documents link to. */
export const connectPageOf = (origin: string) => `${origin}/#/connect`;

/** The protected resource metadata document for `resourceOf(origin)` (RFC 9728 §3.1). */
export const resourceMetadataOf = (origin: string) =>
  `${origin}/.well-known/oauth-protected-resource/mcp`;

/**
 * The issuer origin when OAuth is on, else null. The one decision behind the metadata
 * routes, the MCP 401 challenge and `GET /api/v1/mcp/info`, so they cannot disagree.
 */
export async function oauthOrigin(store: Store, desktop: boolean) {
  const origin = await configuredOrigin(store);
  return oauthAllowed(origin, desktop) ? origin : null;
}
