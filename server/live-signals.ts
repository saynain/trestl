import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import type { Database } from './db.ts';

const channel = 'trestl_live_v1';
type Listener = (changed: boolean) => void;

// Notifications are database-wide. Route only opaque invalidations. Each
// subscriber must recheck permissions before reading and sending any data.
const topic = (domain: 'activity' | 'canvas', workspace: string, id: string) =>
  createHash('sha256')
    .update(JSON.stringify([domain, workspace, id]))
    .digest('base64url');

export type LiveSignals = ReturnType<typeof liveSignals>;
export function liveSignals(app: FastifyInstance, db: Database, databaseUrl?: string) {
  const subscriptions = new Map<string, Set<Listener>>();
  function subscribe(key: string, listener: Listener) {
    const group = subscriptions.get(key) ?? new Set<Listener>();
    group.add(listener);
    subscriptions.set(key, group);
    return () => {
      group.delete(listener);
      if (!group.size) subscriptions.delete(key);
    };
  }

  function dispatch(key: string, changed: boolean) {
    for (const listener of subscriptions.get(key) ?? []) {
      try {
        listener(changed);
      } catch {
        app.log.warn('Could not deliver a live update');
      }
    }
  }

  const origin = randomUUID();
  const pending = new Map<string, boolean>();
  let publishing: Promise<void> | undefined;
  let publishTimer: NodeJS.Timeout | undefined;
  let closed = false;

  // Publish after commit, separately from the mutation. A failed NOTIFY must
  // never cancel a work change. Bound memory and combine bursts per recipient.
  function schedule(delay: number) {
    if (!closed && !publishing && !publishTimer) publishTimer = setTimeout(publish, delay).unref();
  }
  function publish() {
    publishTimer = undefined;
    if (!pending.size) return;
    const batch = [...pending];
    pending.clear();
    const payloads = batch.map(([key, write]) => origin + ':' + key + (write ? ':1' : ':0'));
    let delay = 100;
    publishing = db
      .query('SELECT pg_notify($1, payload) FROM unnest($2::text[]) AS payload', [
        channel,
        payloads,
      ])
      .then(() => {})
      .catch(() => {
        app.log.warn('Could not broadcast live updates');
        for (const [key, write] of batch) queue(key, write);
        delay = 5000;
      })
      .finally(() => {
        publishing = undefined;
        if (pending.size) schedule(delay);
      });
    return publishing;
  }
  function queue(key: string, write: boolean) {
    if (pending.size < 512 || pending.has(key)) pending.set(key, write || !!pending.get(key));
    schedule(100);
  }
  function notify(workspace: string, actor: string, changed: boolean) {
    const key = topic('activity', workspace, actor);
    dispatch(key, changed);
    if (databaseUrl) queue(key, changed);
  }

  // LISTEN belongs to one session. Never return this connection to the query
  // pool. The normal pool remains available during listener recovery.
  let client: pg.Client | undefined;
  let retry: NodeJS.Timeout | undefined;
  let health: NodeJS.Timeout | undefined;
  let failures = 0;
  function resync() {
    // Recheck durable state after missed messages or listener recovery.
    for (const key of subscriptions.keys()) dispatch(key, false);
  }
  async function connect() {
    if (closed || !databaseUrl) return;
    const connection = new pg.Client({
      connectionString: databaseUrl,
      application_name: 'trestl-live',
      connectionTimeoutMillis: 3000,
      query_timeout: 5000,
      keepAlive: true,
    });
    client = connection;
    function lost() {
      if (closed || client !== connection) return;
      client = undefined;
      void connection.end().catch(() => {});
      if (!failures) app.log.warn('Live update listener disconnected, reconnecting');
      const delay = Math.min(30000, 500 * 2 ** Math.min(failures++, 6));
      retry = setTimeout(connect, delay + Math.random() * delay * 0.2).unref();
    }
    connection.on('error', lost);
    connection.on('end', lost);
    connection.on('notification', ({ channel: name, payload }) => {
      if (connection !== client || name !== channel || !payload) return;
      const match = /^([a-f0-9-]{36}):([A-Za-z0-9_-]{43}):([01])$/.exec(payload);
      if (match && match[1] !== origin) dispatch(match[2], match[3] === '1');
    });
    try {
      await connection.connect();
      if (connection !== client) return;
      await connection.query('LISTEN ' + channel);
      if (connection !== client) return;
      failures = 0;
      resync();
    } catch {
      lost();
    }
  }

  if (databaseUrl) {
    app.addHook('onReady', async () => {
      await connect();
      health = setInterval(async () => {
        const live = client;
        if (!live || failures) return resync();
        try {
          const result = await live.query(
            'SELECT 1 FROM pg_listening_channels() AS name WHERE name=$1',
            [channel],
          );
          if (!result.rows.length) await live.end();
        } catch {
          await live.end().catch(() => {});
        }
      }, 15000).unref();
    });
  }

  async function close() {
    closed = true;
    clearInterval(health);
    clearTimeout(retry);
    clearTimeout(publishTimer);
    const live = client;
    client = undefined;
    await live?.end().catch(() => {});
    await publishing;
    await publish();
  }
  app.addHook('onClose', close);
  return {
    activity: {
      notify,
      subscribe: (workspace: string, actor: string, listener: Listener) =>
        subscribe(topic('activity', workspace, actor), listener),
    },
    // Local rooms already handle their own writes and acknowledgements.
    canvas: databaseUrl
      ? {
          notify: (workspace: string, canvasId: string, scene: boolean) =>
            queue(topic('canvas', workspace, canvasId), scene),
          subscribe: (workspace: string, canvasId: string, listener: Listener) =>
            subscribe(topic('canvas', workspace, canvasId), listener),
        }
      : undefined,
  };
}
