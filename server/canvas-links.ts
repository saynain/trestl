import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type {
  CanvasLink,
  CanvasScene,
  Milestone,
  ProjectCanvas,
  User,
  WorkItem,
} from '../shared/types.ts';
import type { AppContext } from './context.ts';
import { makeStore, type Database, type Store } from './db.ts';
import { canvasBodyLimit, canvasElement, canvasScene } from './canvas-scene.ts';
import { sameWorkspace, workspaceOf } from './workspaces.ts';

const elementId = z.string().min(1).max(200);
const title = z.string().trim().min(1).max(240);
const action = z.discriminatedUnion('kind', [
  z.strictObject({ elementId, kind: z.enum(['item', 'milestone']), targetId: z.uuid() }),
  z.strictObject({
    elementId,
    kind: z.literal('createItem'),
    title,
    milestoneId: z.uuid().nullish(),
    parentElementId: elementId.optional(),
  }),
  z.strictObject({
    elementId,
    kind: z.literal('createMilestone'),
    title,
    dueDate: z.iso.date().nullish(),
  }),
  z.strictObject({ elementId, kind: z.literal('unlink'), linkId: z.uuid() }),
]);
export const canvasLinkBody = z.strictObject({
  expectedRevision: z.number().int().positive(),
  actions: z.array(action).min(1).max(200),
  // New labels and their connectors only. Existing elements are never replaced.
  placement: z.array(canvasElement).min(1).max(400).optional(),
});

export async function canvasLinks(store: Store, canvasId: string) {
  const result = await store.query<{ data: CanvasLink }>(
    "SELECT data FROM entities WHERE collection='canvasLinks' AND data->>'canvasId'=$1",
    [canvasId],
  );
  return result.rows.map((row) => row.data);
}

/** Drawing edits can detach links, never mutate their work. Avoid extra SQL during drags. */
export async function detachRemovedElements(
  store: Store,
  current: ProjectCanvas,
  next: CanvasScene,
) {
  if (!current.linksRevision) return;
  const active = new Set(next.elements.filter((e) => !e.isDeleted).map((e) => e.id));
  if (!current.scene.elements.some((e) => !e.isDeleted && !active.has(e.id))) return;
  let removed = false;
  for (const link of await canvasLinks(store, current.id)) {
    if (active.has(link.elementId)) continue;
    await store.remove('canvasLinks', link.id);
    removed = true;
  }
  return removed;
}

async function invalidateCanvases(store: Store, removed: { canvasId: string }[]) {
  for (const id of new Set(removed.map((row) => row.canvasId))) {
    const canvas = await store.get<ProjectCanvas>('canvases', id);
    if (!canvas) continue;
    const revision = canvas.revision + 1;
    await store.put('canvases', { ...canvas, revision, linksRevision: revision });
  }
}

// Early versions of recurring Undo could remove an occurrence but leave its
// canvas link behind. Only repair truly missing records, never hidden ones.
export async function repairMissingCanvasTargets(db: Database) {
  const missing = `collection='canvasLinks' AND data->>'kind'='item' AND NOT EXISTS (
    SELECT 1 FROM entities i WHERE i.collection='items' AND i.id=l.data->>'targetId'
  )`;
  if (!(await db.query(`SELECT 1 FROM entities l WHERE ${missing} LIMIT 1`)).rows.length) return;
  await db.transaction(async (tx) => {
    await tx.query(
      "SELECT id FROM entities WHERE collection='system' AND id='mutation-lock' FOR UPDATE",
    );
    const deleted = await tx.query<{ canvasId: string }>(
      `DELETE FROM entities l WHERE ${missing} RETURNING data->>'canvasId' AS "canvasId"`,
    );
    await invalidateCanvases(makeStore(tx), deleted.rows);
  });
}

export async function removeCanvasLinks(
  store: Store,
  kind: CanvasLink['kind'] | 'canvas',
  id: string,
) {
  if (kind === 'canvas') {
    await store.query(
      "DELETE FROM entities WHERE collection='canvasLinks' AND data->>'canvasId'=$1",
      [id],
    );
  } else {
    const deleted = await store.query<{ canvasId: string }>(
      `DELETE FROM entities WHERE collection='canvasLinks' AND data->>'kind'=$1 AND data->>'targetId'=$2 RETURNING data->>'canvasId' AS "canvasId"`,
      [kind, id],
    );
    await invalidateCanvases(store, deleted.rows);
    return deleted.rows.length;
  }
}

// Reuse ancestor and project reads only while this locked batch is active.
// Keep the normal visibility checks, including ancestors outside the project.
export function linkTargetReader(store: Store): Store {
  const rows = new Map<string, Map<string, unknown>>();
  return {
    ...store,
    async get<T>(collection: string, id: string): Promise<T | null> {
      let byId = rows.get(collection);
      if (!byId) {
        byId = new Map();
        rows.set(collection, byId);
      }
      if (!byId.has(id)) byId.set(id, await store.get<T>(collection, id));
      return byId.get(id) as T | null;
    },
  };
}

