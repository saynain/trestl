import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AgentConnection, AgentEvent, AgentPage } from '../../shared/agent-activity.ts';
import type { Project, ResourceLink, WorkItem } from '../../shared/types.ts';
import { authSettings } from '../auth-settings.ts';
import type { AppContext } from '../context.ts';
import { workspaceOf, workspaceUser } from '../workspaces.ts';
import type { ActivityService } from './activity.ts';

const historyQuery = z
  .object({
    view: z.enum(['changes', 'all']).default('changes'),
    connection: z.string().max(128).optional(),
    project: z.string().max(128).optional(),
    item: z.string().max(128).optional(),
    tool: z.string().max(64).optional(),
    outcome: z
      .enum(['changed', 'read', 'unchanged', 'replayed', 'denied', 'conflict', 'failed'])
      .optional(),
    since: z.iso.datetime().optional(),
    cursor: z
      .string()
      .regex(/^\d{13}\.\d{1,18}$/)
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    recent: z.literal('1').optional(),
    connections: z.literal('1').optional(),
  })
  .strict();

interface Row {
  id: string;
  occurred_at: Date | string;
  project_id: string | null;
  item_id: string | null;
  record: Pick<
    AgentEvent,
    'tool' | 'connection' | 'count' | 'outcome' | 'changes' | 'commentId' | 'activityId'
  > & { linkId?: string };
}

