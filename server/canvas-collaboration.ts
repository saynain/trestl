import { detachRemovedElements } from './canvas-links.ts';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import type { AppContext } from './context.ts';
import { makeStore, type Store } from './db.ts';
import type { ProjectCanvas, User } from '../shared/types.ts';
import {
  canvasFingerprint,
  mergeCanvas,
  type CanvasPresence,
  type CanvasServerMessage,
} from '../shared/canvas-collaboration.ts';
import { canvasBodyLimit, canvasElement, canvasFile, canvasScene } from './canvases.ts';
import { sameWorkspace, workspaceOf, workspaceMembers } from './workspaces.ts';
import { authSettings } from './auth-settings.ts';
import type { LiveSignals } from './live-signals.ts';
import { editorLimit, sharedPresence, type Roster } from './canvas-presence.ts';

const changes = z
  .object({
    elements: z
      .array(
        canvasElement.extend({
          version: z.number().int().nonnegative().max(2147483646),
          versionNonce: z.number().int().nonnegative().max(2147483647),
          isDeleted: z.boolean().optional(),
        }),
      )
      .max(20000)
      .refine((elements) => new Set(elements.map((e) => e.id)).size === elements.length),
    files: z.record(z.string().max(200), canvasFile),
    appState: z
      .object({
        viewBackgroundColor: z.string().max(100).optional(),
        gridSize: z.number().positive().nullable().optional(),
      })
      .strict(),
    title: z.string().trim().min(1).max(240).optional(),
  })
  .strict();
const presence = z
  .object({
    pointer: z
      .object({ x: z.number(), y: z.number(), tool: z.enum(['pointer', 'laser']) })
      .strict()
      .optional(),
    button: z.enum(['up', 'down']).optional(),
    selectedElementIds: z
      .record(z.string().max(200), z.boolean())
      .refine((value) => Object.keys(value).length <= 20000)
      .optional(),
  })
  .strict();
const message = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('changes'),
      id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      changes,
    })
    .strict(),
  z.object({ type: z.literal('presence'), presence }).strict(),
]);
type Peer = {
  socket: WebSocket;
  credential: { kind: 'session' | 'token' | 'proxy'; hash: string };
  authMode: FastifyRequest['authMode'];
  authRevision: string | null;
  user: User;
  presence: CanvasPresence;
  alive: boolean;
  ready: boolean;
  published?: CanvasPresence;
};
type Room = {
  canvasId: string;
  projectId: string;
  workspace: string;
  peers: Set<Peer>;
  remote: Roster;
  unsubscribe?: () => void;
  timer?: NodeJS.Timeout;
  stamp?: string;
  revision: number;
  pending: Promise<void>;
};
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

