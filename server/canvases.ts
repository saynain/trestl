import {
  canvasLinks,
  detachRemovedElements,
  linkTargetVisible,
  linkTargetReader,
  removeCanvasLinks,
} from './canvas-links.ts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from './context.ts';
import type { Database, Store } from './db.ts';
import type { CanvasCollection, ProjectCanvas, User } from '../shared/types.ts';
import { sameWorkspace, workspaceOf } from './workspaces.ts';
import { canvasBodyLimit, canvasScene } from './canvas-scene.ts';
export { canvasBodyLimit, canvasScene, canvasElement, canvasFile } from './canvas-scene.ts';

// Native files contain editor preferences we do not persist in shared scenes.
export const excalidrawDocument = z
  .object({
    type: z.literal('excalidraw'),
    elements: z.array(z.unknown()),
    appState: z
      .object({
        viewBackgroundColor: z.string().max(100).optional(),
        gridSize: z.number().positive().nullable().optional(),
      })
      .default({}),
    files: z.record(z.string(), z.unknown()).default({}),
  })
  .transform(({ elements, appState, files }) => ({ elements, appState, files }))
  .pipe(canvasScene);

const title = z.string().trim().min(1).max(240);
const collectionId = z.string().uuid().nullable();
const create = z
  .object({
    title,
    defaultView: z.enum(['drawing', 'map']).optional(),
    copyLinksFrom: z.uuid().optional(),
    scene: canvasScene.optional(),
    collectionId: collectionId.optional(),
  })
  .strict();
const revision = z.number().int().nonnegative().max(2147483646);
const update = z
  .object({
    title: title.optional(),
    scene: canvasScene.optional(),
    collectionId: collectionId.optional(),
    expectedRevision: revision,
  })
  .strict()
  .refine(
    (v) => v.title !== undefined || v.scene !== undefined || v.collectionId !== undefined,
    'Provide a title, scene, or collection',
  );

