import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from './context.ts';
import { locked, ownerOf, type Integration } from './git-sync.ts';
import { webRoot } from './integration-provider.ts';
import type { ResourceLink, WorkItem } from '../shared/types.ts';

const hookPath = '/hooks/git/';
function hookSecret(i: Integration) {
  const key = process.env.APP_SECRET;
  if (!key || key.length < 32) return '';
  return createHmac('sha256', key)
    .update(JSON.stringify(['git-webhook', i.id, i.createdAt]))
    .digest('hex');
}
function matches(expected: string, received: unknown) {
  if (!expected || typeof received !== 'string') return false;
  const bytes = Buffer.from(received);
  return (
    bytes.length === Buffer.byteLength(expected) && timingSafeEqual(bytes, Buffer.from(expected))
  );
}
const eventSchema = z.object({
  repository: z.object({ full_name: z.string().optional() }).optional(),
  project: z.object({ path_with_namespace: z.string().optional() }).optional(),
  ref: z.string().optional(),
  deleted: z.boolean().optional(),
  after: z.string().optional(),
  action: z.string().optional(),
  object_kind: z.string().optional(),
  pull_request: z
    .object({
      number: z.number().optional(),
      title: z.string(),
      body: z.string().nullish(),
      head: z.object({ ref: z.string() }).optional(),
      state: z.string().optional(),
      draft: z.boolean().optional(),
    })
    .optional(),
  object_attributes: z
    .object({
      iid: z.number().optional(),
      title: z.string().optional(),
      description: z.string().nullish(),
      source_branch: z.string().optional(),
      state: z.string().optional(),
      draft: z.boolean().optional(),
    })
    .optional(),
  commits: z
    .array(z.object({ id: z.string(), message: z.string() }))
    .max(2048)
    .optional(),
});

function developmentLinks(i: Integration, event: z.infer<typeof eventSchema>) {
  const lab = i.provider === 'gitlab';
  const root = webRoot(i) + '/' + i.repository + (lab ? '/-' : '');
  const merge = event.object_kind === 'merge_request' ? event.object_attributes : undefined;
  const pr = event.pull_request;
  const number = pr?.number ?? merge?.iid;
  const links: { text: string; url: string; title: string; review?: boolean }[] = [];
  if (number && Number.isSafeInteger(number) && number > 0) {
    links.push({
      text: [
        pr?.title,
        pr?.body,
        pr?.head?.ref,
        merge?.title,
        merge?.description,
        merge?.source_branch,
      ]
        .filter(Boolean)
        .join(' '),
      url:
        root + (lab ? '/merge_requests/' : i.provider === 'gitea' ? '/pulls/' : '/pull/') + number,
      title:
        (lab ? 'Merge request !' : 'Pull request #') +
        number +
        ' · ' +
        (pr?.title ?? merge?.title ?? '').slice(0, 150),
      review:
        !pr?.draft && !merge?.draft && ['open', 'opened'].includes(pr?.state ?? merge?.state ?? ''),
    });
  }
  if (event.ref?.startsWith('refs/heads/') && !event.deleted && !/^0+$/.test(event.after ?? '')) {
    const branch = event.ref.slice(11);
    if (
      branch &&
      branch.length < 255 &&
      !branch.split('/').some((p) => !p || p === '.' || p === '..')
    )
      links.push({
        text: branch,
        url:
          root +
          (i.provider === 'gitea' ? '/src/branch/' : '/tree/') +
          branch.split('/').map(encodeURIComponent).join('/'),
        title: 'Branch · ' + branch,
      });
  }
  for (const commit of (event.commits ?? []).slice(0, 100)) {
    if (!/^[0-9a-f]{7,64}$/i.test(commit.id)) continue;
    links.push({
      text: commit.message,
      url: root + '/commit/' + commit.id,
      title: commit.id.slice(0, 8) + ' · ' + commit.message.split('\n')[0].slice(0, 150),
    });
  }
  return links;
}

