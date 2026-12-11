/**
 * MCP Apps (extension `io.modelcontextprotocol/ui`): three tools that hosts render as
 * interactive views, and the `ui://` resources that hold the views.
 *
 * Each view is assembled from the plain files in `views/` into one self-contained HTML
 * document: inline style and script, no network requests (the default app CSP forbids
 * them). The `structuredContent` shapes below are the contract with the view scripts.
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  allProjects,
  defineTool,
  itemLine,
  itemPage,
  itemRef,
  pageInput,
  people,
  projectRef,
  readItem,
  resolveProject,
  statusLabel,
  statusSchema,
  summary,
  workItemSchema,
  workItemSummarySchema,
  ToolFailure,
  type ToolDefinition,
} from './tools.ts';

export const appMimeType = 'text/html;profile=mcp-app';
export const appExtension = 'io.modelcontextprotocol/ui';

export const views = [
  { name: 'work-item', title: 'Trestl work item', uri: 'ui://trestl/work-item.html' },
  { name: 'ready-work', title: 'Trestl ready work', uri: 'ui://trestl/ready-work.html' },
  { name: 'board', title: 'Trestl project board', uri: 'ui://trestl/board.html' },
] as const;
type ViewName = (typeof views)[number]['name'];
const uriOf = (name: ViewName) => views.find((view) => view.name === name)!.uri;

// ---- structuredContent contracts ----------------------------------------------------------
const projectRefSchema = z.object({
  id: z.string(),
  key: z.string(),
  name: z.string(),
  color: z.string(),
});
const viewerIdSchema = z
  .string()
  .describe('The current user: items assigned to this ID are claimed by the viewer');
const peopleSchema = z.record(z.string(), z.string()).describe('User ID → name');
const commentSchema = z.object({
  id: z.string(),
  authorId: z.string(),
  author: z.string(),
  body: z.string(),
  createdAt: z.string(),
});
/** `show_work_item`: the item, its project, the last five comments and the people named. */
export const workItemViewSchema = z.object({
  item: workItemSchema,
  project: projectRefSchema.nullable(),
  comments: z.array(commentSchema),
  people: peopleSchema,
  webUrl: z.string(),
  canWrite: z.boolean(),
  viewerId: viewerIdSchema,
});
/** `show_ready_work`: ready items (summaries) and the projects they belong to. */
export const readyWorkViewSchema = z.object({
  items: z.array(workItemSummarySchema),
  projects: z
    .record(z.string(), z.object({ key: z.string(), name: z.string(), color: z.string() }))
    .describe('Project ID → key, name, color'),
  nextCursor: z.string().optional(),
  webUrl: z.string(),
  canWrite: z.boolean(),
  viewerId: viewerIdSchema,
});
/** `show_project_board`: one column per status, in workflow order. */
export const boardViewSchema = z.object({
  project: projectRefSchema,
  columns: z.array(
    z.object({
      status: statusSchema,
      label: z.string(),
      items: z.array(workItemSummarySchema),
      /** Items in this status; `items` holds at most the first 100. */
      total: z.number(),
    }),
  ),
  people: peopleSchema,
  webUrl: z.string(),
  canWrite: z.boolean(),
  viewerId: viewerIdSchema,
});
export type WorkItemView = z.infer<typeof workItemViewSchema>;
export type ReadyWorkView = z.infer<typeof readyWorkViewSchema>;
export type BoardView = z.infer<typeof boardViewSchema>;

const uiMeta = (name: ViewName) => ({
  ui: { resourceUri: uriOf(name), visibility: ['model', 'app'] },
  // The flat key is the legacy form some hosts still read.
  'ui/resourceUri': uriOf(name),
});
const projectColor = (project: { color?: string }) => project.color || '#7d8792';
const workflow = ['backlog', 'todo', 'in_progress', 'in_review', 'done', 'canceled'] as const;
const boardColumnLimit = 100;

