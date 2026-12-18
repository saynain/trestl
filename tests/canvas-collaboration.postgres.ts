// Run with pnpm test:canvas:postgres. Both servers use real WebSocket upgrades.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import type { AppContext } from '../server/context.ts';
import type { CanvasServerMessage } from '../shared/canvas-collaboration.ts';
import { mcpApp } from './mcp-fixture.ts';
import { startReplica, withPostgres } from './postgres-fixture.ts';

type Scene = Extract<CanvasServerMessage, { type: 'scene' }>;
type Presence = Extract<CanvasServerMessage, { type: 'presence' }>;

test('canvas collaboration across independent PostgreSQL servers', { timeout: 90000 }, (t) =>
  withPostgres(async () => {
    const { app, auth, cookie, projectId } = await mcpApp();
    const db = app.getDecorator<AppContext>('context').db;
    const local = await app.listen({ host: '127.0.0.1', port: 0 });
    const { child, origin: remote, exited } = await startReplica();
    const sockets: WebSocket[] = [];
    try {
      const path = '/api/v1/projects/' + projectId + '/canvases';
      const created = await app.inject({
        method: 'POST',
        url: path,
        headers: { cookie },
        payload: { title: 'Shared drawing' },
      });
      assert.equal(created.statusCode, 201, created.body);
      const { id, workspaceId } = created.json();
      const connect = async (origin: string, member = false, canvasId = id) => {
        const endpoint = path + '/' + canvasId + '/live';
        const socket = new WebSocket(origin.replace('http:', 'ws:') + endpoint, {
          headers: member ? { authorization: auth.member } : { cookie },
        });
        sockets.push(socket);
        const messages: CanvasServerMessage[] = [];
        socket.on('message', (raw) => messages.push(JSON.parse(raw.toString())));
        await once(socket, 'open');
        async function wait<K extends CanvasServerMessage['type']>(
          type: K,
          matches: (msg: Extract<CanvasServerMessage, { type: K }>) => boolean,
        ) {
          const deadline = Date.now() + 5000;
          do {
            const match = messages.find(
              (message): message is Extract<CanvasServerMessage, { type: K }> =>
                message.type === type &&
                matches(message as Extract<CanvasServerMessage, { type: K }>),
            );
            if (match) return match;
            await delay(15);
          } while (Date.now() < deadline);
          assert.fail(
            'No matching ' +
              type +
              ' received on ' +
              origin +
              ' after ' +
              messages.length +
              ' messages',
          );
        }
        const initial = await wait('scene', (m) => !!m.clientId);
        return {
          socket,
          messages,
          wait,
          id: initial.clientId!,
          initial: initial.canvas,
          move: (x: number, selectedElementIds?: Record<string, boolean>) =>
            socket.send(
              JSON.stringify({
                type: 'presence',
                presence: { pointer: { x, y: 8, tool: 'pointer' }, selectedElementIds },
              }),
            ),
          add: (id: number, shape: string) =>
            socket.send(
              JSON.stringify({
                type: 'changes',
                id,
                changes: {
                  elements: [
                    {
                      id: shape,
                      type: 'rectangle',
                      version: 1,
                      versionNonce: 42,
                      x: 0,
                      y: 0,
                      width: 10,
                      height: 10,
                    },
                  ],
                  files: {},
                  appState: {},
                },
              }),
            ),
        };
      };
      const a = await connect(local);
      await t.test(
        'a local room keeps pointer data in memory until another server joins',
        async () => {
          a.move(88, { local: true });
          await a.wait('presence', (m) =>
            m.peers.some((p) => p.id === a.id && p.pointer?.x === 88),
          );
          const lease = (
            await db.query(
              'SELECT profile,selection,version::int FROM canvas_peers WHERE peer_id=$1',
              [a.id],
            )
          ).rows[0];
          assert.deepEqual(lease, { profile: null, selection: null, version: 0 });
        },
      );
      const b = await connect(remote, true);
      const revision = async () =>
        (await db.query('SELECT revision FROM bootstrap_revision')).rows[0].revision;
      const before = await revision();
      const payloads: string[] = [];
      const query = db.query.bind(db);
      let drop = false;
      db.query = async <T>(sql: string, args?: unknown[]) => {
        if (sql.includes('pg_notify(')) {
          payloads.push(...(args![1] as string[]));
          if (drop) return { rows: [] };
        }
        return query<T>(sql, args);
      };
      await t.test(
        'large selections and cursor bursts converge without workspace writes or content in NOTIFY',
        async () => {
          await a.wait('presence', (m) => m.peers.some((p) => p.id === b.id));
          await b.wait('presence', (m) =>
            m.peers.some(
              (p) => p.id === a.id && p.pointer?.x === 88 && p.selectedElementIds?.local,
            ),
          );
          const selected = Object.fromEntries(
            Array.from({ length: 1500 }, (_, i) => ['private-' + i, true]),
          );
          a.move(1, selected);
          for (let x = 2; x <= 35; x++) a.move(x);
          const moved = await b.wait('presence', (m) =>
            m.peers.some((p) => p.id === a.id && p.pointer?.x === 35),
          );
          assert.deepEqual(moved.peers.find((p) => p.id === a.id)?.selectedElementIds, selected);
          b.move(42);
          await a.wait('presence', (m) =>
            m.peers.some((p) => p.id === b.id && p.pointer?.x === 42),
          );
          assert.equal(await revision(), before);
          assert.ok(payloads.length);
          for (const payload of payloads)
            assert.match(payload, /^[a-f0-9-]{36}:[a-zA-Z0-9_-]{43}:[01]$/);
          const versions = await db.query<{ version: number }>(
            'SELECT version::int FROM canvas_peers WHERE peer_id=$1',
            [a.id],
          );
          assert.ok(versions.rows[0].version < 10);
        },
      );
      await t.test(
        'simultaneous changes converge and acknowledgements stay on their originating sockets',
        async () => {
          a.add(11, 'left');
          b.add(22, 'right');
          const final = (m: Scene) => m.canvas.revision === 3;
          const [left, right] = await Promise.all([a.wait('scene', final), b.wait('scene', final)]);
          assert.deepEqual(left.canvas, right.canvas);
          assert.deepEqual(left.canvas.scene.elements.map((e) => e.id).sort(), ['left', 'right']);
          await a.wait('scene', (m) => m.ack === 11);
          await b.wait('scene', (m) => m.ack === 22);
          assert(!a.messages.some((m) => m.type === 'scene' && m.ack === 22));
          assert(!b.messages.some((m) => m.type === 'scene' && m.ack === 11));
        },
      );
      await t.test('a blocked edit in one room allows other rooms to commit', async () => {
        const other = await app.inject({
          method: 'POST',
          url: path,
          headers: { cookie },
          payload: { title: 'Other room' },
        });
        assert.equal(other.statusCode, 201, other.body);
        const independent = await connect(remote, false, other.json().id);
        await db.transaction(async (tx) => {
          // Hold the canvas row so the first live transaction has to wait.
          await tx.query(
            "SELECT id FROM entities WHERE collection='canvases' AND id=$1 FOR UPDATE",
            [id],
          );
          a.add(23, 'left'); // idempotent resend
          const deadline = Date.now() + 4000;
          while (
            !(
              await tx.query(`SELECT 1 FROM pg_stat_activity
              WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))`)
            ).rows.length
          ) {
            assert.ok(Date.now() < deadline, 'first edit never reached the row lock');
            await delay(15);
          }
          // Exclusive REST changes still have to wait for this live transaction.
          await assert.rejects(
            db.query(
              "SELECT id FROM entities WHERE collection='system' AND id='mutation-lock' FOR UPDATE NOWAIT",
            ),
            { code: '55P03' },
          );
          independent.add(24, 'independent');
          const ack = await independent.wait('scene', (m) => m.ack === 24);
          assert.deepEqual(
            ack.canvas.scene.elements.map((e) => e.id),
            ['independent'],
          );
        });
        assert.equal((await a.wait('scene', (m) => m.ack === 23)).canvas.revision, 3);
        independent.socket.close();
      });
      await t.test(
        'dropped invalidations recover from the database, then disconnect removes the peer',
        async () => {
          drop = true;
          a.add(33, 'during-outage');
          a.move(123, {});
          await b.wait('scene', (m) => m.canvas.revision === 4);
          const update = await b.wait('presence', (m) =>
            m.peers.some((p) => p.id === a.id && p.pointer?.x === 123),
          );
          assert.deepEqual(update.peers.find((p) => p.id === a.id)?.selectedElementIds, {});
          drop = false;
          b.messages.length = 0;
          a.socket.close();
          await b.wait('presence', (m) => m.peers.length === 1 && m.peers[0].id === b.id);
          assert.equal(
            (await db.query('SELECT 1 FROM canvas_peers WHERE peer_id=$1', [a.id])).rows.length,
            0,
          );
        },
      );
      await t.test(
        'two servers competing for the last slot admit just one editor, expired slots are reusable',
        async () => {
          await db.query(
            `INSERT INTO canvas_peers(peer_id,workspace_id,canvas_id,expires_at)
          SELECT 'reserved-'||n,$1,$2,now()+interval '30 seconds' FROM generate_series(1,38) n`,
            [workspaceId, id],
          );
          const attempts = await Promise.allSettled([connect(local), connect(remote)]);
          const winners = attempts.filter((r) => r.status === 'fulfilled');
          assert.equal(winners.length, 1);
          const loser = attempts.find((r) => r.status === 'rejected');
          assert.match(loser?.reason.message, /429/);
          const winner = winners[0].value;
          assert.equal(winner.initial.revision, 4);
          const closed = once(winner.socket, 'close');
          await db.query(
            "UPDATE canvas_peers SET expires_at=now()-interval '1 second' WHERE peer_id=$1",
            [winner.id],
          );
          winner.add(44, 'stale');
          assert.equal((await closed)[0], 1012);
          const next = await connect(local);
          assert.equal(next.initial.revision, 4);
          await db.query("DELETE FROM canvas_peers WHERE peer_id LIKE 'reserved-%'");
        },
      );
      await t.test(
        'remote permission loss blocks further updates and removes presence',
        async () => {
          const watcher = await connect(local);
          await watcher.wait('presence', (m: Presence) => m.peers.some((p) => p.id === b.id));
          watcher.messages.length = 0;
          const patch = await app.inject({
            method: 'PATCH',
            url: '/api/v1/projects/' + projectId,
            headers: { cookie },
            payload: { visibility: 'private', memberIds: [] },
          });
          assert.equal(patch.statusCode, 200, patch.body);
          watcher.add(55, 'private');
          await b.wait('error', (m) => m.fatal);
          await watcher.wait('presence', (m) => m.peers.every((p) => p.id !== b.id));
          assert(!b.messages.some((m) => m.type === 'scene' && m.canvas.revision >= 5));
          await assert.rejects(connect(remote, true), /404/);
        },
      );
      await t.test('server shutdown releases a live editor immediately', async () => {
        const remoteEditor = await connect(remote);
        const watcher = await connect(local);
        await watcher.wait('presence', (m) => m.peers.some((p) => p.id === remoteEditor.id));
        watcher.messages.length = 0;
        child.disconnect();
        assert.deepEqual(await exited, [0, null]);
        await watcher.wait('presence', (m) => m.peers.every((p) => p.id !== remoteEditor.id));
        assert.equal(
          (await db.query('SELECT 1 FROM canvas_peers WHERE peer_id=$1', [remoteEditor.id])).rows
            .length,
          0,
        );
      });
      await t.test(
        'a crashed server loses its presence and the surviving room keeps working',
        async () => {
          const replica = await startReplica();
          try {
            const watcher = await connect(local);
            const lost = await connect(replica.origin);
            lost.move(81);
            await watcher.wait('presence', (m) =>
              m.peers.some((p) => p.id === lost.id && p.pointer?.x === 81),
            );
            watcher.messages.length = 0;
            replica.child.kill('SIGKILL');
            await replica.exited;
            // Fast-forward only the abandoned lease so this test need not sleep for 35s.
            const slot = await db.query(
              `UPDATE canvas_peers SET expires_at=now()-interval '1 second'
             WHERE peer_id=$1 AND expires_at>now() RETURNING peer_id`,
              [lost.id],
            );
            assert.equal(slot.rows.length, 1);
            await watcher.wait('presence', (m) => m.peers.every((p) => p.id !== lost.id));
            const localRow = (
              await db.query('SELECT profile,selection FROM canvas_peers WHERE peer_id=$1', [
                watcher.id,
              ])
            ).rows[0];
            assert.deepEqual(localRow, { profile: null, selection: null });
            watcher.add(66, 'after-crash');
            const saved = await watcher.wait('scene', (m) => m.ack === 66);
            assert.ok(saved.canvas.scene.elements.some((e) => e.id === 'after-crash'));
          } finally {
            if (replica.child.connected) replica.child.disconnect();
            if (replica.child.exitCode === null && !replica.child.signalCode) replica.child.kill();
          }
        },
      );
    } finally {
      for (const socket of sockets) socket.terminate();
      if (child.connected) child.disconnect();
      if (child.exitCode === null) child.kill();
      await app.close();
    }
  }),
);