export function registerActivity(app: FastifyInstance, ctx: AppContext, service: ActivityService) {
  function viewer(request: FastifyRequest) {
    const user = ctx.requireUser(request);
    if (
      request.tokenScope ||
      !request.sessionMethod ||
      request.headers['sec-fetch-site'] === 'cross-site'
    )
      ctx.fail(403, 'Open activity from a signed-in Trestl window.');
    return user;
  }

  app.get('/api/v1/agent-activity', async (request, reply): Promise<AgentPage> => {
    const user = viewer(request);
    reply.header('Cache-Control', 'private, no-store');
    const q = historyQuery.parse(request.query);
    const owner = [workspaceOf(user), user.id];
    const where = ["workspace_id=$1 AND user_id=$2 AND occurred_at >= NOW()-INTERVAL '30 days'"];
    const params: (string | number)[] = [...owner];
    const filter = (expression: string, value: string | undefined) => {
      if (value !== undefined) where.push(expression + '$' + params.push(value));
    };
    if (q.view === 'changes') where.push('changed');
    if (q.cursor) {
      const [milliseconds, seq] = q.cursor.split('.');
      const time = params.push(new Date(Number(milliseconds)).toISOString());
      where.push(`(occurred_at,seq) < ($${time}::timestamptz,$${params.push(seq)}::bigint)`);
    }
    filter('occurred_at >= ', q.since);
    // A moved item belongs to its current project throughout this view. Its
    // former project must not surface through filtering or the link we show.
    const source = q.project
      ? "mcp_activity LEFT JOIN entities target ON target.collection='items' AND target.id=item_id"
      : 'mcp_activity';
    filter(
      "CASE WHEN item_id IS NULL THEN project_id ELSE target.data->>'projectId' END = ",
      q.project,
    );
    filter('item_id = ', q.item);
    filter("record->'connection'->>'id' = ", q.connection);
    filter("record->>'tool' = ", q.tool);
    filter("record->>'outcome' = ", q.outcome);
    const rows = (
      await ctx.db.query<Row>(
        `SELECT seq::text AS id, occurred_at,item_id,project_id,record
      FROM ${source} WHERE ${where.join(' AND ')} ORDER BY occurred_at DESC,seq DESC LIMIT $${params.push(q.limit + 1)}`,
        params,
      )
    ).rows;
    // Resolve display text only now. A move, a deletion or a change in any ancestor's
    // permissions can make an old target disappear. Bound ACL work even on sparse pages.
    const page = rows.slice(0, q.limit);
    // Keep hints independent of the volume of intervening reads. The newest
    // committed write also acts as the change version when a stream reconnects.
    const changes = q.recent
      ? (
          await ctx.db.query<Row>(
            `
      SELECT seq::text AS id, occurred_at,item_id,project_id,record FROM mcp_activity
      WHERE ${where[0]} AND changed ORDER BY occurred_at DESC,seq DESC LIMIT 50`,
            owner,
          )
        ).rows
      : [];
    const recent = changes.filter(
      (r) => Date.now() - new Date(r.occurred_at).getTime() < 5 * 60_000,
    );
    const candidates = new Map([...page, ...recent].map((r) => [r.id, r]));
    // Fetch targets and their ancestors in one snapshot. Reuse the standard ACL
    // functions against that snapshot so permission checks and display agree.
    const targets = new Map<string, unknown>();
    const ids = [...candidates.values()]
      .flatMap((r) => [r.item_id ?? r.project_id, r.record.linkId])
      .filter(Boolean);
    if (ids.length) {
      const found = await ctx.db.query<{ collection: string; id: string; data: unknown }>(
        `
        WITH RECURSIVE targets(collection,id) AS (
          SELECT collection,id FROM entities
          WHERE collection IN ('items','projects','links') AND id=ANY($1::text[])
          UNION
          SELECT ref.collection,ref.id FROM targets t JOIN entities e USING (collection,id)
          CROSS JOIN LATERAL (VALUES (e.collection,e.data->>'parentId'),
            ('projects',e.data->>'projectId')) ref(collection,id) WHERE ref.id IS NOT NULL
        ) SELECT collection,id,data-'description' AS data FROM targets JOIN entities USING (collection,id)`,
        [ids],
      );
      for (const row of found.rows) targets.set(row.collection + ':' + row.id, row.data);
    }
    const snapshot = {
      ...ctx.store,
      get: async <T>(collection: string, id: string) =>
        (targets.get(collection + ':' + id) as T | undefined) ?? null,
    };
    const items = new Map<string, WorkItem | null>();
    const projects = new Map<string, Project | null>();
    const visible = new Map<string, AgentEvent>();
    for (const row of candidates.values()) {
      const itemId = row.item_id;
      if (itemId && !items.has(itemId))
        items.set(
          itemId,
          (await ctx.canItem(user, itemId, snapshot))
            ? await snapshot.get<WorkItem>('items', itemId)
            : null,
        );
      const item = itemId ? items.get(itemId) : null;
      if (itemId && !item) continue;
      const projectId = item ? item.projectId : row.project_id;
      if (projectId && !projects.has(projectId))
        projects.set(
          projectId,
          (await ctx.canProject(user, projectId, snapshot))
            ? await snapshot.get<Project>('projects', projectId)
            : null,
        );
      const project = projectId ? projects.get(projectId) : null;
      if (projectId && !project) continue;
      const { linkId, ...record } = row.record;
      const link = linkId && item ? await snapshot.get<ResourceLink>('links', linkId) : null;
      visible.set(row.id, {
        ...record,
        id: row.id,
        at: new Date(row.occurred_at).toISOString(),
        ...(item ? { item: { id: item.id, identifier: item.identifier, title: item.title } } : {}),
        ...(project ? { project: { id: project.id, name: project.name } } : {}),
        ...(link && link.itemId === itemId && !link.projectId && /^https?:\/\//i.test(link.url)
          ? { pullRequest: { id: link.id, title: link.title, url: link.url } }
          : {}),
      });
    }
    const connections = q.connections
      ? (
          await ctx.db.query<{ connection: AgentConnection }>(
            `
      SELECT DISTINCT ON (record->'connection'->>'id') record->'connection' AS connection
      FROM mcp_activity WHERE ${where[0]} ORDER BY record->'connection'->>'id',seq DESC LIMIT 200`,
            owner,
          )
        ).rows.map((r) => r.connection)
      : undefined;
    const events = (subset: Row[]) => subset.flatMap((r) => visible.get(r.id) ?? []);
    return {
      userId: user.id,
      latestChange: changes[0]?.id,
      recentChanges: q.recent ? events(recent) : undefined,
      data: events(page).filter((e) => !q.project || e.project?.id === q.project),
      connections,
      readsEnabled: service.readsEnabled,
      ...(rows.length > q.limit
        ? {
            nextCursor:
              new Date(rows[q.limit - 1].occurred_at).getTime() + '.' + rows[q.limit - 1].id,
          }
        : {}),
    };
  });

  // Invalidate only. Clients refetch through the normal authenticated route on
  // connect/reconnect and on bursts. No titles, ids or diffs travel on the stream.
  const streams = new Set<{ userId: string; close: () => void }>();
  app.get('/api/v1/agent-activity/stream', { exposeHeadRoute: false }, async (request, reply) => {
    const user = viewer(request);
    if (!request.headers.accept?.includes('text/event-stream'))
      ctx.fail(406, 'Expected an event stream');
    if ([...streams].filter((s) => s.userId === user.id).length >= 5)
      ctx.fail(429, 'Too many activity streams');
    const workspace = workspaceOf(user);
    const sessionHash = createHash('sha256')
      .update(request.cookies.trestl_session ?? '')
      .digest('hex');
    const raw = reply.raw;
    const started = Date.now();
    let checking = false;
    let changed = false;
    let pending: NodeJS.Timeout | undefined;
    const send = (value: string) => {
      if (raw.destroyed || raw.writableEnded || raw.writableNeedDrain) return close();
      raw.write(value);
    };
    const signal = (write: boolean) => {
      changed ||= write;
      pending ??= setTimeout(() => {
        pending = undefined;
        send(changed ? 'data: changed\n\n' : 'data: activity\n\n');
        changed = false;
      }, 350);
    };
    const stream = { userId: user.id, close };
    function close() {
      if (!streams.delete(stream)) return;
      clearInterval(heartbeat);
      clearTimeout(pending);
      unsubscribe();
      raw.end();
    }
    const heartbeat = setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        // Force periodic proxy re-authentication. A stream never authorizes a data fetch.
        if (Date.now() - started >= 5 * 60_000) {
          send('data: renew\n\n');
          return close();
        }
        const account = await workspaceUser(ctx.store, user.id, workspace);
        const settings = await authSettings(ctx.store);
        if (
          !account ||
          account.disabledAt ||
          (settings?.revision ?? null) !== request.authRevision ||
          (settings && settings.mode !== request.authMode)
        )
          return close();
        if (
          request.sessionMethod !== 'proxy' &&
          !(
            await ctx.db.query(
              'SELECT 1 FROM sessions WHERE hash=$1 AND user_id=$2 AND workspace_id=$3 AND expires_at>NOW()',
              [sessionHash, user.id, workspace],
            )
          ).rows.length
        )
          return close();
        send('data: heartbeat\n\n');
      } catch {
        close();
      } finally {
        checking = false;
      }
    }, 20_000).unref();
    streams.add(stream);
    const unsubscribe = service.subscribe(workspace, user.id, signal);
    raw.on('close', close);
    raw.on('error', close);
    reply.hijack();
    for (const [key, value] of Object.entries(reply.getHeaders()))
      if (value !== undefined) raw.setHeader(key, value);
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'private, no-store, no-transform',
      'X-Accel-Buffering': 'no',
    });
    send('retry: 5000\ndata: ready\n\n');
  });
  app.addHook('preClose', async () => {
    for (const s of streams) s.close();
  });
  return {
    disconnect(userId: string) {
      for (const s of streams) if (s.userId === userId) s.close();
    },
  };
}
