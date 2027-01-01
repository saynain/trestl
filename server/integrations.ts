import {
  backfillGitSchedule,
  claimSync,
  databaseTime,
  ownsLease,
  requestPoll,
  syncBusy,
  type SyncLease,
} from './git-coordination.ts';
import { registerGitWebhooks } from './git-webhooks.ts';
import {
  resolveGitCredential,
  forgetBinding,
  origins,
  providerOptions,
  migrateGitConnections,
  ownGitConnection,
  registerGitConnections,
  type GitConnection,
} from './git-connections.ts';
import { invalidateGitHubCredential } from './github-app.ts';
import { providerNames, type ProjectRepository, type SyncNotice } from '../shared/git.ts';
import {
  applyRemote,
  cleanText,
  flushBinding,
  forgetItem,
  identity,
  issueSource,
  jobs,
  locked,
  mappingId as remoteKey,
  ownerOf,
  queueIssue,
  resolveJob,
  userMap,
  writer,
  type Integration,
  type ImportedIssue,
} from './git-sync.ts';
import { sameWorkspace, workspaceOf, workspaceUser } from './workspaces.ts';
import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Activity, Project, ResourceLink, User, WorkItem } from '../shared/types.ts';
import type { AppContext } from './context.ts';
import { nextItemIdentifier } from './item-identifiers.ts';
import { makeStore } from './db.ts';
import {
  encryptToken,
  fetchRepository,
  validateSource,
  ProviderRequestError,
  type Provider,
  type SourceIssue,
} from './integration-provider.ts';

interface ImportedComment {
  id: string;
  itemId: string;
  activityId: string;
}
interface SyncResult {
  imported: number;
  updated: number;
  comments: number;
  integration: ReturnType<typeof sanitize>;
}
const policySchema = z
  .object({
    twoWay: z.boolean(),
    syncState: z.boolean().default(false),
    syncLabels: z.boolean().default(false),
    syncAssignees: z.boolean().default(false),
    label: z.string().trim().max(100).default(''),
    includeClosed: z.boolean().default(false),
    defaultDestination: z.boolean().default(false),
    development: z.boolean().default(false),
  })
  .strict()
  .refine(
    (p) => p.twoWay || !(p.syncLabels || p.syncState || p.syncAssignees || p.defaultDestination),
    'Enable two-way sync to send changes.',
  );
