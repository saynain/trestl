/** Optional isolated ForwardAuth service for deployments that gate all app traffic. */
import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { z } from 'zod';
import type { Database } from './db.ts';
import { registerCliDeviceEndpoints, validGatewayToken } from './cli-login.ts';
import { oauthAllowed, resourceMetadataOf } from './oauth/config.ts';
export async function createTokenGateway(db: Database, origin: string) {
  const app = Fastify({ logger: false, bodyLimit: 4096 });
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute' });
  app.setErrorHandler((error, _request, reply) => {
    const status =
      error instanceof z.ZodError ? 400 : ((error as { statusCode?: number }).statusCode ?? 503);
    reply.code(status).send({ error: status === 400 ? 'invalid_request' : 'unavailable' });
  });
  app.get('/health', async () => ({ status: 'ok' }));
  app.get('/ready', async (_request, reply) => {
    try {
      await db.query('SELECT 1 FROM cli_logins LIMIT 1');
      return { status: 'ok' };
    } catch {
      return reply.code(503).send({ status: 'unavailable' });
    }
  });
  app.get('/verify', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (await validGatewayToken(db, request.headers.authorization, origin))
      return reply.code(202).send();
    // The proxy passes this answer on: the same challenge the app sends on /mcp, so an MCP
    // client with an expired token refreshes it or discovers how to sign in. A token that was
    // sent but is not valid adds error="invalid_token" (RFC 6750 section 3.1); none sent, no error.
    const base = new URL(origin).origin;
    const sent = /^Bearer \S/i.test(request.headers.authorization ?? '');
    return reply
      .code(401)
      .header(
        'WWW-Authenticate',
        `Bearer ${sent ? 'error="invalid_token", ' : ''}scope="read write"${oauthAllowed(base, false) ? `, resource_metadata="${resourceMetadataOf(base)}"` : ''}`,
      )
      .send();
  });
  registerCliDeviceEndpoints(app, db, () => origin);
  return app;
}