export async function linkTargetVisible(
  ctx: AppContext,
  store: Store,
  user: User,
  projectId: string,
  link: Pick<CanvasLink, 'kind' | 'targetId'>,
) {
  if (link.kind === 'milestone')
    return (await store.get<Milestone>('milestones', link.targetId))?.projectId === projectId;
  return (
    (await store.get<WorkItem>('items', link.targetId))?.projectId === projectId &&
    (await ctx.canItem(user, link.targetId, store))
  );
}

// Validate the new subtree against the acknowledged scene. Derive reverse
// bindings here so a client can never overwrite a concurrent parent edit.
function placeElements(
  ctx: AppContext,
  canvas: ProjectCanvas,
  input: z.infer<typeof canvasLinkBody>,
): CanvasScene {
  const { placement, actions } = input;
  if (!placement) return canvas.scene;
  const fresh = new Map(placement.map((e) => [e.id, e]));
  const existing = new Map(canvas.scene.elements.map((e) => [e.id, e]));
  const parents = new Map<string, string | null>();
  for (const op of actions) {
    if (op.kind !== 'item' && op.kind !== 'milestone')
      return ctx.fail(400, 'Only existing work can be placed.');
    const label = fresh.get(op.elementId);
    const info = (
      label?.customData as { trestlMap?: { parentId?: unknown; idea?: unknown } } | undefined
    )?.trestlMap;
    const parent = info?.parentId;
    if (
      !label ||
      label.type !== 'text' ||
      info?.idea !== true ||
      label.text !== (op.kind === 'item' ? 'Work item' : 'Milestone') ||
      !(
        parent === null ||
        (typeof parent === 'string' &&
          (parents.has(parent) || (existing.has(parent) && !existing.get(parent)?.isDeleted)))
      )
    )
      return ctx.fail(400, 'Choose a new label and an available parent for each placement.');
    parents.set(label.id, parent);
  }
  const connected = new Set<string>();
  const bindings = new Map<string, string[]>();
  for (const el of placement) {
    if (existing.has(el.id) || el.isDeleted) return ctx.fail(400, 'Place new shapes only.');
    if (parents.has(el.id)) continue;
    const start = (el.startBinding as { elementId?: string } | undefined)?.elementId;
    const end = (el.endBinding as { elementId?: string } | undefined)?.elementId;
    if (
      el.type !== 'arrow' ||
      !(el.customData as { trestlBranch?: boolean } | undefined)?.trestlBranch ||
      !start ||
      !end ||
      parents.get(end) !== start ||
      connected.has(end)
    )
      return ctx.fail(400, 'Choose a valid branch connector.');
    connected.add(end);
    if (existing.has(start)) {
      const arrows = bindings.get(start) ?? [];
      arrows.push(el.id);
      bindings.set(start, arrows);
    }
  }
  const elements = canvas.scene.elements.map((el) => {
    const added = bindings.get(el.id);
    if (!added) return el;
    const boundElements = Array.isArray(el.boundElements) ? el.boundElements : [];
    return {
      ...el,
      version: (Number(el.version) || 0) + 1,
      versionNonce: Math.floor(Math.random() * 2147483647),
      updated: Date.now(),
      boundElements: [...boundElements, ...added.map((id) => ({ id, type: 'arrow' }))],
    };
  });
  const scene = { ...canvas.scene, elements: [...elements, ...placement] };
  if (Buffer.byteLength(JSON.stringify({ title: canvas.title, scene })) > canvasBodyLimit - 1024)
    return ctx.fail(
      413,
      'This canvas exceeds the 8 MB limit. Choose fewer items or remove large images.',
    );
  return canvasScene.parse(scene);
}

