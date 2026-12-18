// pnpm test:git:postgres uses two independent servers, an isolated PostgreSQL
// container and a loopback forge. Pause responses after the provider commits.
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { makeStore, openDatabase } from '../server/db.ts';
import { backfillGitSchedule, claimSync } from '../server/git-coordination.ts';
import { initialPolicy } from '../shared/git.ts';
import type { WorkItem } from '../shared/types.ts';
import { testForge } from './git-sync-fixture.ts';
import { startReplica, withPostgres } from './postgres-fixture.ts';

async function until(check: () => Promise<boolean> | boolean, reason: string) {
  for (let i = 0; i < 300; i++) {
    if (await check()) return;
    await delay(50);
  }
  assert.fail(reason);
}

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

test(
  'PostgreSQL coordinates Git polling, signed webhooks and crash recovery across processes',
  { timeout: 90000 },
  () =>
    withPostgres(async () => {
      process.env.APP_SECRET = randomUUID();
      delete process.env.INTEGRATION_SYNC_INTERVAL_MS;
      let polls = 0;
      let pauseRead: ReturnType<typeof gate> | undefined = gate();
      let pauseWrite: ReturnType<typeof gate> | undefined;
      const forge = await testForge(async (method, url) => {
        if (!url.pathname.endsWith('/payments/issues')) return;
        if (method === 'POST') return pauseWrite?.wait;
        if (Number(url.searchParams.get('page')) <= 1) {
          polls++;
          return pauseRead?.wait;
        }
      });
      const db = await openDatabase({ databaseUrl: process.env.DATABASE_URL, initialize: false });
      const servers: Awaited<ReturnType<typeof startReplica>>[] = [];
      async function start() {
        const server = await startReplica(true);
        servers.push(server);
        return server;
      }
      try {
        const [first, second] = await Promise.all([start(), start()]);
        const a = first.origin,
          b = second.origin;
        let cookie = '';
        async function request(
          origin: string,
          method: string,
          path: string,
          payload?: object,
          expected?: number,
        ) {
          const response = await fetch(origin + '/api/v1' + path, {
            method,
            headers: { cookie, ...(payload && { 'content-type': 'application/json' }) },
            body: JSON.stringify(payload),
          });
          const raw = await response.text();
          if (expected !== undefined) assert.equal(response.status, expected, path + ' ' + raw);
          else assert.ok(response.ok, path + ' ' + response.status + ' ' + raw);
          if (!cookie)
            cookie = response.headers
              .getSetCookie()
              .map((c) => c.split(';')[0])
              .join('; ');
          return raw ? JSON.parse(raw) : undefined;
        }
        await request(a, 'POST', '/auth/setup', {
          name: 'Admin',
          email: 'admin@example.test',
          password: 'local-fixture-password',
        });
        const { id: projectId } = await request(b, 'POST', '/projects', {
          name: 'Launch',
          key: 'SUM',
        });
        const { id: connectionId } = await request(a, 'POST', '/git/connections', {
          name: 'Team',
          provider: 'gitea',
          shared: true,
          baseUrl: forge.origin,
          token: 'test-token',
        });
        const binding = await request(b, 'POST', '/integrations', {
          name: 'Payments',
          repository: 'acme/payments',
          projectId,
          connectionId,
          policy: { ...initialPolicy, label: 'launch' },
        });
        const path = '/integrations/' + binding.id;
        const schedule = async () =>
          (
            await db.query<{
              lease_id: string | null;
              expiry: string;
              requested: boolean;
              polling: boolean;
            }>(
              `SELECT lease_id,expires_at::text AS expiry,requested,polling
               FROM git_sync_schedule WHERE integration_id=$1`,
              [binding.id],
            )
          ).rows[0]!;
        const expire = () =>
          db.query(
            "UPDATE git_sync_schedule SET expires_at=now()-interval '1 second' WHERE integration_id=$1",
            [binding.id],
          );
        const items = async (origin = a): Promise<WorkItem[]> =>
          (await request(origin, 'GET', '/items')).data;
        const sync = (origin: string, expected = 200) =>
          request(origin, 'POST', path + '/sync', {}, expected);

        await until(() => polls === 1, 'initial scheduled import');
        const lease = await schedule();
        assert.ok(lease.lease_id);
        assert.ok(lease.polling);
        await Promise.all([
          sync(a, 409),
          sync(b, 409),
          request(a, 'PATCH', path, initialPolicy, 409),
          request(b, 'DELETE', path, undefined, 409),
        ]);
        const mobile = await request(a, 'POST', '/integrations', {
          name: 'Mobile',
          repository: 'acme/mobile',
          projectId,
          connectionId,
        });
        await request(b, 'POST', '/integrations/' + mobile.id + '/sync', {});
        const webhook = await request(a, 'GET', path + '/webhook');
        const body = JSON.stringify({ repository: { full_name: binding.repository } });
        const deliver = async (origin: string) => {
          const response = await fetch(origin + webhook.path, {
            method: 'POST',
            body,
            headers: {
              'content-type': 'application/json',
              'x-gitea-signature': createHmac('sha256', webhook.secret).update(body).digest('hex'),
            },
          });
          assert.equal(response.status, 202, await response.text());
        };
        forge.issues[0].title = 'Changed during import';
        await Promise.all([deliver(a), deliver(b), deliver(a)]);
        assert.ok((await schedule()).requested);
        const revision = async () =>
          (await db.query('SELECT revision FROM bootstrap_revision')).rows[0]!.revision;
        const before = await revision();
        await until(
          async () => (await schedule()).expiry !== lease.expiry,
          'lease renewal during provider I/O',
        );
        assert.equal((await schedule()).lease_id, lease.lease_id);
        assert.equal(await revision(), before, 'heartbeats leave bootstrap caches valid');
        assert.equal(polls, 1);
        pauseRead.release();
        pauseRead = undefined;
        await until(async () => polls >= 2 && !(await schedule()).lease_id, 'one follow-up poll');
        assert.equal((await items())[0]?.title, forge.issues[0].title);
        await delay(2200);
        assert.equal(polls, 2, 'both servers share the poll interval');

        // Resume a stalled server while a new owner is working. Its stale
        // response and finally block must leave the new lease alone.
        const stalled = (pauseRead = gate());
        forge.issues[0].title = 'Stale';
        const old = sync(a, 502);
        await until(() => polls === 3, 'manual poll');
        const replacement = (pauseRead = gate());
        forge.issues[0].title = 'Recovered';
        await expire();
        await until(() => polls === 4, 'another worker recovers the interrupted poll');
        const newLease = (await schedule()).lease_id;
        assert.ok(newLease);
        stalled.release();
        await old;
        assert.equal((await schedule()).lease_id, newLease);
        assert.equal((await items())[0].title, 'Changed during import');
        replacement.release();
        pauseRead = undefined;
        await until(async () => !(await schedule()).lease_id, 'recovery commit');
        assert.equal((await items(b))[0].title, 'Recovered');
        assert.equal(
          (await request(a, 'GET', '/integrations')).find(
            (i: { id: string }) => i.id === binding.id,
          ).lastError,
          null,
        );

        // One failed scheduled poll starts a shared cooldown. The other
        // server can still run an explicit sync to check a restored provider.
        forge.flags.unavailable = true;
        await db.query('UPDATE git_sync_schedule SET last_poll=NULL WHERE integration_id=$1', [
          binding.id,
        ]);
        await until(
          async () => polls >= 5 && !(await schedule()).lease_id,
          'failed scheduled poll',
        );
        assert.match(
          (await request(b, 'GET', '/integrations')).find(
            (i: { id: string }) => i.id === binding.id,
          ).lastError,
          /503/,
        );
        await delay(2200);
        assert.equal(polls, 5);
        forge.flags.unavailable = false;
        await sync(b);
        const [issue] = await items();
        await request(b, 'PATCH', '/items/' + issue.id, { title: 'Sent once' });
        await Promise.all([deliver(a), deliver(b)]);
        await until(
          async () => forge.issues[0].title === 'Sent once' && !(await schedule()).lease_id,
          'automatic outbound edit',
        );
        assert.deepEqual(forge.writes, ['PATCH /repos/acme/payments/issues/1']);

        // Leave one worker, kill it after the issue exists but before the
        // response arrives. Restart on the same DB and replay the durable job.
        first.child.disconnect();
        await first.exited;
        pauseWrite = gate();
        const created = await request(b, 'POST', '/items', {
          title: 'Recover publication',
          projectId,
          repositoryId: binding.id,
        });
        await until(() => forge.writes.length === 2, 'automatic publication');
        assert.equal(forge.issues.length, 4);
        second.child.kill('SIGKILL');
        await second.exited;
        pauseWrite.release();
        const abandoned = await schedule();
        assert.ok(abandoned.lease_id);
        const next = await start();
        assert.equal(
          (await schedule()).lease_id,
          abandoned.lease_id,
          'restart preserves active leases',
        );
        await expire();
        await until(
          async () =>
            (await items(next.origin)).find((item) => item.id === created.id)?.source?.number === 4,
          'outbound recovery',
        );
        await until(async () => !(await schedule()).lease_id, 'worker finished');
        await sync(next.origin);
        assert.equal(
          (await items(next.origin)).filter((item) => item.source?.number === 4).length,
          1,
        );
        assert.deepEqual(forge.writes, [
          'PATCH /repos/acme/payments/issues/1',
          'POST /repos/acme/payments/issues',
        ]);
        assert.deepEqual(await request(next.origin, 'GET', '/items/' + created.id + '/git'), []);
        await request(next.origin, 'DELETE', path);
        assert.equal(await schedule(), undefined);
      } finally {
        pauseRead?.release();
        pauseWrite?.release();
        forge.close();
        for (const { child, exited } of servers) {
          if (child.connected) child.disconnect();
          await exited;
        }
        await db.close();
      }
    }),
);

