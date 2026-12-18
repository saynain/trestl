// Run with pnpm test:activity:postgres. This test owns an isolated PostgreSQL
// container and runs the browser-facing server in a separate Node process.
import assert from 'node:assert/strict';
import { withPostgres, startReplica } from './postgres-fixture.ts';
import test from 'node:test';
import type { AppContext } from '../server/context.ts';
import { mcpApp } from './mcp-fixture.ts';

test(
  'shared PostgreSQL routes activity to the right browser across processes and listener restarts',
  { timeout: 90000 },
  (t) =>
    withPostgres(async () => {
      const { app, call, auth, cookie } = await mcpApp();
      const db = app.getDecorator<AppContext>('context').db;
      const pids = async () =>
        (
          await db.query<{ pid: number }>(
            "SELECT pid FROM pg_stat_activity WHERE application_name='trestl-live' AND datname=current_database()",
          )
        ).rows.map((r) => r.pid);
      const [publisher] = await pids();
      assert.ok(publisher);
      const { child, exited, origin } = await startReplica();
      const abort = new AbortController();
      t.signal.addEventListener('abort', () => abort.abort(), { once: true });
      try {
        const remote = (await pids()).find((pid) => pid !== publisher);
        assert.ok(remote);
        const history = origin + '/api/v1/agent-activity';
        const stream = await fetch(history + '/stream', {
          headers: { cookie, accept: 'text/event-stream' },
          signal: abort.signal,
        });
        assert.equal(stream.status, 200);
        const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader();
        const expectFrame = async (data: string) => {
          const { value } = await reader.read();
          assert.equal(value?.split('data: ')[1], data + '\n\n');
        };
        await expectFrame('ready');
        const create = { title: 'Private text', project: 'K8S', idempotencyKey: 'cross-process' };
        await call(auth.member, 'create_work_item', create);
        await call(auth.reader, 'list_projects');
        // An incorrectly routed member change would send "changed" first.
        await expectFrame('activity');
        const item = (await call(auth.writer, 'create_work_item', create)).data.item;
        await expectFrame('changed');
        const fetchChanges = async () =>
          (await fetch(history, { headers: { cookie }, signal: abort.signal })).json();
        const page = await fetchChanges();
        assert.deepEqual(
          page.data.map((row: { item: { id: string } }) => row.item.id),
          [item.id],
        );
        await call(auth.writer, 'create_work_item', create);
        await expectFrame('activity');
        assert.equal((await fetchChanges()).data.length, 1);
        // Lose LISTEN only on the receiving server. A resync must recover this
        // write from persisted history even though its notification was missed.
        await db.query('SELECT pg_terminate_backend($1)', [remote]);
        const result = await call(auth.writer, 'add_comment', {
          item: item.id,
          body: 'During reconnect',
          idempotencyKey: 'offline-note',
        });
        assert.equal(result.error, undefined);
        await expectFrame('activity');
        assert.equal((await fetchChanges()).data.length, 2);
        assert.ok(!(await pids()).includes(remote));
        await call(auth.writer, 'add_comment', {
          item: item.id,
          body: 'After reconnect',
          idempotencyKey: 'online-note',
        });
        await expectFrame('changed');

        // A publisher outage must not change the MCP result or duplicate work.
        const query = db.query.bind(db);
        const attempts: string[] = [];
        db.query = async <T>(sql: string, args?: unknown[]) => {
          if (sql.includes('pg_notify(')) {
            const payloads = args![1] as string[];
            attempts.push(...payloads);
            if (attempts.length === 1) throw new Error('Transient notification failure');
          }
          return query<T>(sql, args);
        };
        const comment = await call(auth.writer, 'add_comment', {
          item: item.id,
          body: 'Private comment',
          idempotencyKey: 'retry-notification',
        });
        assert.equal(comment.error, undefined);
        assert.equal((await fetchChanges()).data.length, 4);
        await expectFrame('changed');
        assert.equal(attempts.length, 2);
        assert.equal(attempts[0], attempts[1]);
        assert.match(attempts[0], /^[a-f0-9-]{36}:[a-zA-Z0-9_-]{43}:1$/);
        assert.equal((await fetchChanges()).data.length, 4);
        child.disconnect();
        assert.deepEqual(await exited, [0, null]);
        assert.ok((await reader.read()).done);
        assert.deepEqual(await pids(), [publisher]);
      } finally {
        abort.abort();
        if (child.connected) child.disconnect();
        if (child.exitCode === null) child.kill();
        await app.close();
      }
    }),
);