export function registerGitWebhooks(
  app: FastifyInstance,
  ctx: AppContext,
  schedule: (i: Integration) => Promise<void>,
) {
  app.get<{ Params: { id: string } }>(
    '/api/v1/integrations/:id/webhook',
    async (request, reply) => {
      const user = ctx.requireUser(request);
      const i = await ctx.store.get<Integration>('integrations', request.params.id);
      if (
        request.tokenScope ||
        user.role !== 'admin' ||
        !i?.policy ||
        !(await ctx.canProject(user, i.projectId))
      )
        ctx.fail(403, 'Administrator browser access required.');
      reply.header('Cache-Control', 'no-store');
      return { path: hookPath + i.id, secret: hookSecret(i) };
    },
  );
  // Isolate the raw body parser from browser APIs. Ignore all delivery URLs and issue
  // fields; the regular sync reads authoritative content using the saved credential.
  app.register(async (hooks) => {
    hooks.removeContentTypeParser('application/json');
    hooks.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, body, done) =>
      done(null, body),
    );
    hooks.post<{ Params: { id: string }; Body: Buffer }>(
      hookPath + ':id',
      async (request, reply) => {
        const i = await ctx.store.get<Integration>('integrations', request.params.id);
        if (!i?.policy || !Buffer.isBuffer(request.body)) ctx.fail(404, 'Webhook not found.');
        const secret = hookSecret(i);
        const mac = createHmac('sha256', secret).update(request.body).digest('hex');
        const h = request.headers;
        const valid =
          i.provider === 'github'
            ? matches('sha256=' + mac, h['x-hub-signature-256'])
            : i.provider === 'gitea'
              ? matches(mac, h['x-gitea-signature'])
              : matches(secret, h['x-gitlab-token']);
        if (!secret || !valid) ctx.fail(401, 'Webhook verification failed.');
        let json: unknown;
        try {
          json = JSON.parse(request.body.toString());
        } catch {
          ctx.fail(400, 'Invalid webhook.');
        }
        const event = eventSchema.parse(json);
        const repo =
          i.provider === 'gitlab'
            ? event.project?.path_with_namespace
            : event.repository?.full_name;
        if (repo?.toLowerCase() !== i.repository.toLowerCase())
          ctx.fail(403, 'Repository mismatch.');
        if (i.policy.development) {
          const links = developmentLinks(i, event);
          if (links.length)
            await locked(ctx, async (s) => {
              const current = await s.get<Integration>('integrations', i.id);
              if (!current?.policy?.development || current.createdAt !== i.createdAt) return;
              const owner = await ownerOf(ctx, s, i);
              const existing = await s.query<{ item: string; url: string }>(
                `SELECT data->>'itemId' AS item, data->>'url' AS url FROM entities
                 WHERE collection='links' AND data->>'url'=ANY($1::text[])`,
                [links.map((l) => l.url)],
              );
              const seen = new Set(existing.rows.map((l) => l.item + ' ' + l.url));
              const items = await s.query<{ data: WorkItem }>(
                "SELECT data FROM entities WHERE collection='items' AND data->'source'->>'integrationId'=$1",
                [i.id],
              );
              const former = new Map<string, string[]>();
              for (const row of (
                await s.query<{ item: string; identifier: string }>(
                  'SELECT item_id AS item, identifier FROM item_former_identifiers WHERE item_id=ANY($1::text[])',
                  [items.rows.map((row) => row.data.id)],
                )
              ).rows)
                former.set(row.item, [...(former.get(row.item) ?? []), row.identifier]);
              for (const { data: item } of items.rows) {
                if (
                  item.projectId !== i.projectId ||
                  !item.source?.connected ||
                  item.source.integrationId !== i.id
                )
                  continue;
                // Branches and pull requests named before a rename or move still count, and
                // `OLD-1` means `OLD-01` as in lookups.
                const names = [item.identifier, ...(former.get(item.id) ?? [])].map((name) =>
                  name.replace(/[^A-Za-z0-9]/g, '\\$&').replace(/-0*(?=[0-9]+$)/, '-0*'),
                );
                const reference = new RegExp(
                  '(?:^|[^a-z0-9_])(?:' +
                    names.join('|') +
                    '|#' +
                    item.source.number +
                    ')(?![a-z0-9_])',
                  'i',
                );
                for (const link of links) {
                  const key = item.id + ' ' + link.url;
                  if (!reference.test(link.text) || seen.has(key)) continue;
                  if (!(await ctx.canItem(owner, item.id, s))) break;
                  await s.put<ResourceLink>('links', {
                    id: ctx.id(),
                    kind: 'repository',
                    itemId: item.id,
                    projectId: null,
                    title: link.title,
                    url: link.url,
                  });
                  seen.add(key);
                  if (link.review && (item.status === 'in_progress' || item.status === 'todo')) {
                    item.status = 'in_review';
                    await s.put('items', { ...item, updatedAt: ctx.now() });
                  }
                }
              }
            });
        }
        await schedule(i);
        return reply.code(202).send({ accepted: true });
      },
    );
  });
}