test(
  'concurrent workers share a backlog and startup preserves completed polls',
  { timeout: 60000 },
  () =>
    withPostgres(async () => {
      const db = await openDatabase({ databaseUrl: process.env.DATABASE_URL });
      try {
        // Simulate an upgrade from bindings created before the schedule existed.
        await db.query(`INSERT INTO entities(collection,id,data)
        SELECT 'integrations',n::text,jsonb_build_object(
          'id',n::text,'policy',jsonb_build_object('twoWay',true),'createdAt',now())
        FROM generate_series(1,200) AS n`);
        await backfillGitSchedule(makeStore(db));
        const claimed = new Set<string>();
        async function worker() {
          for (;;) {
            const lease = await claimSync(db, 0);
            if (!lease) return;
            const id = lease.integration.id;
            assert.ok(lease.inbound);
            assert.ok(!claimed.has(id), 'duplicate poll for repository ' + id);
            claimed.add(id);
            await db.transaction(async (tx) => {
              await lease.check(tx);
              await lease.polled(tx);
            });
            await lease.release();
          }
        }
        await Promise.all(Array.from({ length: 8 }, worker));
        assert.equal(claimed.size, 200);
        await backfillGitSchedule(makeStore(db));
        assert.equal(await claimSync(db, 0), undefined);
      } finally {
        await db.close();
      }
    }),
);