export function registerCanvasLinks(
  app: FastifyInstance,
  ctx: AppContext,
  mutate: <T>(fn: (store: Store, tx: Database) => Promise<T>) => Promise<T>,
  createItem: (
    s: Store,
    tx: Database,
    user: User,
    input: {
      title: string;
      projectId: string;
      milestoneId: string | null;
      parentId: string | null;
    },
    validatedParents: ReadonlySet<string>,
  ) => Promise<WorkItem>,
) {
  app.post<{ Params: { projectId: string; canvasId: string } }>(
    '/api/v1/projects/:projectId/canvases/:canvasId/links',
    { bodyLimit: canvasBodyLimit },
    async (request, reply) => {
      const user = ctx.requireUser(request);
      const { projectId, canvasId } = request.params;
      const input = canvasLinkBody.parse(request.body);
      const { expectedRevision, actions, placement } = input;
      const result = await mutate(async (s, tx) => {
        const canvas = await s.get<ProjectCanvas>('canvases', canvasId);
        if (
          !canvas ||
          canvas.projectId !== projectId ||
          !sameWorkspace(user, canvas) ||
          !(await ctx.canProject(user, projectId, s))
        )
          return ctx.fail(404, 'Canvas not found');
        // Placement only appends new elements. Validate them against the current
        // drawing, tolerating peer edits but never a changed set of links.
        const canAppend =
          placement &&
          expectedRevision < canvas.revision &&
          expectedRevision >= (canvas.linksRevision ?? 0);
        if (canvas.revision !== expectedRevision && !canAppend)
          return ctx.fail(409, 'The canvas changed. Review the latest drawing and try again.');
        const links = new Map((await canvasLinks(s, canvasId)).map((l) => [l.elementId, l]));
        const scene = placeElements(ctx, canvas, input);
        const placed = placement ? new Set([...links.values()].map((l) => l.targetId)) : undefined;
        const nodes = new Set(scene.elements.filter((e) => !e.isDeleted).map((e) => e.id));
        // Only echo submitted shape IDs. Never send a private target or link ID.
        const unavailableElementIds = actions
          .filter(
            (op) => op.kind !== 'unlink' && nodes.has(op.elementId) && links.has(op.elementId),
          )
          .map((op) => op.elementId);
        if (unavailableElementIds.length) return { unavailableElementIds };
        const touched = new Set<string>();
        const validatedParents = new Set<string>();
        const targets = linkTargetReader(s);
        for (const op of actions) {
          if (!nodes.has(op.elementId)) return ctx.fail(400, 'Choose an existing canvas element');
          if (touched.has(op.elementId)) return ctx.fail(400, 'Choose each shape once');
          touched.add(op.elementId);
          const previous = links.get(op.elementId);
          if (op.kind === 'unlink') {
            if (
              !previous ||
              previous.id !== op.linkId ||
              !(await linkTargetVisible(ctx, targets, user, projectId, previous))
            )
              return ctx.fail(404, 'Canvas link not found');
            await s.remove('canvasLinks', previous.id);
            links.delete(op.elementId);
            continue;
          }
          let targetId: string;
          let kind: CanvasLink['kind'];
          if (op.kind === 'createItem') {
            const parent = op.parentElementId && links.get(op.parentElementId);
            if (
              op.parentElementId !== undefined &&
              (!parent ||
                parent.kind !== 'item' ||
                (!validatedParents.has(parent.targetId) &&
                  !(await linkTargetVisible(ctx, targets, user, projectId, parent))))
            )
              return ctx.fail(400, 'Choose a linked parent work item or create its parent first');
            if (parent) validatedParents.add(parent.targetId);
            const item = await createItem(
              s,
              tx,
              user,
              {
                title: op.title,
                projectId,
                milestoneId: op.milestoneId ?? null,
                parentId: parent ? parent.targetId : null,
              },
              validatedParents,
            );
            validatedParents.add(item.id);
            targetId = item.id;
            kind = 'item';
          } else if (op.kind === 'createMilestone') {
            const milestone = await s.put<Milestone>('milestones', {
              id: ctx.id(),
              projectId,
              title: op.title,
              dueDate: op.dueDate ?? null,
              completed: false,
              revision: 1,
            });
            targetId = milestone.id;
            kind = 'milestone';
          } else {
            if (!(await linkTargetVisible(ctx, targets, user, projectId, op)))
              return ctx.fail(404, 'Choose accessible work in this project');
            if (placed?.has(op.targetId))
              return ctx.fail(
                409,
                'This work is already on the sketch. Review the updated selection.',
              );
            placed?.add(op.targetId);
            targetId = op.targetId;
            kind = op.kind;
          }
          const link = await s.put<CanvasLink>('canvasLinks', {
            id: ctx.id(),
            canvasId,
            workspaceId: workspaceOf(user),
            elementId: op.elementId,
            kind,
            targetId,
          });
          links.set(op.elementId, link);
        }
        // Bump once even for a branch. A retry with the same revision cannot create duplicate work.
        const revision = canvas.revision + 1;
        const saved = await s.put<ProjectCanvas>('canvases', {
          ...canvas,
          scene,
          revision,
          linksRevision: revision,
          updatedAt: ctx.now(),
          updatedBy: user.id,
        });
        return { revision, ...(placement ? { canvas: saved } : {}) };
      });
      if (result.unavailableElementIds)
        return reply.code(409).send({
          error: 'conflict',
          message:
            'Some shapes are already linked. Review the available ideas before trying again.',
          unavailableElementIds: result.unavailableElementIds,
        });
      return result;
    },
  );
}
