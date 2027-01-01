import { AsyncLocalStorage } from 'node:async_hooks';
import type { FastifyInstance } from 'fastify';
import type { AgentChange, AgentEvent, AgentOutcome } from '../../shared/agent-activity.ts';
import type { WorkItem } from '../../shared/types.ts';
import type { Bearer } from '../bearer.ts';
import { initializeSchema, type Database } from '../db.ts';
import { cleanName } from '../oauth/clients.ts';
import type { LiveSignals } from '../live-signals.ts';

type ActivityRecord = Pick<
  AgentEvent,
  'connection' | 'tool' | 'outcome' | 'count' | 'changes' | 'commentId' | 'activityId'
> & {
  linkId?: string;
};
interface Entry {
  workspace: string;
  actor: string;
  at: string;
  itemId?: string;
  projectId?: string;
  record: ActivityRecord;
}

interface Call {
  entry: Entry;
  committed: boolean;
  replayed: boolean;
}

// Only the MCP tool runner establishes this context. Neither headers, clientInfo,
// JSON-RPC ids nor a shared token can turn a direct REST request into MCP activity.
const current = new AsyncLocalStorage<Call>();
export const inMcpTool = () => current.getStore() !== undefined;

const values = [
  'status',
  'priority',
  'type',
  'startDate',
  'dueDate',
  'followUpDate',
  'visibility',
] as const;
const flags = [
  'title',
  'description',
  'labels',
  'assigneeId',
  'projectId',
  'milestoneId',
  'parentId',
  'identifier',
] as const;
export function recordTarget(item: WorkItem) {
  const entry = current.getStore()?.entry;
  if (!entry) return;
  entry.itemId = item.id;
  entry.projectId = item.projectId ?? undefined;
}
export function recordHistory(activityId: string) {
  const call = current.getStore();
  if (call) call.entry.record.activityId = activityId;
}
export function recordItem(item: WorkItem, before?: WorkItem) {
  const entry = current.getStore()?.entry;
  if (!entry) return;
  recordTarget(item);
  const changes: AgentChange[] = [];
  if (before) {
    for (const field of values) {
      if (before[field] !== item[field])
        changes.push({ field, before: before[field], after: item[field] });
    }
    for (const field of flags) {
      if (JSON.stringify(before[field]) !== JSON.stringify(item[field])) changes.push({ field });
    }
  } else changes.push({ field: 'created' });
  entry.record.changes = changes;
}
export function recordEffect(
  field: 'comment' | 'pullRequest' | 'recurring' | 'canvasLinks',
  id?: string,
) {
  const record = current.getStore()?.entry.record;
  if (!record) return;
  (record.changes ??= []).push({ field });
  if (field === 'comment') record.commentId = id;
  if (field === 'pullRequest') record.linkId = id;
}
export function recordReplay(item: WorkItem) {
  const call = current.getStore();
  if (!call) return;
  call.replayed = true;
  recordTarget(item);
}

async function insert(db: Database, entries: Entry[]) {
  // Single round trip for a batch of diagnostics. No entity writes or bootstrap invalidation.
  await db.query(
    `INSERT INTO mcp_activity(workspace_id,user_id,occurred_at,item_id,project_id,changed,record)
    SELECT workspace,actor,stamp,item,project,record->>'outcome'='changed',record FROM
    jsonb_to_recordset($1::jsonb) AS r(workspace text, actor text, stamp timestamptz, item text, project text, record jsonb)`,
    [
      JSON.stringify(
        entries.map((e) => ({
          workspace: e.workspace,
          actor: e.actor,
          stamp: e.at,
          item: e.itemId,
          project: e.projectId,
          record: e.record,
        })),
      ),
    ],
  );
}

type Owner = { workspace_id: string; user_id: string };
export async function pruneActivity(db: Database, limit: number, active?: Owner[]) {
  // The age index covers idle accounts. Check capacity at startup and then only
  // for accounts with new activity, using the ordered index rather than ranking
  // everyone's entire history each minute. Each delete has a fixed upper bound.
  const expired = await db.query(`DELETE FROM mcp_activity WHERE seq IN
    (SELECT seq FROM mcp_activity WHERE occurred_at < NOW() - INTERVAL '30 days' ORDER BY occurred_at LIMIT 5000) RETURNING seq`);
  const owners =
    active ??
    (await db.query<Owner>('SELECT DISTINCT workspace_id,user_id FROM mcp_activity')).rows;
  const remaining: Owner[] = [];
  for (const owner of owners) {
    const deleted = await db.query(
      `DELETE FROM mcp_activity WHERE seq IN (
         SELECT seq FROM mcp_activity WHERE workspace_id=$1 AND user_id=$2
         ORDER BY changed DESC,occurred_at DESC,seq DESC
         OFFSET $3 LIMIT 5000) RETURNING seq`,
      [owner.workspace_id, owner.user_id, limit],
    );
    if (deleted.rows.length === 5000) remaining.push(owner);
  }
  return { remaining, more: remaining.length > 0 || expired.rows.length === 5000 };
}