export function registerCanvases(
  app: FastifyInstance,
  ctx: AppContext,
  mutate: <T>(fn: (store: Store, tx: Database) => Promise<T>) => Promise<T>,
) {
  const checked = async (store: Store, user: User, projectId: string, canvasId?: string) => {
    if (!(await ctx.canProject(user, projectId, store))) ctx.fail(404, 'Project not found');
    if (!canvasId) return;
    const canvas = await store.get<ProjectCanvas>('canvases', canvasId);
    if (!canvas || canvas.projectId !== projectId || !sameWorkspace(user, canvas))
      ctx.fail(404, 'Canvas not found');
    return canvas!;
  };
  type Params = { projectId: string; canvasId: string };
  const checkedCollection = async (store: Store, user: User, projectId: string, id: string) => {
    await checked(store, user, projectId);
    const collection = await store.get<CanvasCollection>('canvasCollections', id);
    if (!collection || collection.projectId !== projectId || !sameWorkspace(user, collection))
      ctx.fail(404, 'Collection not found');
    return collection!;
  };
  const listCollections = async (projectId: string, user: User, db = ctx.db) => {
    const result = await db.query<{ data: CanvasCollection }>(
      "SELECT data FROM entities WHERE collection='canvasCollections' AND data->>'projectId'=$1 ORDER BY lower(data->>'name'), id",
      [projectId],
    );
    return result.rows.map((row) => row.data).filter((c) => sameWorkspace(user, c));
  };
  const uniqueName = async (
    db: Database,
    projectId: string,
    user: User,
    name: string,
    id?: string,
  ) => {
    if (
      (await listCollections(projectId, user, db)).some(
        (c) => c.id !== id && c.name.toLowerCase() === name.toLowerCase(),
      )
    )
      ctx.fail(409, 'A collection with that name already exists.');
  };
  const collectionName = z.string().trim().min(1).max(100);
  const collectionBase = '/api/v1/projects/:projectId/canvas-collections';
  type CollectionParams = { projectId: string; collectionId: string };
  app.get<{ Params: CollectionParams }>(collectionBase, async (request) => {
    const user = ctx.requireUser(request);
    await checked(ctx.store, user, request.params.projectId);
    return { data: await listCollections(request.params.projectId, user) };
  });
  app.post<{ Params: CollectionParams }>(collectionBase, async (request, reply) => {
    const user = ctx.requireUser(request),
      input = z.object({ name: collectionName }).strict().parse(request.body);
    const result = await mutate(async (store, tx) => {
      await checked(store, user, request.params.projectId);
      await uniqueName(tx, request.params.projectId, user, input.name);
      return store.put<CanvasCollection>('canvasCollections', {
        id: ctx.id(),
        projectId: request.params.projectId,
        workspaceId: workspaceOf(user),
        name: input.name,
        revision: 1,
        createdAt: ctx.now(),
        updatedAt: ctx.now(),
      });
    });
    return reply.code(201).send(result);
  });
  app.patch<{ Params: CollectionParams }>(`${collectionBase}/:collectionId`, async (request) => {
    const user = ctx.requireUser(request),
      input = z
        .object({ name: collectionName, expectedRevision: revision })
        .strict()
        .parse(request.body);
    return mutate(async (store, tx) => {
      const collection = await checkedCollection(
        store,
        user,
        request.params.projectId,
        request.params.collectionId,
      );
      if (collection.revision !== input.expectedRevision)
        ctx.fail(409, 'This collection changed elsewhere. Refresh and try again.');
      await uniqueName(tx, request.params.projectId, user, input.name, collection.id);
      return store.put('canvasCollections', {
        ...collection,
        name: input.name,
        revision: collection.revision + 1,
        updatedAt: ctx.now(),
      });
    });
  });
  app.delete<{ Params: CollectionParams }>(
    `${collectionBase}/:collectionId`,
    async (request, reply) => {
      const user = ctx.requireUser(request),
        input = z.object({ expectedRevision: revision }).strict().parse(request.body);
      await mutate(async (store, tx) => {
        const collection = await checkedCollection(
          store,
          user,
          request.params.projectId,
          request.params.collectionId,
        );
        if (collection.revision !== input.expectedRevision)
          ctx.fail(409, 'This collection changed elsewhere. Refresh and try again.');
        const members = await tx.query<{ id: string }>(
          "SELECT id FROM entities WHERE collection='canvases' AND data->>'projectId'=$1 AND data->>'collectionId'=$2",
          [collection.projectId, collection.id],
        );
        for (const { id } of members.rows) {
          const canvas = (await checked(store, user, collection.projectId, id))!;
          await store.put('canvases', {
            ...canvas,
            collectionId: null,
            revision: canvas.revision + 1,
            updatedBy: user.id,
            updatedAt: ctx.now(),
          });
        }
        await store.remove('canvasCollections', collection.id);
      });
      return reply.code(204).send();
    },
  );
  const base = '/api/v1/projects/:projectId/canvases';
  app.get<{ Params: Params }>(base, async (request) => {
    const user = ctx.requireUser(request);
    await checked(ctx.store, user, request.params.projectId);
    // Project-filtered metadata only: never load every canvas scene into bootstrap or lists.
    const result = await ctx.db.query<{ data: Omit<ProjectCanvas, 'scene'> }>(
      "SELECT data - 'scene' AS data FROM entities WHERE collection='canvases' AND data->>'projectId'=$1 ORDER BY data->>'updatedAt' DESC, id",
      [request.params.projectId],
    );
    return { data: result.rows.map((row) => row.data).filter((c) => sameWorkspace(user, c)) };
  });
  const createCanvas = async (user: User, projectId: string, input: z.infer<typeof create>) =>
    mutate(async (store) => {
      await checked(store, user, projectId);
      if (input.collectionId) await checkedCollection(store, user, projectId, input.collectionId);
      const canvasId = ctx.id();
      let copied = false;
      if (input.copyLinksFrom) {
        await checked(store, user, projectId, input.copyLinksFrom);
        const elements = new Set(
          input.scene?.elements.filter((e) => !e.isDeleted).map((e) => e.id),
        );
        const targets = linkTargetReader(store);
        for (const link of await canvasLinks(store, input.copyLinksFrom)) {
          if (
            elements.has(link.elementId) &&
            (await linkTargetVisible(ctx, targets, user, projectId, link))
          ) {
            await store.put('canvasLinks', { ...link, id: ctx.id(), canvasId });
            copied = true;
          }
        }
      }
      return store.put<ProjectCanvas>('canvases', {
        id: canvasId,
        ...(input.defaultView ? { defaultView: input.defaultView } : {}),
        ...(copied ? { linksRevision: 1 } : {}),
        projectId,
        workspaceId: workspaceOf(user),
        title: input.title,
        collectionId: input.collectionId ?? null,
        scene: input.scene ?? { elements: [], appState: {}, files: {} },
        revision: 1,
        createdBy: user.id,
        updatedBy: user.id,
        createdAt: ctx.now(),
        updatedAt: ctx.now(),
      });
    });
  app.post<{ Params: Params }>(base, { bodyLimit: canvasBodyLimit }, async (request, reply) => {
    const canvas = await createCanvas(
      ctx.requireUser(request),
      request.params.projectId,
      create.parse(request.body),
    );
    return reply.code(201).send(canvas);
  });
  app.post<{ Params: Params }>(
    `${base}/import`,
    { bodyLimit: canvasBodyLimit },
    async (request, reply) => {
      const user = ctx.requireUser(request);
      const input = z
        .object({ title, document: excalidrawDocument, collectionId: collectionId.optional() })
        .strict()
        .parse(request.body);
      const canvas = await createCanvas(user, request.params.projectId, {
        title: input.title,
        scene: input.document,
        collectionId: input.collectionId,
      });
      return reply.code(201).send(canvas);
    },
  );
  app.get<{ Params: Params }>(`${base}/:canvasId/show`, async (request) => {
    const canvas = (await checked(
      ctx.store,
      ctx.requireUser(request),
      request.params.projectId,
      request.params.canvasId,
    ))!;
    const query = new URLSearchParams({ tab: `canvases/${canvas.id}` });
    return {
      id: canvas.id,
      title: canvas.title,
      revision: canvas.revision,
      url: `/#/project/${encodeURIComponent(canvas.projectId)}?${query}`,
    };
  });
  app.get<{ Params: Params }>(`${base}/:canvasId`, async (request) =>
    checked(ctx.store, ctx.requireUser(request), request.params.projectId, request.params.canvasId),
  );
  app.patch<{ Params: Params }>(
    `${base}/:canvasId`,
    { bodyLimit: canvasBodyLimit },
    async (request) => {
      const user = ctx.requireUser(request),
        input = update.parse(request.body);
      return mutate(async (store, tx) => {
        const canvas = (await checked(
          store,
          user,
          request.params.projectId,
          request.params.canvasId,
        ))!;
        if (canvas.revision !== input.expectedRevision)
          ctx.fail(
            409,
            'This canvas changed elsewhere. Save your work as a copy or reload the latest version.',
          );
        if (input.collectionId)
          await checkedCollection(store, user, request.params.projectId, input.collectionId);
        const detached = input.scene && (await detachRemovedElements(store, canvas, input.scene));
        return store.put('canvases', {
          ...canvas,
          ...(detached ? { linksRevision: canvas.revision + 1 } : {}),
          title: input.title ?? canvas.title,
          scene: input.scene ?? canvas.scene,
          collectionId:
            input.collectionId === undefined ? (canvas.collectionId ?? null) : input.collectionId,
          revision: canvas.revision + 1,
          updatedBy: user.id,
          updatedAt: ctx.now(),
        });
      });
    },
  );
  app.delete<{ Params: Params }>(`${base}/:canvasId`, async (request, reply) => {
    const user = ctx.requireUser(request);
    const input = z.object({ expectedRevision: revision }).strict().parse(request.body);
    await mutate(async (store, tx) => {
      const canvas = (await checked(
        store,
        user,
        request.params.projectId,
        request.params.canvasId,
      ))!;
      if (canvas.revision !== input.expectedRevision)
        ctx.fail(409, 'This canvas changed elsewhere. Reload before deleting it.');
      await removeCanvasLinks(store, 'canvas', canvas.id);
      await store.remove('canvases', canvas.id);
    });
    return reply.code(204).send();
  });
}