export async function registerCanvasCollaboration(
  app: FastifyInstance,
  ctx: AppContext,
  signals: LiveSignals['canvas'],
) {
  const shared = signals && (await sharedPresence(ctx.db));
  const reservations = new WeakMap<FastifyRequest, string>();
  const rooms = new Map<string, Room>();
  const departures = new Set<Promise<void>>();
  let closing = false;
  const send = (peer: Peer, value: CanvasServerMessage | string) => {
    if (peer.socket.readyState !== 1) return;
    if (peer.socket.bufferedAmount > canvasBodyLimit * 2) {
      peer.socket.close(1013, 'Connection is too slow. Reconnect to sync.');
      return;
    }
    peer.socket.send(typeof value === 'string' ? value : JSON.stringify(value));
  };
  const close = (peer: Peer, code: number, reason: string) => {
    send(peer, { type: 'error', message: reason, fatal: true });
    peer.socket.close(code, reason);
  };
  // Revalidate each socket before fan-out or a write. Look up only the
  // connected members and credentials, in batches independent of room size.
  // Share project reads only within this check, including ancestor projects.
  async function eligible(room: Room, store = ctx.store, candidates = [...room.peers]) {
    const active = candidates.filter((peer) => peer.socket.readyState === 1);
    if (!active.length) return [];
    const users = await workspaceMembers(
      store,
      room.workspace,
      active.map((p) => p.user.id),
    );
    const configured = await authSettings(store);
    const credentials = await store.query<{ kind: string; hash: string; user_id: string }>(
      `SELECT 'token' AS kind, hash, user_id FROM tokens
       WHERE workspace_id=$1 AND scope IN ('write','admin') AND hash=ANY($2::text[])
       UNION ALL
       SELECT 'session', hash, user_id FROM sessions
       WHERE workspace_id=$1 AND expires_at>NOW() AND hash=ANY($3::text[])`,
      [
        room.workspace,
        active.filter((p) => p.credential.kind === 'token').map((p) => p.credential.hash),
        active.filter((p) => p.credential.kind === 'session').map((p) => p.credential.hash),
      ],
    );
    const cache = new Map<string, unknown>();
    const projects: Store = {
      ...store,
      async get<T>(collection: string, id: string) {
        if (collection !== 'projects') return store.get<T>(collection, id);
        if (!cache.has(id)) cache.set(id, await store.get<T>(collection, id));
        return cache.get(id) as T | null;
      },
    };
    const peers: Peer[] = [];
    for (const peer of active) {
      const user = users.find((u) => u.id === peer.user.id);
      const { kind, hash } = peer.credential;
      if (!user || user.disabledAt) {
        close(peer, 4403, 'Canvas access was removed');
      } else if (
        kind !== 'token' &&
        ((configured && configured.mode !== peer.authMode) ||
          (configured?.revision ?? null) !== peer.authRevision)
      ) {
        close(peer, 4401, 'Sign in again to collaborate');
      } else if (
        kind !== 'proxy' &&
        !credentials.rows.some((c) => c.kind === kind && c.hash === hash && c.user_id === user.id)
      ) {
        if (kind === 'token') close(peer, 4403, 'Canvas access was removed');
        else close(peer, 4401, 'Sign in again to collaborate');
      } else if (!(await ctx.canProject(user, room.projectId, projects))) {
        close(peer, 4404, 'Canvas is no longer available');
      } else if (peer.socket.readyState === 1) {
        peer.user = user;
        peers.push(peer);
      }
    }
    return peers;
  }

  // One snapshot per room, serialized once. Only the originating socket gets
  // an acknowledgement. A remote invalidation never acknowledges a local edit.
  function broadcastScene(
    room: Room,
    peers: Peer[],
    canvas: ProjectCanvas,
    sender?: Peer,
    ack?: number,
  ) {
    const newer = canvas.revision > room.revision;
    room.revision = Math.max(room.revision, canvas.revision);
    let serialized: string | undefined;
    for (const peer of peers) {
      if (!peer.ready) {
        send(peer, { type: 'scene', canvas, clientId: peer.presence.id });
        peer.ready = true;
      } else if (peer === sender) send(peer, { type: 'scene', canvas, ack });
      else if (newer) send(peer, (serialized ??= JSON.stringify({ type: 'scene', canvas })));
    }
  }

  async function reconcile(room: Room, departed = false) {
    const peers = await eligible(room);
    if (!peers.length) return;
    // xmin is an equality hint for this one row, never an ordering cursor.
    // Do not transfer a multi-megabyte drawing on every idle or pointer tick.
    const joining = peers.some((peer) => !peer.ready);
    const row = (
      await ctx.db.query<{ stamp: string; canvas: ProjectCanvas | null }>(
        `SELECT xmin::text AS stamp, CASE WHEN xmin::text IS DISTINCT FROM $2 THEN data END AS canvas
       FROM entities WHERE collection='canvases' AND id=$1`,
        [room.canvasId, joining ? null : (room.stamp ?? null)],
      )
    ).rows[0];
    if (
      !row ||
      (row.canvas &&
        (row.canvas.projectId !== room.projectId || workspaceOf(row.canvas) !== room.workspace))
    ) {
      for (const peer of peers) close(peer, 4404, 'Canvas is no longer available');
      return;
    }
    if (row.canvas) broadcastScene(room, peers, row.canvas);
    room.stamp = row.stamp;

    const local = peers.map((peer) => peer.presence);
    const dirty = local.some((value, i) => value !== peers[i].published);
    let changed = departed || dirty;
    if (shared) {
      const ids = new Set([...room.peers].map((peer) => peer.presence.id));
      const { live, remote } = await shared.read(room, room.remote, ids);
      for (const peer of peers) {
        if (!live.has(peer.presence.id)) peer.socket.close(1012, 'Rejoining collaboration');
      }
      // A single-server room keeps names, pointers and selections in memory.
      // Publish a snapshot when a second server arrives, then only changes.
      if (remote.size) {
        const updates = local.flatMap((value, i) => {
          const previous = room.remote.size ? peers[i].published : undefined;
          if (value === previous) return [];
          if (isDeepStrictEqual(previous?.selectedElementIds, value.selectedElementIds))
            return [{ ...value, selectedElementIds: undefined }];
          return [value];
        });
        if (updates.length) await shared.publish(updates);
      } else if (room.remote.size) {
        await shared.clear([...ids]);
      }
      if (joining || (remote.size && (dirty || !room.remote.size)))
        signals?.notify(room.workspace, room.canvasId, false);
      changed ||= remote !== room.remote;
      room.remote = remote;
    }
    if (!changed) return;
    peers.forEach((peer, index) => {
      peer.published = local[index];
    });
    const roster = [...local];
    for (const entry of room.remote.values()) if (entry.presence) roster.push(entry.presence);
    const value = JSON.stringify({ type: 'presence', peers: roster });
    for (const peer of peers) send(peer, value);
  }
  // Coalesce cursor movement across the whole room. Edits use the ordered
  // queue directly and never wait on a growing backlog of pointer messages.
  function schedule(room: Room) {
    if (closing || room.timer || !room.peers.size) return;
    room.timer = setTimeout(() => {
      void enqueue(room, async () => {
        room.timer = undefined;
        if (!closing && room.peers.size) await reconcile(room);
      });
    }, 30).unref();
  }
  function enqueue(room: Room, job: () => Promise<void>) {
    room.pending = room.pending.then(job).catch((error) => app.log.error(error));
    return room.pending;
  }

  app.get<{ Params: { projectId: string; canvasId: string } }>(
    '/api/v1/projects/:projectId/canvases/:canvasId/live',
    {
      websocket: true,
      preValidation: async (request) => {
        const user = ctx.requireUser(request);
        if (request.tokenScope === 'read') ctx.fail(403, 'This token is read-only');
        if (
          !(await ctx.canProject(user, request.params.projectId)) ||
          !(
            await ctx.db.query(
              `SELECT 1 FROM entities WHERE collection='canvases' AND id=$1
             AND data->>'projectId'=$2 AND COALESCE(data->>'workspaceId','default')=$3`,
              [request.params.canvasId, request.params.projectId, workspaceOf(user)],
            )
          ).rows.length
        )
          ctx.fail(404, 'Canvas is no longer available');
        if (!request.ws) return;
        const id = ctx.id();
        if (
          (rooms.get(request.params.canvasId)?.peers.size ?? 0) >= editorLimit ||
          (shared &&
            !(await shared.reserve(
              { workspace: workspaceOf(user), canvasId: request.params.canvasId },
              id,
            )))
        )
          ctx.fail(429, 'This canvas has too many open editors');
        reservations.set(request, id);
        if (shared && request.raw.socket?.once) {
          // A failed WebSocket handshake never reaches the socket handler.
          request.raw.socket.once('close', () => {
            if (reservations.delete(request))
              void shared
                .leave([id])
                .catch(() => app.log.warn('Could not release canvas reservation'));
          });
        }
      },
    },
    (socket, request) => {
      const user = ctx.requireUser(request);
      const id = reservations.get(request)!;
      const room: Room = rooms.get(request.params.canvasId) ?? {
        ...request.params,
        workspace: workspaceOf(user),
        peers: new Set<Peer>(),
        remote: new Map(),
        revision: 0,
        pending: Promise.resolve(),
      };
      if (
        closing ||
        room.peers.size >= editorLimit ||
        room.workspace !== workspaceOf(user) ||
        room.projectId !== request.params.projectId
      ) {
        socket.close(1013, 'Rejoin this canvas');
        return;
      }
      reservations.delete(request);
      rooms.set(room.canvasId, room);
      room.unsubscribe ??= signals?.subscribe(room.workspace, room.canvasId, () => schedule(room));
      const bearer = request.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
      const peer: Peer = {
        socket,
        credential: bearer
          ? { kind: 'token', hash: hash(bearer) }
          : request.sessionMethod === 'proxy'
            ? { kind: 'proxy', hash: '' }
            : { kind: 'session', hash: hash(request.cookies.trestl_session ?? '') },
        authMode: request.authMode,
        authRevision: request.authRevision,
        user,
        alive: true,
        ready: false,
        presence: { id, userId: user.id, name: user.name, color: user.color },
      };
      let outstanding = 0,
        windowStart = Date.now(),
        messages = 0;
      // Upstream identity proxies are rechecked by a fresh handshake periodically.
      const lifetime = setTimeout(
        () => socket.close(1012, 'Refreshing collaboration session'),
        5 * 60_000,
      );
      lifetime.unref();
      socket.on('error', (error) => request.log.debug(error));
      socket.on('pong', () => {
        peer.alive = true;
      });
      socket.on('message', (raw, binary) => {
        if (Date.now() - windowStart >= 1000) {
          windowStart = Date.now();
          messages = 0;
        }
        if (++messages > 80 || outstanding >= 20) {
          socket.close(1013, 'Too many updates');
          return;
        }
        let input: z.infer<typeof message>;
        try {
          if (binary) throw new Error('Text messages required');
          input = message.parse(JSON.parse(raw.toString()));
        } catch {
          send(peer, {
            type: 'error',
            message: 'Invalid canvas update. Download a copy before reloading.',
            fatal: true,
          });
          socket.close(4400, 'Invalid canvas update');
          return;
        }
        if (input.type === 'presence') {
          peer.presence = { ...peer.presence, ...input.presence };
          schedule(room);
          return;
        }
        outstanding++;
        void enqueue(room, async () => {
          try {
            const canvas = await ctx.db.transaction(async (tx) => {
              // REST and membership mutations take this row FOR UPDATE. Shared
              // access lets live editors lock and merge different canvases in
              // parallel while excluding changes to links and permissions.
              await tx.query(
                "SELECT id FROM entities WHERE collection='system' AND id='mutation-lock' FOR SHARE",
              );
              const current = (
                await tx.query<{ data: ProjectCanvas }>(
                  "SELECT data FROM entities WHERE collection='canvases' AND id=$1 FOR UPDATE",
                  [room.canvasId],
                )
              ).rows[0]?.data;
              if (
                !current ||
                current.projectId !== room.projectId ||
                !sameWorkspace(peer.user, current)
              )
                return ctx.fail(404, 'Canvas is no longer available');
              if (shared && !(await shared.lockLease(tx, id))) return null;
              const store = makeStore(tx);
              if (!(await eligible(room, store, [peer])).length) return null;
              const merged = mergeCanvas(current, input.changes);
              canvasScene.parse(merged.scene);
              if (Buffer.byteLength(JSON.stringify(merged)) > canvasBodyLimit - 1024)
                ctx.fail(
                  413,
                  'This canvas exceeds the 8 MB limit. Remove large images or download a copy.',
                );
              if (
                canvasFingerprint({ title: current.title, scene: current.scene }) ===
                canvasFingerprint(merged)
              )
                return current;
              const detached = await detachRemovedElements(store, current, merged.scene);
              return store.put('canvases', {
                ...current,
                ...merged,
                ...(detached ? { linksRevision: current.revision + 1 } : {}),
                revision: current.revision + 1,
                updatedBy: peer.user.id,
                updatedAt: ctx.now(),
              });
            });
            if (!canvas) {
              if (socket.readyState === 1) socket.close(1012, 'Rejoining collaboration');
              return;
            }
            // An acknowledgement means the transaction has committed to storage.
            if (canvas.revision > room.revision)
              signals?.notify(room.workspace, room.canvasId, true);
            broadcastScene(room, await eligible(room), canvas, peer, input.id);
          } catch (error) {
            const status = (error as { statusCode?: number }).statusCode;
            if (status === 404) {
              close(peer, 4404, 'Canvas is no longer available');
              return;
            }
            if (!(error instanceof z.ZodError) && !status) request.log.error(error);
            send(peer, {
              type: 'error',
              fatal: false,
              message:
                status && status < 500
                  ? (error as Error).message
                  : 'Unable to save this canvas. Retry or download a copy.',
            });
          } finally {
            outstanding--;
          }
        });
      });
      socket.on('close', () => {
        clearTimeout(lifetime);
        if (closing) return;
        room.peers.delete(peer);
        if (!room.peers.size) {
          clearTimeout(room.timer);
          room.unsubscribe?.();
          rooms.delete(room.canvasId);
        }
        const departure = enqueue(room, async () => {
          await shared?.leave([id]);
          signals?.notify(room.workspace, room.canvasId, false);
          if (!closing && room.peers.size) await reconcile(room, true);
        });
        // Even the last socket's cleanup must finish before the pool closes.
        departures.add(departure);
        void departure.finally(() => departures.delete(departure));
      });
      room.peers.add(peer);
      void enqueue(room, () => reconcile(room));
    },
  );

  // Repair missed notifications, pick up REST changes, and revoke idle peers.
  // A blocked save must not delay access checks in unrelated rooms.
  const refresh = setInterval(() => {
    for (const room of rooms.values()) schedule(room);
  }, 1000);
  refresh.unref();
  let maintenance: Promise<void> | undefined;
  const renew =
    shared &&
    setInterval(() => {
      if (maintenance || closing) return;
      const peers = [...rooms.values()].flatMap((room) => [...room.peers]);
      maintenance = (async () => {
        if (peers.length) {
          const live = await shared.renew(peers.map((peer) => peer.presence.id));
          for (const peer of peers)
            if (!live.has(peer.presence.id)) peer.socket.close(1012, 'Rejoining collaboration');
        }
        await shared.prune();
      })()
        .catch(() => app.log.warn('Could not refresh canvas presence'))
        .finally(() => {
          maintenance = undefined;
        });
    }, 10_000).unref();
  const heartbeat = setInterval(() => {
    for (const room of rooms.values())
      for (const peer of room.peers) {
        if (!peer.alive) peer.socket.terminate();
        else {
          peer.alive = false;
          peer.socket.ping();
        }
      }
  }, 15_000);
  heartbeat.unref();
  app.addHook('preClose', async () => {
    closing = true;
    clearInterval(refresh);
    clearInterval(heartbeat);
    clearInterval(renew);
    const ids: string[] = [];
    for (const room of rooms.values()) {
      clearTimeout(room.timer);
      room.unsubscribe?.();
      for (const peer of room.peers) {
        ids.push(peer.presence.id);
        peer.socket.terminate();
      }
    }
    await Promise.all([
      maintenance,
      ...departures,
      ...[...rooms.values()].map((room) => room.pending),
    ]);
    if (shared && ids.length) {
      await shared.leave(ids).catch(() => app.log.warn('Could not clear canvas presence'));
      for (const room of rooms.values()) signals?.notify(room.workspace, room.canvasId, false);
    }
    rooms.clear();
  });
}
