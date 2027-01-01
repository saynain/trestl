import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';

/**
 * Proof that this service is the desktop app the CLI expects, before the CLI sends it a
 * token: HMAC(key, "<port>:<nonce>"), with a key derived from the data folder's app-secret
 * (readable only by the person who runs the app). A process that took over a stale port
 * cannot answer; the port in the proof stops a relay to the real app on another port.
 * cli/desktop.ts computes the same value.
 */
export function desktopIdentityProof(appSecret: string, port: number, nonce: string) {
  const key = Buffer.from(hkdfSync('sha256', appSecret, '', 'trestl desktop identity v1', 32));
  return createHmac('sha256', key).update(`${port}:${nonce}`).digest('base64url');
}

function matches(actual: string | undefined, expected: string) {
  if (!actual) return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const approvalPage = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Continue in Trestl</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;background:#f7f7f5;color:#1f2321}main{max-width:26rem;padding:2rem}h1{font-size:1.25rem;margin:0 0 .5rem}p{margin:.5rem 0;color:#4b524e}@media(prefers-color-scheme:dark){body{background:#17191a;color:#eceeed}p{color:#b3b9b6}}</style>
</head><body><main><h1>Continue in Trestl</h1>
<p>Trestl Desktop shows this sign-in request in its own window. Approve it there, then return to your terminal.</p>
<p>If you don't see it, open Trestl and run the sign-in again.</p></main></body></html>`;

/**
 * Opens the workspace after a launch. The window navigates here from its bundled start page, so a
 * redirect would still count as coming from another site and the browser would leave out the strict
 * cookie this answer sets. A page of this origin that moves on by itself does not have that problem.
 * The shell sets data-theme (src-tauri/src/chrome.rs), which keeps the window's colour meanwhile.
 */
const launchedPage = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/">
<title>Trestl</title><style>[data-theme=light]{background:#f1f2f4}[data-theme=dark]{background:#0e0f11}</style>
</head><body></body></html>`;

/**
 * Two kinds of client may reach the private desktop service, and only on its loopback host:
 *
 * - The native window. It receives a one-use launch URL over the private stdout pipe and
 *   then holds an HttpOnly cookie; everything else (assets, the app, the API) needs it.
 * - Local tools on this computer: the CLI, MCP clients and scripts. They carry a personal
 *   API token and may use only the token-authenticated API and the CLI sign-in endpoints.
 *
 * Browsers cannot pose as local tools. They send Origin or Sec-Fetch-Site headers, and
 * cannot add an Authorization header across origins without a CORS preflight, which the
 * service never grants. A browser that opens a CLI sign-in link is told to use the app.
 */
const identityPath = '/__desktop/identity';

export function registerDesktopGateway(app: FastifyInstance, token: string) {
  let launched = false;
  app.post(identityPath, { bodyLimit: 1024 }, async (request, reply) => {
    const nonce = (request.body as { nonce?: unknown } | null)?.nonce;
    const secret = process.env.APP_SECRET ?? '';
    const address = app.server.address();
    if (typeof nonce !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(nonce))
      return reply.code(400).send({ message: 'Send a nonce' });
    if (secret.length < 32 || !address || typeof address === 'string')
      return reply.code(503).send({ message: 'Not available' });
    return { proof: desktopIdentityProof(secret, address.port, nonce) };
  });
  const localTool = (request: FastifyRequest, port: number, path: string) => {
    if (
      ![`127.0.0.1:${port}`, `localhost:${port}`].includes(request.headers.host ?? '') ||
      request.headers.origin ||
      request.headers['sec-fetch-site']
    )
      return false;
    if (path.startsWith('/api/v1/') || path === '/mcp')
      return /^Bearer \S+$/i.test(request.headers.authorization ?? '');
    return (
      request.method === 'POST' &&
      ['/cli-auth/device', '/cli-auth/token', identityPath].includes(path)
    );
  };
  app.addHook('onRequest', async (request, reply) => {
    const address = app.server.address();
    const port = address && typeof address !== 'string' ? address.port : 0;
    const host = port ? `127.0.0.1:${port}` : '';
    const origin = `http://${host}`;
    const url = new URL(request.url, 'http://desktop.invalid');
    // Local tools: the application's own authentication validates the token on every request.
    if (!port || !localTool(request, port, url.pathname)) {
      if (
        !host ||
        request.headers.host !== host ||
        (request.headers.origin && request.headers.origin !== origin) ||
        request.headers['sec-fetch-site'] === 'cross-site'
      )
        return reply.code(403).send({ message: 'Desktop request origin is not allowed' });

      if (url.pathname === '/__desktop/launch' && request.method === 'GET') {
        if (launched || !matches(url.searchParams.get('token') ?? undefined, token))
          return reply.code(403).send({ message: 'Invalid desktop launch' });
        launched = true;
        return reply
          .setCookie('trestl_desktop', token, {
            httpOnly: true,
            sameSite: 'strict',
            path: '/',
          })
          .type('text/html; charset=utf-8')
          .send(launchedPage);
      }
      if (!matches(request.cookies.trestl_desktop, token)) {
        if (url.pathname === '/cli-login' && request.method === 'GET')
          return reply.type('text/html; charset=utf-8').send(approvalPage);
        return reply.code(403).send({ message: 'Open this installation in Trestl Desktop' });
      }
    }
    // A changing loopback port cannot support OIDC redirect URLs or a trusted proxy.
    if (url.pathname === '/api/v1/admin/authentication' && request.method !== 'GET')
      return reply.code(400).send({ message: 'Desktop installations use local accounts' });
  });
  app.addHook('onSend', async (_request, reply) => {
    const address = app.server.address();
    const socketOrigin =
      address && typeof address !== 'string' ? ` ws://127.0.0.1:${address.port}` : '';
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Cache-Control', 'no-store');
    reply.header(
      'Content-Security-Policy',
      `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self'${socketOrigin}; worker-src 'self' blob:; frame-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`,
    );
  });
}