const createSchema = z.object({
  policy: policySchema.optional(),
  provider: z.enum(['github', 'gitea', 'gitlab']).optional(),
  name: z.string().trim().min(1).max(100),
  baseUrl: z.string().max(2000).optional(),
  repository: z.string().trim().max(300),
  projectId: z.string().min(1).max(200),
  token: z.string().trim().min(1).max(4096).optional(),
  connectionId: z.string().min(1).max(200).optional(),
});
function sanitize(integration: Integration) {
  const { encryptedToken: _token, ...publicFields } = integration;
  return { ...publicFields, configured: true };
}
/** Upgrade imported records in place without network access or per-item queries. */
export async function backfillIssueSources(ctx: AppContext) {
  await ctx.db.transaction(async (db) => {
    const store = makeStore(db);
    await db.query(
      "SELECT id FROM entities WHERE collection='system' AND id='mutation-lock' FOR UPDATE",
    );
    await backfillGitSchedule(store);
    const integrations = new Map(
      (await store.list<Integration>('integrations')).map((row) => [row.id, row]),
    );
    // Only load missing sources and old unscoped keys on startup. A new
    // replica should not copy the workspace's entire item and activity history.
    const scoped = [...integrations.values()].filter((i) => i.id !== identity(i)).map((i) => i.id);
    const issues = await db.query<{ mapping: ImportedIssue; item: WorkItem | null }>(
      `SELECT m.data AS mapping, i.data AS item FROM entities m
       LEFT JOIN entities i ON i.collection='items' AND i.id=m.data->>'itemId'
         AND i.data->>'source' IS NULL AND i.data->>'externalUrl' IS NOT NULL
       WHERE m.collection='importedIssues' AND (i.id IS NOT NULL OR
         (m.data->>'integrationId'=ANY($1::text[]) AND strpos(m.id, ':')=0))`,
      [scoped],
    );
    for (const { mapping, item } of issues.rows) {
      const integration = integrations.get(mapping.integrationId);
      if (integration && mapping.remoteId) {
        const id = remoteKey(integration, mapping.remoteId);
        if (mapping.id !== id && mapping.id === identity(integration, mapping.remoteId)) {
          if (!(await store.get('importedIssues', id)))
            await store.put('importedIssues', { ...mapping, id });
          await store.remove('importedIssues', mapping.id);
        }
      }
      if (mapping.removed || !item || item.source || !item.externalUrl) continue;
      let url: URL;
      try {
        url = new URL(item.externalUrl);
      } catch {
        continue;
      }
      const match = url.pathname.match(/\/([^/]+)\/([^/]+)\/issues\/(\d+)\/?$/);
      if (!match || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
        continue;
      item.source = {
        provider: integration?.provider ?? (url.hostname === 'github.com' ? 'github' : 'gitea'),
        integrationId: mapping.integrationId,
        repository: integration?.repository ?? `${match[1]}/${match[2]}`,
        number: Number(match[3]),
        url: item.externalUrl,
        state: mapping.sourceState === 'closed' ? 'closed' : 'open',
        lastSyncedAt: integration?.lastSyncedAt ?? null,
        connected: !!integration,
      };
      await store.put('items', item);
    }
    const comments = await db.query<{
      activity: Activity;
      source: NonNullable<WorkItem['source']>;
    }>(
      `SELECT a.data AS activity, i.data->'source' AS source FROM entities m
       JOIN entities a ON a.collection='activity' AND a.id=m.data->>'activityId'
       JOIN entities i ON i.collection='items' AND i.id=m.data->>'itemId'
       WHERE m.collection='importedComments' AND a.data->>'itemId'=i.id
         AND a.data->>'source' IS NULL AND i.data->>'source' IS NOT NULL`,
    );
    for (const { activity, source } of comments.rows) {
      // Only strip the exact legacy envelope on a mapped imported comment.
      const legacy = activity.body.match(
        /^\*\*(.+)\*\* · imported from (GitHub|Gitea)\n\n([\s\S]*)$/,
      );
      if (!legacy || legacy[2].toLowerCase() !== source.provider) continue;
      await store.put('activity', {
        ...activity,
        body: legacy[3],
        source: {
          provider: source.provider,
          author: legacy[1]!.replace(/\\([\\`*_{}[\]()#+.!<>|~-])/g, '$1'),
        },
      });
    }
  });
}

/** Legacy imports remain read-only until explicitly upgraded. */
export async function registerIntegrations(app: FastifyInstance, ctx: AppContext) {
  const allowedOrigins = (process.env.INTEGRATION_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const secret = () => process.env.APP_SECRET ?? '';
  await migrateGitConnections(ctx);
  await registerGitConnections(app, ctx);
  await backfillIssueSources(ctx);

  function admin(request: FastifyRequest): User {
    const user = ctx.requireUser(request);
    if (user.role !== 'admin' || (request.tokenScope && request.tokenScope !== 'admin'))
      ctx.fail(
        403,
        'Only workspace administrators with administrator-scoped credentials can manage repository connections.',
      );
    return user;
  }
  async function authorized(user: User, id: string): Promise<Integration> {
    const integration = await ctx.store.get<Integration>('integrations', id);
    if (!integration || !(await ctx.canProject(user, integration.projectId)))
      ctx.fail(404, 'Repository connection not found.');
    return integration;
  }

  async function applyIssues(
    lease: SyncLease,
    remote: SourceIssue[],
    credential: GitConnection,
    cursor: string,
    full: boolean,
  ): Promise<SyncResult> {
    return ctx.db.transaction(async (db) => {
      const store = makeStore(db);
      await db.query(
        "SELECT id FROM entities WHERE collection='system' AND id='mutation-lock' FOR UPDATE",
      );
      await lease.check(store);
      const integration = lease.integration;
      const locked = await db.query<{ data: Integration }>(
        'SELECT data FROM entities WHERE collection=$1 AND id=$2 FOR UPDATE',
        ['integrations', integration.id],
      );
      if (!locked.rows.length)
        ctx.fail(404, 'The repository connection was removed during synchronization.');
      if (
        locked.rows[0]!.data.connectionId !== credential.id ||
        locked.rows[0]!.data.createdAt !== integration.createdAt
      )
        ctx.fail(
          409,
          'Repository credentials changed during synchronization. Retry with the current connection.',
        );
      const currentCredential = await store.get<GitConnection>('gitConnections', credential.id);
      if (!currentCredential || currentCredential.encryptedToken !== credential.encryptedToken)
        ctx.fail(
          409,
          'Repository credentials changed during synchronization. Retry with the current connection.',
        );
      const project = await store.get<Project>('projects', integration.projectId);
      if (!project) ctx.fail(404, 'The connected project no longer exists.');
      const owner = await workspaceUser(store, integration.creatorId, workspaceOf(project));
      if (
        !owner ||
        owner.disabledAt ||
        owner.role !== 'admin' ||
        !(await ctx.canProject(owner, project.id, store))
      )
        ctx.fail(403, 'The connection owner no longer has access to this project.');
      const result = { imported: 0, updated: 0, comments: 0 };
      const accounts = await userMap(ctx, store, integration);
      const pending = await store.query<{ kind: string; key: string; item: string }>(
        `SELECT data->>'kind' AS kind,data->>'key' AS key,data->>'itemId' AS item
         FROM entities WHERE collection='gitJobs' AND data->>'integrationId'=$1`,
        [integration.id],
      );
      const creates = new Set<string>();
      const updates = new Set<string>();
      for (const job of pending.rows) {
        if (job.kind === 'create') creates.add(job.key);
        if (job.kind === 'update') updates.add(job.item);
      }
      for (const issue of remote) {
        const key =
          creates.size && issue.description.match(/<!-- trestl:([0-9a-f-]{36}) -->\s*$/)?.[1];
        if (key && creates.has(key)) continue;
        const mappingId = remoteKey(integration, issue.id);
        const mapping = await store.get<ImportedIssue>('importedIssues', mappingId);
        if (mapping?.removed || (mapping && updates.has(mapping.itemId))) continue;
        let item = mapping ? await store.get<WorkItem>('items', mapping.itemId) : null;
        if (item && !(await ctx.canItem(owner, item.id, store))) continue;
        const now = ctx.now();
        const source = issueSource(integration, issue, now);
        if (
          item &&
          (item.projectId !== project.id || item.source?.integrationId !== integration.id)
        )
          continue;
        if (mapping && !item) continue;
        if (!item) {
          item = {
            id: ctx.id(),
            identifier: await nextItemIdentifier(db, project.id, workspaceOf(project)),
            title: issue.title,
            description: cleanText(issue.description),
            projectId: project.id,
            parentId: null,
            type: issue.labels.some((label) => label.toLowerCase() === 'bug') ? 'bug' : 'task',
            status: issue.closed ? 'done' : integration.policy ? 'backlog' : 'todo',
            priority: 'none',
            assigneeId:
              issue.assignees.length === 1
                ? (accounts.assignable.get(issue.assignees[0]) ?? null)
                : null,
            dueDate: null,
            followUpDate: null,
            recurrence: null,
            labels: issue.labels,
            // Project access already limits the audience; 'private' would hide it from members.
            visibility: 'workspace',
            creatorId: integration.creatorId,
            workspaceId: workspaceOf(project),
            createdAt: now,
            updatedAt: now,
            completedAt: issue.closed ? now : null,
            position: Date.now(),
            externalUrl: issue.externalUrl,
            source,
          };
          await store.put('items', item);
          const event: Activity = {
            id: ctx.id(),
            itemId: item.id,
            userId: integration.creatorId,
            kind: 'event',
            importedFrom: { authorName: `${integration.provider} repository import` },
            body: `Imported from ${providerNames[integration.provider]} · ${integration.repository} #${issue.number}.`,
            createdAt: now,
          };
          await store.put('activity', event);
          result.imported++;
        } else if (await applyRemote(store, item, integration, issue, accounts, now))
          result.updated++;
        if (!mapping || mapping.sourceState !== source.state || mapping.remoteId !== issue.id)
          await store.put<ImportedIssue>('importedIssues', {
            id: mappingId,
            integrationId: integration.id,
            itemId: item.id,
            remoteId: issue.id,
            sourceState: source.state,
          });
        const received = new Set<string>();
        for (const comment of issue.comments) {
          const commentId = remoteKey(integration, `comment:${comment.id}`);
          received.add(commentId);
          let existing = await store.get<ImportedComment>('importedComments', commentId);
          if (!existing && commentId.includes(':')) {
            const legacyId = identity(integration, 'comment:' + comment.id);
            const legacy = await store.get<ImportedComment>('importedComments', legacyId);
            if (legacy?.itemId === item.id) {
              existing = legacy;
              await store.remove('importedComments', legacyId);
            }
          }
          const activityId = existing?.activityId ?? ctx.id();
          const body = cleanText(comment.body);
          const activity: Activity = {
            id: activityId,
            itemId: item.id,
            userId: integration.creatorId,
            kind: 'comment',
            body,
            createdAt: comment.createdAt,
            source: { provider: integration.provider, author: comment.author },
          };
          const previous = existing ? await store.get<Activity>('activity', activityId) : null;
          if (
            !previous ||
            previous.body !== body ||
            previous.source?.author !== comment.author ||
            previous.source?.provider !== integration.provider
          ) {
            await store.put('activity', activity);
            result.comments++;
          }
          if (existing?.id !== commentId || existing.itemId !== item.id)
            await store.put<ImportedComment>('importedComments', {
              id: commentId,
              itemId: item.id,
              activityId,
            });
        }
        // Mirror deleted source comments without touching locally authored discussion.
        const priorComments = (
          await db.query<{ data: ImportedComment }>(
            "SELECT data FROM entities WHERE collection='importedComments' AND data->>'itemId'=$1",
            [item.id],
          )
        ).rows.map((row) => row.data);
        for (const comment of priorComments) {
          if (!received.has(comment.id)) {
            await store.remove('activity', comment.activityId);
            await store.remove('importedComments', comment.id);
          }
        }
      }
      // Commit sync status with the items so disconnect cannot resurrect an import.
      const updated = {
        ...locked.rows[0]!.data,
        lastSyncedAt: ctx.now(),
        lastError: null,
        ...(integration.policy ? { cursor, ...(full ? { reconciledAt: cursor } : {}) } : {}),
      };
      await store.put('integrations', updated);
      await lease.polled(store);
      // Missing remote issues are retained: providers can hide issues because access changed.
      return { ...result, integration: sanitize(updated) };
    });
  }

  async function sync(lease: SyncLease, manual: boolean): Promise<SyncResult> {
    const integration = lease.integration;
    try {
      const connectionOwner = await ownerOf(ctx, ctx.store, integration);
      if (integration.policy?.twoWay) await flushBinding(ctx, lease, manual);
      const cursor = new Date(await databaseTime(ctx.db)).toISOString();
      const full =
        manual ||
        !integration.cursor ||
        !integration.reconciledAt ||
        Date.parse(cursor) - Date.parse(integration.reconciledAt) > 86400000;
      let credential = await ownGitConnection(ctx, connectionOwner, integration.connectionId ?? '');
      if (
        credential.provider !== integration.provider ||
        credential.baseUrl !== integration.baseUrl
      )
        throw new Error('Repository connection does not match its saved credentials.');
      let token: string;
      try {
        const resolved = await resolveGitCredential(ctx, credential);
        credential = resolved.connection;
        token = resolved.token;
      } catch (error) {
        if (credential.githubApp || credential.oauth || credential.githubInstallation) throw error;
        throw new Error(
          'Repository credentials could not be decrypted. Restore APP_SECRET or recreate this connection.',
        );
      }
      let issues: SourceIssue[];
      try {
        const policy = integration.policy;
        const existing = new Set(
          (
            await ctx.store.query<{ id: string }>(
              "SELECT data->>'remoteId' AS id FROM entities WHERE collection='importedIssues' AND data->>'integrationId'=$1",
              [integration.id],
            )
          ).rows.map((row) => row.id),
        );
        issues = await fetchRepository(integration, token, {
          ...providerOptions(ctx, credential),
          signal: lease.signal,
          since: full ? undefined : new Date(Date.parse(integration.cursor!) - 60000).toISOString(),
          openOnly: !!policy && !policy.includeClosed && !existing.size,
          include: (issue) =>
            !policy ||
            existing.has(issue.id) ||
            ((!issue.closed || policy.includeClosed) &&
              (!policy.label ||
                issue.labels.some((l) => l.toLowerCase() === policy.label.toLowerCase()))),
        });
      } catch (error) {
        if (
          error instanceof ProviderRequestError &&
          error.providerStatus === 401 &&
          credential.githubApp
        ) {
          await invalidateGitHubCredential(ctx, credential);
          throw new Error(
            'GitHub authorization was revoked. Reconnect GitHub in project Resources.',
          );
        }
        throw error;
      }
      // Recheck owner authorization after network work, before writing fetched content.
      const project = await ctx.store.get<Project>('projects', integration.projectId);
      const owner =
        project && (await workspaceUser(ctx.store, integration.creatorId, workspaceOf(project)));
      if (
        !owner ||
        owner.disabledAt ||
        owner.role !== 'admin' ||
        !(await ctx.canProject(owner, integration.projectId))
      )
        throw new Error('The connection owner no longer has administrator access to this project.');
      const current = await ctx.store.get<Integration>('integrations', integration.id);
      if (!current)
        throw new Error('The repository connection was removed during synchronization.');
      return await applyIssues(lease, issues, credential, cursor, full);
    } catch (error) {
      // Only known error text is persisted; provider response bodies and token values are never logged.
      const text = error instanceof Error ? error.message : 'Repository synchronization failed.';
      const message =
        /^(GitHub |Provider |Repository |Could not reach |The connection |The connected |The repository )/.test(
          text,
        )
          ? text
          : 'Repository synchronization failed. Check server configuration and database availability.';
      await locked(ctx, async (s) => {
        // A revoked or replaced worker cannot mark a newer poll failed.
        if (!(await ownsLease(s, integration.id, lease.token, true)) || lease.signal.aborted)
          return;
        await s.query(
          "UPDATE entities SET data=jsonb_set(data, '{lastError}', $3::jsonb) WHERE collection='integrations' AND id=$1 AND data->>'connectionId'=$2",
          [integration.id, integration.connectionId, JSON.stringify(message)],
        );
        await lease.polled(s);
      });
      ctx.fail(502, message);
    }
  }

  app.get('/api/v1/integrations', async (request) => {
    const user = admin(request);
    const integrations = await ctx.store.list<Integration>('integrations');
    const visible = await Promise.all(
      integrations.map(async (integration) =>
        (await ctx.canProject(user, integration.projectId)) ? sanitize(integration) : null,
      ),
    );
    return visible.filter(Boolean);
  });
  app.post('/api/v1/integrations', async (request, reply) => {
    const user = admin(request);
    const parsed = createSchema.safeParse(request.body);
    if (!parsed.success)
      ctx.fail(400, 'Provide a name, projectId, owner/repository, and saved connection.');
    const data = parsed.data;
    if (data.policy && (request.tokenScope || !data.connectionId))
      ctx.fail(403, 'Choose a saved connection in a signed-in browser.');
    const saved = data.connectionId ? await ownGitConnection(ctx, user, data.connectionId) : null;
    if (!saved && (!data.provider || !data.token))
      ctx.fail(400, 'Choose a saved connection, or provide a provider and token.');
    if (saved?.workspaceId && !sameWorkspace(saved, user)) ctx.fail(404, 'Connection not found.');
    if (
      saved &&
      (data.token ||
        (data.provider && data.provider !== saved.provider) ||
        (data.baseUrl && data.baseUrl !== saved.baseUrl))
    )
      ctx.fail(400, 'Use the provider and credentials of the saved connection.');
    if (!(await ctx.canProject(user, data.projectId))) ctx.fail(404, 'Project not found.');
    if (secret().length < 32)
      ctx.fail(
        503,
        'APP_SECRET must contain at least 32 characters before repository connections can be configured.',
      );
    let source;
    try {
      source = validateSource(
        {
          provider: saved?.provider ?? data.provider!,
          baseUrl:
            saved?.baseUrl ??
            (data.baseUrl || (data.provider === 'github' ? 'https://api.github.com' : '')),
          repository: data.repository,
        },
        saved ? origins(saved) : allowedOrigins,
      );
    } catch (error) {
      ctx.fail(400, error instanceof Error ? error.message : 'Invalid repository configuration.');
    }
    const originalId =
      workspaceOf(user) === 'default'
        ? identity(source)
        : createHash('sha256')
            .update(`${workspaceOf(user)}:${identity(source)}`)
            .digest('hex');
    // Reconnecting in the original project resumes its existing issue relationships.
    // A different project gets independent mappings, leaving the old work disconnected.
    const history = await ctx.store.query<{ project: string }>(
      "SELECT data->>'projectId' AS project FROM entities WHERE collection='items' AND data->'source'->>'integrationId'=$1 LIMIT 1",
      [originalId],
    );
    const id =
      history.rows.length && history.rows[0].project !== data.projectId
        ? createHash('sha256')
            .update(originalId + ':' + data.projectId)
            .digest('hex')
        : originalId;
    const connectionId = saved?.id ?? ctx.id();
    const credential: GitConnection = saved ?? {
      id: connectionId,
      userId: user.id,
      workspaceId: workspaceOf(user),
      provider: source.provider,
      name: data.name,
      baseUrl: source.baseUrl,
      encryptedToken: encryptToken(data.token!, secret(), connectionId),
      createdAt: ctx.now(),
      updatedAt: ctx.now(),
    };
    const integration: Integration = {
      ...source,
      ...(data.policy ? { policy: data.policy } : {}),
      id,
      name: data.name,
      projectId: data.projectId,
      creatorId: user.id,
      connectionId,
      createdAt: ctx.now(),
      lastSyncedAt: null,
      lastError: null,
    };
    await ctx.db.transaction(async (db) => {
      const store = makeStore(db);
      await db.query(
        "SELECT id FROM entities WHERE collection='system' AND id='mutation-lock' FOR UPDATE",
      );
      for (const other of await store.list<Integration>('integrations')) {
        if (identity(other) !== identity(source)) continue;
        const project = await store.get<Project>('projects', other.projectId);
        if (project && sameWorkspace(project, user))
          ctx.fail(
            409,
            'This repository already has a connection. Use views to show the same work across projects.',
          );
      }
      if (saved && !(await store.get<GitConnection>('gitConnections', saved.id)))
        ctx.fail(404, 'Git connection not found.');
      const inserted = await db.query(
        'INSERT INTO entities(collection,id,data) VALUES ($1,$2,$3::jsonb) ON CONFLICT(collection,id) DO NOTHING RETURNING id',
        ['integrations', id, JSON.stringify(integration)],
      );
      if (!inserted.rows.length) ctx.fail(409, 'This repository already has a connection.');
      await store.query('INSERT INTO git_sync_schedule(integration_id) VALUES ($1)', [id]);
      if (!saved) await store.put('gitConnections', credential);
      if (data.policy?.defaultDestination) await clearDefault(store, integration);
    });
    reply.code(201);
    return sanitize(integration);
  });
  app.delete<{ Params: { id: string } }>('/api/v1/integrations/:id', async (request, reply) => {
    const user = admin(request);
    const binding = await authorized(user, request.params.id);
    await locked(ctx, async (s) => {
      const current = await s.get<Integration>('integrations', binding.id);
      if (
        !current ||
        current.createdAt !== binding.createdAt ||
        current.projectId !== binding.projectId
      )
        ctx.fail(409, 'The repository connection changed. Reload before disconnecting.');
      if (await syncBusy(s, binding.id))
        ctx.fail(
          409,
          'Wait for the running repository synchronization before removing a connection.',
        );
      await forgetBinding(s, binding.id);
    });
    return reply.code(204).send();
  });
  app.post<{ Params: { id: string } }>('/api/v1/integrations/:id/sync', async (request) => {
    const binding = await authorized(admin(request), request.params.id);
    const lease = await claimSync(ctx.db, interval, binding);
    if (!lease)
      ctx.fail(409, 'A repository synchronization is already running. Please retry shortly.');
    return run(lease, true);
  });

  async function clearDefault(s: ReturnType<typeof makeStore>, target: Integration) {
    for (const other of await s.list<Integration>('integrations')) {
      if (
        other.projectId === target.projectId &&
        other.id !== target.id &&
        other.policy?.defaultDestination
      )
        await s.put('integrations', {
          ...other,
          policy: { ...other.policy, defaultDestination: false },
        });
    }
  }
  app.patch<{ Params: { id: string } }>('/api/v1/integrations/:id', async (request) => {
    const user = admin(request);
    if (request.tokenScope) ctx.fail(403, 'Configure synchronization in a signed-in browser.');
    const policy = policySchema.parse(request.body);
    const binding = await authorized(user, request.params.id);
    if (binding.creatorId !== user.id)
      ctx.fail(403, 'Only the connection owner may change sync permissions.');
    return locked(ctx, async (s) => {
      const current = await s.get<Integration>('integrations', binding.id);
      if (
        !current ||
        current.createdAt !== binding.createdAt ||
        (await syncBusy(s, binding.id)) ||
        (await jobs(s, 'integrationId', binding.id)).length
      )
        ctx.fail(409, 'Finish pending synchronization before changing settings.');
      if (policy.defaultDestination) await clearDefault(s, current);
      await s.query('UPDATE git_sync_schedule SET last_poll=NULL WHERE integration_id=$1', [
        current.id,
      ]);
      return sanitize(
        await s.put('integrations', { ...current, policy, cursor: undefined, lastSyncedAt: null }),
      );
    });
  });
  app.get<{ Params: { id: string } }>('/api/v1/projects/:id/repositories', async (request) => {
    const user = ctx.requireUser(request);
    if (!(await ctx.canProject(user, request.params.id))) ctx.fail(404, 'Project not found.');
    const result: ProjectRepository[] = [];
    for (const i of await ctx.store.list<Integration>('integrations')) {
      if (i.projectId !== request.params.id) continue;
      const pending = await jobs(ctx.store, 'integrationId', i.id);
      result.push({
        id: i.id,
        provider: i.provider,
        repository: i.repository,
        host: new URL(i.baseUrl).host,
        policy: i.policy,
        canWrite: !request.tokenScope && !!(await writer(ctx.store, user, i)),
        lastSyncedAt: i.lastSyncedAt,
        lastError: i.lastError ?? pending.find((j) => j.error)?.error ?? null,
        pending: pending.length,
      });
    }
    return result;
  });
  app.get<{ Params: { id: string } }>('/api/v1/items/:id/git', async (request) => {
    const user = ctx.requireUser(request);
    if (!(await ctx.canItem(user, request.params.id))) ctx.fail(404, 'Work item not found.');
    const result: SyncNotice[] = [];
    for (const j of await jobs(ctx.store, 'itemId', request.params.id)) {
      const binding = await ctx.store.get<Integration>('integrations', j.integrationId);
      if (!binding) continue;
      result.push({
        id: j.key,
        repository: binding.repository,
        kind: j.kind,
        error: j.error,
        conflict: j.conflict,
        canResolve: j.actorId === user.id || user.role === 'admin',
        body: j.actorId === user.id ? j.body : undefined,
      });
    }
    return result;
  });
  const action = z.discriminatedUnion('action', [
    z.object({ action: z.literal('publish'), repositoryId: z.string().min(1) }),
    z.object({ action: z.literal('reply'), body: z.string().trim().min(1).max(50000) }),
    z.object({ action: z.literal('unlink') }),
    z.object({
      action: z.literal('resolve'),
      id: z.string(),
      choice: z.enum(['retry', 'remote', 'local', 'cancel']),
    }),
  ]);
  app.post<{ Params: { id: string } }>('/api/v1/items/:id/git', async (request) => {
    const user = ctx.requireUser(request);
    if (request.tokenScope) ctx.fail(403, 'Use a signed-in browser to manage repository changes.');
    const input = action
      .and(z.object({ expectedRevision: z.number().int().nonnegative(), requestId: z.uuid() }))
      .parse(request.body);
    return locked(ctx, async (s) => {
      const item = await s.get<WorkItem>('items', request.params.id);
      if (!item || !(await ctx.canItem(user, item.id, s))) ctx.fail(404, 'Work item not found.');
      const receipt = user.id + ':' + input.requestId;
      const fingerprint = createHash('sha256')
        .update(JSON.stringify([item.id, input]))
        .digest('hex');
      const prior = await s.get<{ fingerprint: string }>('gitReceipts', receipt);
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          ctx.fail(409, 'This request ID was already used for a different change.');
        return { accepted: true };
      }
      if ((item.revision ?? 0) !== input.expectedRevision)
        ctx.fail(409, 'Work item changed. Reload before sharing.');
      if (input.action === 'resolve') await resolveJob(ctx, s, user, item, input.id, input.choice);
      else if (input.action === 'unlink') {
        if (!item.source || (item.creatorId !== user.id && user.role !== 'admin'))
          ctx.fail(403, 'Only the creator or an administrator can unlink an issue.');
        await forgetItem(ctx, s, item);
        // Keep the old discussion and a navigable link, independent of any future publication.
        await s.query(
          "DELETE FROM entities WHERE collection='importedComments' AND data->>'itemId'=$1",
          [item.id],
        );
        if (
          !(await s.list<ResourceLink>('links')).some(
            (link) => link.itemId === item.id && link.url === item.source!.url,
          )
        )
          await s.put<ResourceLink>('links', {
            id: ctx.id(),
            itemId: item.id,
            projectId: null,
            kind: 'repository',
            title: item.source.repository + '#' + item.source.number,
            url: item.source.url,
          });
        await s.put('items', {
          ...item,
          source: undefined,
          externalUrl: null,
          updatedAt: ctx.now(),
        });
      } else if (input.action === 'publish') {
        await queueIssue(ctx, s, user, item, { publish: input.repositoryId, browser: true });
      } else {
        if (!item.source?.connected) ctx.fail(409, 'Connect to an issue before replying.');
        await queueIssue(ctx, s, user, item, { comment: input.body, browser: true });
      }
      await s.put('gitReceipts', { id: receipt, fingerprint });
      return { accepted: true };
    });
  });
  registerGitWebhooks(app, ctx, (i) => requestPoll(ctx.db, i));
  const interval = Number(process.env.INTEGRATION_SYNC_INTERVAL_MS ?? 0);
  async function run(lease: SyncLease, manual = false) {
    lease.start();
    try {
      if (lease.inbound) return await sync(lease, manual);
      await flushBinding(ctx, lease);
    } finally {
      await lease.release();
    }
  }

  // Keep the worker pool bounded. Multiple application processes can each
  // claim a different repository without keeping a connection open per job.
  const running = new Map<SyncLease, Promise<unknown>>();
  let stopped = false;
  let ticking: Promise<void> | undefined;
  async function tick() {
    for (let slots = 4 - running.size; !stopped && slots > 0; slots--) {
      const lease = await claimSync(ctx.db, interval);
      if (!lease) return;
      if (stopped) return lease.release();
      const task = run(lease)
        .catch(() =>
          app.log.warn('Repository sync could not finish. Check the connection in Resources.'),
        )
        .finally(() => running.delete(lease));
      running.set(lease, task);
    }
  }
  const timer = setInterval(() => {
    if (!ticking && !stopped)
      ticking = tick()
        .catch(() => app.log.warn('Could not claim pending Git changes.'))
        .finally(() => {
          ticking = undefined;
        });
  }, 2000);
  timer.unref();
  app.addHook('onClose', async () => {
    stopped = true;
    clearInterval(timer);
    for (const lease of running.keys()) lease.cancel();
    await ticking;
    await Promise.allSettled(running.values());
  });
}
