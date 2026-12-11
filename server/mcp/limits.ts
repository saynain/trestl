/**
 * Request limits for the MCP endpoint, which the app-wide limit of 300 a minute per
 * address does not cover: agents make bursts of calls, and many people may share one
 * address behind a proxy.
 *
 * - Authenticated requests are counted per connection (OAuth grant or API token), not per
 *   address, so one busy agent cannot use up the budget of others behind the same proxy.
 * - Requests that fail authentication are counted per address and limited strictly.
 *   Once an address is over that limit, only tokens that authenticated recently are still
 *   looked up; anything else is refused before the database is asked, or the body read.
 *
 * Fixed one-minute windows, in memory, per server process (like @fastify/rate-limit's
 * default store).
 */
import { createHash } from 'node:crypto';

export const mcpLimits = {
  /** Authenticated requests per connection per minute. */
  authenticated: 600,
  /** Requests that fail authentication per address per minute. */
  unauthenticated: 30,
  windowMs: 60_000,
  /** The JSON-RPC body: a 100,000-character description in a non-Latin script is about 300 KB. */
  bodyBytes: 512 * 1024,
};

const tokenKey = (bearer: string) => createHash('sha256').update(bearer).digest('hex');

export function mcpLimiter(limits = mcpLimits, now: () => number = Date.now) {
  let windowStart = now();
  let failures = new Map<string, number>();
  let used = new Map<string, number>();
  /** Token hashes that authenticated in this or the previous window. */
  let known = new Set<string>();
  let previouslyKnown = new Set<string>();
  const roll = () => {
    const time = now();
    if (time - windowStart < limits.windowMs) return;
    windowStart = time - ((time - windowStart) % limits.windowMs);
    failures = new Map();
    used = new Map();
    previouslyKnown = known;
    known = new Set();
  };
  const retryAfter = () => Math.max(1, Math.ceil((windowStart + limits.windowMs - now()) / 1000));
  return {
    /**
     * Before anything else (no body, no database): refuse an address that is over its
     * failure budget, unless the request carries a token that authenticated recently.
     */
    admit(address: string, bearer: string | null): { retryAfter: number } | null {
      roll();
      if ((failures.get(address) ?? 0) < limits.unauthenticated) return null;
      if (bearer) {
        const key = tokenKey(bearer);
        if (known.has(key) || previouslyKnown.has(key)) return null;
      }
      return { retryAfter: retryAfter() };
    },
    /** A request failed authentication. */
    failed(address: string) {
      roll();
      failures.set(address, (failures.get(address) ?? 0) + 1);
    },
    /**
     * A request authenticated with `bearer`; counted per OAuth grant (which outlives its
     * access tokens) or per API token. Non-null when over the limit.
     */
    authenticated(bearer: string, grantId?: string): { retryAfter: number } | null {
      roll();
      const key = tokenKey(bearer);
      known.add(key);
      const connection = grantId ? `grant:${grantId}` : `token:${key}`;
      const count = (used.get(connection) ?? 0) + 1;
      used.set(connection, count);
      return count > limits.authenticated ? { retryAfter: retryAfter() } : null;
    },
  };
}
