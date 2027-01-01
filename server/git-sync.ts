import { createHash, randomUUID } from 'node:crypto';
import type { RepositoryPolicy, SyncNotice } from '../shared/git.ts';
import type { Activity, Project, User, WorkItem } from '../shared/types.ts';
import type { AppContext } from './context.ts';
import { makeStore, type Store } from './db.ts';
import { type GitConnection, providerOptions, resolveGitCredential } from './git-connections.ts';
import {
  ProviderRequestError,
  repositoryClient,
  type IssueEdit,
  type RepositorySource,
  type SourceIssue,
} from './integration-provider.ts';
import { databaseTime, ownsLease, type SyncLease } from './git-coordination.ts';
import { sameWorkspace, workspaceOf, workspaceUser } from './workspaces.ts';

export interface Integration extends RepositorySource {
  id: string;
  name: string;
  projectId: string;
  creatorId: string;
  encryptedToken?: string;
  connectionId?: string;
  createdAt: string;
  lastSyncedAt: string | null;
  lastError: string | null;
  policy?: RepositoryPolicy;
  cursor?: string;
  reconciledAt?: string;
}
export interface ImportedIssue {
  id: string;
  integrationId: string;
  itemId: string;
  remoteId: string;
  sourceState: string;
  removed?: boolean;
}
interface Job {
  id: string;
  key: string;
  itemId: string;
  integrationId: string;
  actorId: string;
  connectionId: string;
  kind: SyncNotice['kind'];
  before: IssueEdit;
  edit: IssueEdit;
  body?: string;
  error?: string;
  conflict?: IssueEdit;
  attempts: number;
  retryAt: number;
  sendingLease?: string;
  sendingUntil?: number; // Existing jobs from before repository leases.
}
export function identity(source: RepositorySource, remoteId = '') {
  return createHash('sha256')
    .update([source.provider, source.baseUrl, source.repository.toLowerCase(), remoteId].join('\n'))
    .digest('hex');
}
export function mappingId(integration: Integration, remoteId: string) {
  // Original single-workspace imports retain their existing mapping keys.
  return integration.id === identity(integration)
    ? identity(integration, remoteId)
    : integration.id + ':' + remoteId;
}
export async function locked<T>(ctx: AppContext, fn: (s: Store) => Promise<T>) {
  return ctx.db.transaction(async (db) => {
    await db.query(
      "SELECT id FROM entities WHERE collection='system' AND id='mutation-lock' FOR UPDATE",
    );
    return fn(makeStore(db));
  });
}
export async function ownerOf(ctx: AppContext, s: Store, i: Integration) {
  const project = await s.get<Project>('projects', i.projectId);
  const owner = project && (await workspaceUser(s, i.creatorId, workspaceOf(project)));
  if (
    !project ||
    !owner ||
    owner.disabledAt ||
    owner.role !== 'admin' ||
    !(await ctx.canProject(owner, i.projectId, s))
  )
    ctx.fail(403, 'The connection owner no longer has access to this project.');
  return owner;
}
export function account(c: GitConnection) {
  return (
    c.githubApp?.login ??
    (c.oauth?.provider === 'gitlab' ? String(c.oauth.accountId) : c.oauth?.login)
  );
}
/** Repository logins and the people they belong to. */
export interface Accounts {
  /** Everyone linked, so a current assignee is still recognized after losing project access. */
  known: Map<string, string>;
  /** Only people who can open the project, and so may be assigned its items. */
  assignable: Map<string, string>;
}
export async function userMap(ctx: AppContext, s: Store, i: Integration): Promise<Accounts> {
  const known = new Map<string, string>();
  const assignable = new Map<string, string>();
  const result = { known, assignable };
  if (!i.policy?.syncAssignees) return result;
  const project = await s.get<Project>('projects', i.projectId);
  if (!project) return result;
  const ambiguous = new Set<string>();
  for (const connection of await s.list<GitConnection>('gitConnections')) {
    const login = account(connection);
    if (
      !login ||
      !sameWorkspace(connection, project) ||
      connection.baseUrl !== i.baseUrl ||
      connection.provider !== i.provider ||
      connection.githubApp?.reconnectRequired
    )
      continue;
    const member = await workspaceUser(s, connection.userId, workspaceOf(project));
    if (!member || member.disabledAt) continue;
    if (known.has(login) && known.get(login) !== connection.userId) ambiguous.add(login);
    known.set(login, connection.userId);
    if (await ctx.canProject(member, project.id, s)) assignable.set(login, connection.userId);
  }
  for (const key of ambiguous) {
    known.delete(key);
    assignable.delete(key);
  }
  return result;
}
export async function writer(s: Store, user: User, i: Integration) {
  if (!i.policy?.twoWay || !i.connectionId) return null;
  const bound = await s.get<GitConnection>('gitConnections', i.connectionId);
  if (!bound || !sameWorkspace(bound, user)) return null;
  if (bound.userId === user.id || bound.shared) return bound;
  // Never impersonate the owner of a personal import.
  const choices = (await s.list<GitConnection>('gitConnections')).filter(
    (c) =>
      c.userId === user.id &&
      !!account(c) &&
      sameWorkspace(c, user) &&
      c.provider === i.provider &&
      c.baseUrl === i.baseUrl &&
      !c.githubApp?.reconnectRequired,
  );
  return choices.length === 1 ? choices[0] : null;
}
async function checkAudience(
  ctx: AppContext,
  s: Store,
  item: WorkItem,
  i: Integration,
  user: User,
) {
  if (
    !i.policy?.twoWay ||
    item.projectId !== i.projectId ||
    !sameWorkspace(item, user) ||
    !(await ctx.canProject(user, i.projectId, s))
  )
    ctx.fail(403, 'Choose a two-way repository in this project.');
  let current: WorkItem | null = item;
  const seen = new Set<string>();
  while (current) {
    if (
      current.visibility === 'private' ||
      current.projectId !== i.projectId ||
      seen.has(current.id)
    )
      ctx.fail(
        409,
        'Private work and work under a private or unrelated parent must stay in Trestl.',
      );
    seen.add(current.id);
    if (!current.parentId) break;
    current = await s.get<WorkItem>('items', current.parentId);
    if (!current) ctx.fail(409, 'Parent work item is unavailable.');
  }
}
function validateText(ctx: AppContext, text?: string) {
  if (text && /\/api\/v1\/images\/|#\/mention\//i.test(text))
    ctx.fail(
      400,
      'Remove Trestl-only images and mentions before sharing this text with a repository.',
    );
}
const terminal = (i: WorkItem) => i.status === 'done' || i.status === 'canceled';
const equal = (a: unknown, b: unknown) =>
  JSON.stringify(Array.isArray(a) ? [...a].sort() : a) ===
  JSON.stringify(Array.isArray(b) ? [...b].sort() : b);
export async function jobs(s: Store, field: 'itemId' | 'integrationId', id: string) {
  return (
    await s.query<{ data: Job }>(
      "SELECT data FROM entities WHERE collection='gitJobs' AND data->>$1=$2 ORDER BY id",
      [field, id],
    )
  ).rows.map((r) => r.data);
}
async function sending(s: Store, job: Job) {
  return job.sendingLease
    ? ownsLease(s, job.integrationId, job.sendingLease)
    : !!job.sendingUntil && job.sendingUntil > (await databaseTime(s));
}
export async function forgetItem(ctx: AppContext, s: Store, item: WorkItem) {
  for (const job of await jobs(s, 'itemId', item.id)) {
    if (await sending(s, job)) ctx.fail(409, 'Wait for repository synchronization to finish.');
    await s.remove('gitJobs', job.id);
  }
  await s.query(
    "UPDATE entities SET data=jsonb_set(data,'{removed}','true') WHERE collection='importedIssues' AND data->>'itemId'=$1",
    [item.id],
  );
}
export async function queueIssue(
  ctx: AppContext,
  s: Store,
  user: User,
  item: WorkItem,
  opts: { publish?: string; old?: WorkItem; comment?: string; browser: boolean },
) {
  const { old, comment, publish } = opts;
  const existing = await s.get<Job>('gitJobs', item.id);
  const binding = publish ?? item.source?.integrationId ?? existing?.integrationId;
  if (!binding) return;
  const i = await s.get<Integration>('integrations', binding);
  const textChanged = old && (item.title !== old.title || item.description !== old.description);
  if (!i?.policy?.twoWay || (!publish && !existing && !item.source?.connected)) {
    if (publish || comment || textChanged)
      ctx.fail(409, 'This source repository is read-only or disconnected.');
    return;
  }
  if (publish && (item.source || existing || item.externalUrl))
    ctx.fail(409, 'This item already has a source or a pending publication.');
  if (old && (item.projectId !== old.projectId || item.visibility !== old.visibility))
    ctx.fail(409, 'Unlink the repository issue before moving it or changing its visibility.');
  const { policy } = i;
  const before: IssueEdit = {},
    edit: IssueEdit = {};
  if (!comment) {
    if (!old || old.title !== item.title) {
      edit.title = item.title;
      if (old) before.title = old.title;
    }
    if (!old || old.description !== item.description) {
      edit.description = item.description;
      if (old) before.description = old.description;
    }
    if (policy.syncState && (!old || terminal(old) !== terminal(item))) {
      edit.closed = terminal(item);
      if (old) before.closed = item.source ? item.source.state === 'closed' : terminal(old);
    }
    if (policy.syncLabels && (!old || !equal(old.labels, item.labels))) {
      if (item.labels.some((l) => l.includes(',')))
        ctx.fail(400, 'Synced labels cannot contain commas.');
      edit.labels = item.labels;
      if (old) before.labels = old.labels;
    }
    if (policy.syncAssignees && (!old || old.assigneeId !== item.assigneeId)) {
      const { known, assignable } = await userMap(ctx, s, i);
      const assignment = (id: string | null, accounts: Map<string, string>) => {
        const names = [...accounts].filter(([, u]) => u === id);
        return names.length === 1 ? [names[0][0]] : id ? undefined : [];
      };
      const next = assignment(item.assigneeId, assignable);
      if (next) {
        edit.assignees = next;
        if (old) before.assignees = assignment(old.assigneeId, known) ?? [];
      }
    }
    if (!Object.keys(edit).length) return;
  }
  if (!opts.browser)
    ctx.fail(
      403,
      'Edit repository fields from Trestl in a browser. Internal notes and local planning remain available.',
    );
  await checkAudience(ctx, s, item, i, user);
  validateText(ctx, comment ?? edit.description);
  validateText(ctx, edit.title);
  const connection = await writer(s, user, i);
  if (!connection) ctx.fail(403, 'Connect your own Git account before writing to this repository.');
  if (existing && !comment) {
    if (
      publish ||
      existing.actorId !== user.id ||
      existing.conflict ||
      (existing.kind === 'create' && existing.attempts > 0) ||
      (await sending(s, existing))
    )
      ctx.fail(409, 'Finish or resolve the pending repository change first.');
    return s.put<Job>('gitJobs', {
      ...existing,
      edit: { ...existing.edit, ...edit },
      before: { ...before, ...existing.before },
      retryAt: 0,
      error: undefined,
    });
  }
  const key = randomUUID();
  await s.put<Job>('gitJobs', {
    id: comment ? key : item.id,
    key,
    actorId: user.id,
    connectionId: connection.id,
    itemId: item.id,
    integrationId: i.id,
    kind: comment ? 'comment' : publish ? 'create' : 'update',
    body: comment,
    before,
    edit,
    attempts: 0,
    retryAt: 0,
  });
}

export function issueSource(
  i: Integration,
  issue: SourceIssue,
  now: string,
): NonNullable<WorkItem['source']> {
  return {
    provider: i.provider,
    integrationId: i.id,
    repository: i.repository,
    number: issue.number,
    url: issue.externalUrl,
    state: issue.closed ? 'closed' : 'open',
    lastSyncedAt: now,
    connected: true,
  };
}
const marker = (key: string) => '\n\n<!-- trestl:' + key + ' -->';
export const cleanText = (body: string) =>
  body.replace(/(?:\r?\n){0,2}<!-- trestl:[0-9a-f-]{36} -->\s*$/, '');
const fields = (edit: IssueEdit) => Object.keys(edit) as (keyof IssueEdit)[];
function conflict(job: Job, remote: SourceIssue) {
  const changed: IssueEdit = {};
  for (const field of fields(job.edit)) {
    const value = field === 'description' ? cleanText(remote.description) : remote[field];
    if (!equal(value, job.edit[field]) && !equal(value, job.before[field]))
      Object.assign(changed, { [field]: value });
  }
  return changed;
}
export async function applyRemote(
  s: Store,
  item: WorkItem,
  i: Integration,
  remote: SourceIssue,
  accounts: Accounts,
  now: string,
) {
  const previous = item.source;
  const source = issueSource(i, remote, now);
  const update = {
    ...item,
    title: remote.title,
    description: cleanText(remote.description),
    externalUrl: remote.externalUrl,
    source,
  };
  if (i.policy?.syncState && previous && source.state !== previous.state) {
    if (remote.closed && !terminal(item) && !item.recurrence) {
      update.status = 'done';
      update.completedAt = now;
    } else if (!remote.closed && terminal(item)) {
      update.status = 'backlog';
      update.completedAt = null;
    }
  }
  if (i.policy?.syncLabels) update.labels = remote.labels;
  if (i.policy?.syncAssignees) {
    const [login] = remote.assignees;
    if (remote.assignees.length === 1 && accounts.assignable.has(login))
      update.assigneeId = accounts.assignable.get(login)!;
    if (
      !remote.assignees.length &&
      item.assigneeId &&
      [...accounts.known.values()].includes(item.assigneeId)
    )
      update.assigneeId = null;
  }
  const changed =
    update.title !== item.title ||
    update.description !== item.description ||
    update.externalUrl !== item.externalUrl ||
    update.status !== item.status ||
    update.assigneeId !== item.assigneeId ||
    !equal(update.labels, item.labels) ||
    previous?.state !== source.state ||
    !previous.connected ||
    previous.integrationId !== i.id;
  if (changed) await s.put('items', { ...update, updatedAt: now });
  else
    await s.query(
      "UPDATE entities SET data=jsonb_set(data,'{source,lastSyncedAt}',to_jsonb($2::text)) WHERE collection='items' AND id=$1",
      [item.id, now],
    );
  return changed;
}
async function validateJob(ctx: AppContext, s: Store, i: Integration, job: Job) {
  const current = await s.get<Integration>('integrations', i.id);
  if (
    !current ||
    current.createdAt !== i.createdAt ||
    !current.policy?.twoWay ||
    current.connectionId !== i.connectionId
  )
    ctx.fail(409, 'Repository connection changed.');
  const owner = await ownerOf(ctx, s, current);
  const item = await s.get<WorkItem>('items', job.itemId);
  const actor = await workspaceUser(s, job.actorId, workspaceOf(owner));
  if (
    !actor ||
    actor.disabledAt ||
    !item ||
    !(await ctx.canItem(actor, item.id, s)) ||
    !(await ctx.canItem(owner, item.id, s)) ||
    (job.kind === 'create'
      ? !!item.source
      : !item.source?.connected || item.source.integrationId !== i.id)
  )
    ctx.fail(403, 'Repository work item is no longer accessible.');
  await checkAudience(ctx, s, item, current, actor);
  const connection = await writer(s, actor, current);
  if (!connection || connection.id !== job.connectionId)
    ctx.fail(403, 'Repository permissions changed.');
  return { connection, item };
}
async function flush(ctx: AppContext, lease: SyncLease, original: Job) {
  const i = lease.integration;
  const job = await locked(ctx, async (s) => {
    await lease.check(s);
    const row = await s.get<Job>('gitJobs', original.id);
    if (!row || row.key !== original.key || row.conflict || (await sending(s, row))) return;
    return s.put<Job>('gitJobs', {
      ...row,
      attempts: row.attempts + 1,
      sendingLease: lease.token,
      sendingUntil: undefined,
    });
  });
  if (!job) return;
  let collisions: IssueEdit | undefined;
  try {
    const { connection, item } = await validateJob(ctx, ctx.store, i, job);
    const resolved = await resolveGitCredential(ctx, connection, i.repository);
    const client = repositoryClient(i, resolved.token, {
      ...providerOptions(ctx, connection),
      signal: lease.signal,
      beforeWrite: async () => {
        await validateJob(ctx, ctx.store, i, job);
        await lease.check();
      },
    });
    const suffix = marker(job.key);
    let remote: SourceIssue;
    let reply: SourceIssue['comments'][number] | undefined;
    // A lost POST response must never cause a blind second publication.
    if (job.kind === 'create') {
      let found: SourceIssue | undefined;
      if (job.attempts > 1) {
        for await (const issue of client.list())
          if (issue.description.trimEnd().endsWith(suffix.trim())) {
            found = issue;
            break;
          }
      }
      remote =
        found ??
        (await client.save({ ...job.edit, description: (job.edit.description ?? '') + suffix }));
      if (job.edit.closed && !remote.closed) remote = await client.save({ closed: true }, remote);
    } else {
      remote = await client.get(item.source!.number);
      const mapping = await ctx.store.get<ImportedIssue>('importedIssues', mappingId(i, remote.id));
      if (mapping?.itemId !== item.id || mapping.removed)
        throw new Error('Repository issue was replaced or transferred.');
      if (job.kind === 'comment') {
        if (job.attempts > 1)
          reply = (await client.comments(remote.number)).find((c) =>
            c.body.trimEnd().endsWith(suffix.trim()),
          );
        reply ??= await client.reply(remote.number, job.body + suffix);
      } else {
        const changed = conflict(job, remote);
        if (fields(changed).length) {
          collisions = changed;
          throw new Error(
            'Repository fields changed on both sides. Compare versions before continuing.',
          );
        }
        const patch: IssueEdit = {};
        for (const field of fields(job.edit))
          if (
            !equal(
              field === 'description' ? cleanText(remote.description) : remote[field],
              job.edit[field],
            )
          )
            Object.assign(patch, { [field]: job.edit[field] });
        if (fields(patch).length) {
          remote = await client.save(patch, remote);
          for (const field of fields(patch)) {
            const value = field === 'description' ? cleanText(remote.description) : remote[field];
            if (!equal(value, patch[field])) {
              collisions ??= {};
              Object.assign(collisions, { [field]: value });
            }
          }
          if (collisions)
            throw new Error('Provider did not accept all changes. Compare the saved fields.');
        }
      }
    }
    await locked(ctx, async (s) => {
      await lease.check(s);
      if ((await s.get<Job>('gitJobs', job.id))?.sendingLease !== lease.token) return;
      const { item } = await validateJob(ctx, s, i, job);
      if (reply) {
        const id = mappingId(i, 'comment:' + reply.id);
        const activityId =
          (await s.get<{ activityId: string }>('importedComments', id))?.activityId ?? ctx.id();
        await s.put<Activity>('activity', {
          id: activityId,
          itemId: item.id,
          userId: job.actorId,
          kind: 'comment',
          body: cleanText(reply.body),
          createdAt: reply.createdAt,
          source: { provider: i.provider, author: reply.author },
        });
        await s.put('importedComments', { id, itemId: item.id, activityId });
      } else {
        const id = mappingId(i, remote.id);
        const prior = await s.get<ImportedIssue>('importedIssues', id);
        if (prior && prior.itemId !== item.id) ctx.fail(409, 'Repository issue is already linked.');
        await applyRemote(s, item, i, remote, await userMap(ctx, s, i), ctx.now());
        await s.put<ImportedIssue>('importedIssues', {
          id,
          integrationId: i.id,
          itemId: item.id,
          remoteId: remote.id,
          sourceState: remote.closed ? 'closed' : 'open',
        });
      }
      await s.remove('gitJobs', job.id);
    });
  } catch (e) {
    const message =
      e instanceof Error && /^(Repository |Provider |GitHub |Could not reach )/.test(e.message)
        ? e.message
        : 'Repository sync failed. Check access and reconnect if needed.';
    const manual =
      !!collisions ||
      (e instanceof ProviderRequestError && [400, 401, 403, 404, 422].includes(e.providerStatus));
    await locked(ctx, async (s) => {
      await lease.check(s);
      if ((await s.get<Job>('gitJobs', job.id))?.sendingLease === lease.token)
        await s.put<Job>('gitJobs', {
          ...job,
          sendingLease: undefined,
          error: message,
          conflict: collisions,
          retryAt: manual
            ? Number.MAX_SAFE_INTEGER
            : (await databaseTime(s)) + Math.min(3600000, 5000 * 2 ** Math.min(job.attempts, 10)),
        });
    });
  }
}
export async function flushBinding(ctx: AppContext, lease: SyncLease, manual = false) {
  // Bound each background turn so a hot repository cannot starve other work.
  const due = await ctx.db.query<{ data: Job }>(
    `SELECT data FROM entities WHERE collection='gitJobs' AND data->>'integrationId'=$1
      AND NOT (data ? 'conflict') AND ($2::boolean OR (data->>'retryAt')::bigint<=floor(extract(epoch FROM now())*1000)::bigint)
      ORDER BY (data->>'retryAt')::bigint, id LIMIT $3`,
    [lease.integration.id, manual, manual ? null : 25],
  );
  for (const { data } of due.rows) await flush(ctx, lease, data);
}
export async function resolveJob(
  ctx: AppContext,
  s: Store,
  user: User,
  item: WorkItem,
  id: string,
  choice: 'retry' | 'local' | 'remote' | 'cancel',
) {
  const job = (await jobs(s, 'itemId', item.id)).find((change) => change.key === id);
  if (!job || job.itemId !== item.id || (job.actorId !== user.id && user.role !== 'admin'))
    ctx.fail(404, 'Change not found.');
  if (await sending(s, job)) ctx.fail(409, 'Synchronization is running.');
  if (choice === 'cancel' && job.kind !== 'update') return s.remove('gitJobs', job.id);
  if (choice === 'retry' && !job.conflict)
    return s.put<Job>('gitJobs', { ...job, retryAt: 0, error: undefined });
  if (!job.conflict || !['local', 'remote'].includes(choice))
    ctx.fail(409, 'Reload the latest sync status.');
  if (choice === 'local' && job.actorId !== user.id)
    ctx.fail(403, 'Only the author may resend their edits.');
  const edit = { ...job.edit };
  if (choice === 'remote') {
    for (const field of fields(job.conflict)) delete edit[field];
    if (job.conflict.title !== undefined) item.title = job.conflict.title;
    if (job.conflict.description !== undefined) item.description = job.conflict.description;
    if (job.conflict.labels !== undefined) item.labels = job.conflict.labels;
    if (job.conflict.assignees) {
      const binding = await s.get<Integration>('integrations', job.integrationId);
      if (binding)
        item.assigneeId =
          (await userMap(ctx, s, binding)).assignable.get(job.conflict.assignees[0]) ?? null;
    }
    await s.put('items', { ...item, updatedAt: ctx.now() });
  }
  if (!fields(edit).length) return s.remove('gitJobs', job.id);
  return s.put<Job>('gitJobs', {
    ...job,
    edit,
    before: { ...job.before, ...job.conflict },
    conflict: undefined,
    retryAt: 0,
    error: undefined,
  });
}