export const appTools: ToolDefinition[] = [
  defineTool({
    name: 'show_work_item',
    title: 'Show a work item',
    description:
      'Show one work item as an interactive card the user can read and act on (status, claim, comment). Use get_work_item when you only need the data.',
    write: false,
    input: z.object({ item: itemRef }).strict(),
    output: workItemViewSchema,
    _meta: uiMeta('work-item'),
    async run(input, { api, canWrite, viewerId, webUrl }) {
      const detail = await readItem(api, input.item);
      const names = await people(api);
      const item = detail.item;
      const project = item.projectId
        ? (await allProjects(api)).find((p) => p.id === item.projectId)
        : undefined;
      const comments = detail.activity
        .filter((entry) => entry.kind === 'comment')
        .slice(-5)
        .map((entry) => ({
          id: entry.id,
          authorId: entry.userId,
          author:
            entry.source?.author ??
            entry.importedFrom?.authorName ??
            names[entry.userId] ??
            'Unknown person',
          body: entry.body,
          createdAt: entry.createdAt,
        }));
      const named = new Set([item.assigneeId, item.creatorId, ...comments.map((c) => c.authorId)]);
      const data: WorkItemView = {
        item: { ...item },
        project: project
          ? { id: project.id, key: project.key, name: project.name, color: projectColor(project) }
          : null,
        comments,
        people: Object.fromEntries(Object.entries(names).filter(([id]) => named.has(id))),
        webUrl: webUrl(`#/item/${item.id}`),
        canWrite,
        viewerId,
      };
      const assignee = item.assigneeId ? (names[item.assigneeId] ?? 'Unknown person') : 'nobody';
      return {
        data,
        text: `${itemLine(item)}. Project ${project ? project.key : 'personal inbox'}, assigned to ${assignee}. Shown to the user as a card; call get_work_item for the description and activity.`,
      };
    },
  }),
  defineTool({
    name: 'show_ready_work',
    title: 'Show ready work',
    description:
      'Show the work that is ready to pick up as an interactive list the user can claim from. Use list_ready_work when you only need the data.',
    write: false,
    input: z
      .object({ project: projectRef.optional(), limit: pageInput.limit, cursor: pageInput.cursor })
      .strict(),
    output: readyWorkViewSchema,
    _meta: uiMeta('ready-work'),
    async run(input, { api, canWrite, viewerId, webUrl }) {
      const projectId =
        input.project === undefined
          ? undefined
          : ((await resolveProject(api, input.project))?.id ?? 'null');
      const page = await itemPage(api, 'items/ready', {
        projectId,
        limit: input.limit ?? 25,
        cursor: input.cursor,
      });
      const used = new Set(page.data.map((item) => item.projectId));
      const projects = Object.fromEntries(
        (await allProjects(api))
          .filter((p) => used.has(p.id))
          .map((p) => [p.id, { key: p.key, name: p.name, color: projectColor(p) }]),
      );
      const data: ReadyWorkView = {
        items: page.data,
        projects,
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
        webUrl: webUrl('#/'),
        canWrite,
        viewerId,
      };
      return {
        data,
        text: page.data.length
          ? `${page.data.length} ready item${page.data.length === 1 ? '' : 's'}${page.nextCursor ? ' (more available)' : ''}, shown to the user as a list:\n${page.data.map((item) => `- ${itemLine(item)}`).join('\n')}`
          : 'No work is ready right now.',
      };
    },
  }),
  defineTool({
    name: 'show_project_board',
    title: 'Show a project board',
    description:
      "Show a project's work items as a board with one column per status. The user can open cards and change their status.",
    write: false,
    input: z.object({ project: projectRef }).strict(),
    output: boardViewSchema,
    _meta: uiMeta('board'),
    async run(input, { api, canWrite, viewerId, webUrl }) {
      const project = await resolveProject(api, input.project);
      if (!project) throw new ToolFailure('The personal inbox has no board. Name a project.');
      const items: ReturnType<typeof summary>[] = [];
      let cursor: string | undefined;
      const seen = new Set<string>();
      do {
        if (cursor) seen.add(cursor);
        const page = await itemPage(api, 'items', { projectId: project.id, limit: 500, cursor });
        items.push(...page.data);
        cursor = page.nextCursor;
      } while (cursor && !seen.has(cursor) && items.length < 5000);
      const columns = workflow.map((status) => {
        const all = items.filter((item) => item.status === status);
        return {
          status,
          label: statusLabel(status),
          items: all.slice(0, boardColumnLimit),
          total: all.length,
        };
      });
      const names = await people(api);
      const assigned = new Set(items.map((item) => item.assigneeId));
      const data: BoardView = {
        project: {
          id: project.id,
          key: project.key,
          name: project.name,
          color: projectColor(project),
        },
        columns,
        people: Object.fromEntries(Object.entries(names).filter(([id]) => assigned.has(id))),
        webUrl: webUrl(`#/project/${project.id}`),
        canWrite,
        viewerId,
      };
      return {
        data,
        text: `${project.key} ${project.name} board, shown to the user: ${columns.map((c) => `${c.label} ${c.total}`).join(', ')}.`,
      };
    },
  }),
];

// ---- View documents -----------------------------------------------------------------------
const viewScripts: Record<ViewName, string> = {
  'work-item': 'work-item.js',
  'ready-work': 'ready-work.js',
  board: 'board.js',
};
/**
 * The views folder: `server/mcp/views` when running from source or in the Docker image,
 * `mcp-views` beside `server.cjs` in the desktop bundle (scripts/prepare-desktop.mjs).
 */
function viewsDirectory() {
  for (const candidate of ['./views/', './mcp-views/']) {
    const path = fileURLToPath(new URL(candidate, import.meta.url));
    if (existsSync(path)) return path;
  }
  return null;
}
const read = (directory: string, name: string) => {
  try {
    return readFileSync(directory + name, 'utf8');
  } catch {
    return null;
  }
};
/** Inline text must not end its own element early. */
const inline = (text: string, element: 'script' | 'style') =>
  text.replace(new RegExp(`</(${element})`, 'gi'), '<\\/$1');

function placeholder(title: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head><body><p style="font:13px system-ui,sans-serif">This view is not available in this build of Trestl.</p></body></html>`;
}
function assemble(name: ViewName) {
  const title = views.find((view) => view.name === name)!.title;
  const directory = viewsDirectory();
  if (!directory) return placeholder(title);
  const parts = ['bridge.js', 'render.js', viewScripts[name]].map((file) => read(directory, file));
  const css = read(directory, 'base.css');
  if (css === null || parts.some((part) => part === null)) return placeholder(title);
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${title}</title>`,
    `<style>${inline(css, 'style')}</style></head>`,
    `<body><div id="app"></div><script>${inline(parts.join('\n'), 'script')}</script></body></html>`,
  ].join('');
}
const cache = new Map<ViewName, string>();
/** The assembled view document. Cached in production; re-read in development. */
export function viewDocument(name: ViewName) {
  if (process.env.NODE_ENV !== 'production') return assemble(name);
  if (!cache.has(name)) cache.set(name, assemble(name));
  return cache.get(name)!;
}
export function readView(uri: string) {
  const view = views.find((candidate) => candidate.uri === uri);
  if (!view) return null;
  return {
    contents: [
      {
        uri: view.uri,
        mimeType: appMimeType,
        text: viewDocument(view.name),
        _meta: { ui: { csp: {}, prefersBorder: true } },
      },
    ],
  };
}