export type ActivityService = Awaited<ReturnType<typeof createActivityService>>;
export async function createActivityService(
  app: FastifyInstance,
  db: Database,
  signals: LiveSignals['activity'],
) {
  const cap = Number(process.env.MCP_ACTIVITY_LIMIT ?? 50000);
  if (!Number.isSafeInteger(cap) || cap < 1)
    throw new Error('MCP_ACTIVITY_LIMIT must be a positive integer');
  const readsEnabled = process.env.MCP_ACTIVITY_READS !== 'false';
  await initializeSchema(db, async (tx) => {
    await tx.query(`CREATE TABLE IF NOT EXISTS mcp_activity (
    seq BIGSERIAL PRIMARY KEY, workspace_id TEXT NOT NULL, user_id TEXT NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL, item_id TEXT, project_id TEXT,
    changed BOOLEAN NOT NULL, record JSONB NOT NULL)`);
    await tx.query(
      'CREATE INDEX IF NOT EXISTS mcp_activity_user ON mcp_activity(workspace_id,user_id,occurred_at DESC,seq DESC)',
    );
    await tx.query(
      'CREATE INDEX IF NOT EXISTS mcp_activity_changes ON mcp_activity(workspace_id,user_id,changed DESC,occurred_at DESC,seq DESC)',
    );
    await tx.query(
      'CREATE INDEX IF NOT EXISTS mcp_activity_item ON mcp_activity(workspace_id,user_id,item_id,occurred_at DESC,seq DESC) WHERE item_id IS NOT NULL',
    );
    await tx.query('CREATE INDEX IF NOT EXISTS mcp_activity_age ON mcp_activity(occurred_at)');
  });

  const active = new Map<string, Owner>();
  function notify(entry: Entry) {
    active.set(entry.actor, { workspace_id: entry.workspace, user_id: entry.actor });
    signals.notify(entry.workspace, entry.actor, entry.record.outcome === 'changed');
  }
  let pending: Entry[] = [];
  let flushing: Promise<void> | undefined;
  let closing = false;
  function flush() {
    if (flushing || !pending.length) return flushing;
    const batch = pending;
    pending = [];
    flushing = insert(db, batch)
      .then(() => {
        for (const entry of batch) notify(entry);
      })
      .catch(() => app.log.warn('Could not save MCP call diagnostics'))
      .finally(() => {
        flushing = undefined;
      });
    return flushing;
  }
  function enqueue(entry: Entry) {
    if (closing || pending.length >= 512) return;
    const last = pending.at(-1);
    if (
      entry.record.outcome === 'read' &&
      last?.record.outcome === 'read' &&
      last.actor === entry.actor &&
      last.workspace === entry.workspace &&
      last.record.connection.id === entry.record.connection.id &&
      last.record.tool === entry.record.tool &&
      last.projectId === entry.projectId &&
      last.itemId === entry.itemId
    ) {
      last.record.count++;
      last.at = entry.at;
    } else pending.push(entry);
    if (pending.length >= 64) void flush();
  }
  let pruning: Promise<void> | undefined;
  let cleanup: NodeJS.Timeout | undefined;
  const prune = (startup = false) => {
    if (closing) return;
    const owners = [...active.values()];
    active.clear();
    let interval = 60_000;
    pruning = pruneActivity(db, cap, startup ? undefined : owners)
      .then(({ remaining, more }) => {
        for (const owner of remaining) active.set(owner.user_id, owner);
        if (more) interval = 1000;
      })
      .catch(() => {
        for (const owner of owners) active.set(owner.user_id, owner);
        app.log.warn('Could not prune MCP history');
      })
      .finally(() => {
        if (!closing) cleanup = setTimeout(prune, interval).unref();
      });
  };
  prune(true);
  const timer = setInterval(flush, 500).unref();
  app.addHook('onClose', async () => {
    closing = true;
    clearInterval(timer);
    clearTimeout(cleanup);
    await pruning;
    await flushing;
    await flush();
  });

  function begin(workspace: string, bearer: Bearer, tool: string) {
    const entry: Entry = {
      workspace,
      actor: bearer.userId,
      at: new Date().toISOString(),
      record: {
        tool,
        count: 1,
        outcome: 'failed',
        connection: {
          id: bearer.grantId ?? bearer.tokenId!,
          name: cleanName(bearer.name, 'MCP client'),
          scope: bearer.scope,
          kind: bearer.kind === 'api' ? 'token' : (bearer.clientKind ?? 'registered'),
        },
      },
    };
    const call: Call = { entry, committed: false, replayed: false };
    return {
      run: <T>(fn: () => Promise<T>) => current.run(call, fn),
      finish(outcome: AgentOutcome, data?: { item?: WorkItem; project?: { id: string } }) {
        if (call.committed || (outcome === 'read' && !readsEnabled)) return;
        entry.record.outcome = call.replayed ? 'replayed' : outcome;
        entry.at = new Date().toISOString();
        // Failed calls never record an unverified target, attempted changes or raw errors.
        if (outcome === 'read') {
          entry.itemId = data?.item?.id;
          entry.projectId = data?.item?.projectId ?? data?.project?.id ?? entry.projectId;
        } else if (!call.replayed && outcome !== 'unchanged') {
          delete entry.itemId;
          delete entry.projectId;
        }
        delete entry.record.changes;
        delete entry.record.commentId;
        delete entry.record.activityId;
        delete entry.record.linkId;
        enqueue(entry);
      },
    };
  }

  async function mutate<T>(fn: (tx: Database) => Promise<T>) {
    const call = current.getStore();
    if (!call) return db.transaction(fn);
    const result = await db.transaction(async (tx) => {
      const value = await fn(tx);
      if (!call.replayed && call.entry.record.changes?.length) {
        call.entry.record.outcome = 'changed';
        call.entry.at = new Date().toISOString();
        await insert(tx, [call.entry]);
      }
      return value;
    });
    if (call.entry.record.outcome === 'changed') {
      call.committed = true;
      notify(call.entry);
    }
    return result;
  }
  return { begin, mutate, subscribe: signals.subscribe, readsEnabled };
}

/** Scope a list/search to a project only after the server resolved its canonical id. */
export function recordProject(projectId: string | undefined) {
  const call = current.getStore();
  if (call && projectId && projectId !== 'null') call.entry.projectId = projectId;
}
