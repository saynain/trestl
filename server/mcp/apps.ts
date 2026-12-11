/**
 * MCP Apps (extension `io.modelcontextprotocol/ui`): three tools that hosts render as
 * interactive views, and the `ui://` resources that hold the views.
 *
 * Each view is assembled from the plain files in `views/` into one self-contained HTML
 * document: inline style and script, no network requests (the default app CSP forbids
 * them). The `structuredContent` shapes below are the contract with the view scripts.
 *
 * Hosts may not render views at all (Claude Code, Codex and Cursor do not), so each tool's
 * text carries the data itself and says only what the request lets the server know about
 * whether the person sees the view.
 */
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  allProjects,
  defineTool,
  discussionText,
  viaSchema,
  itemLine,
  peopleText,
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
  type ToolContext,
  type ToolDefinition,
} from './tools.ts';

export const appMimeType = 'text/html;profile=mcp-app';
export const appExtension = 'io.modelcontextprotocol/ui';

const viewTitles = {
  'work-item': 'Trestl work item',
  'ready-work': 'Trestl ready work',
  board: 'Trestl project board',
} as const;
export type ViewName = keyof typeof viewTitles;
export const viewNames = Object.keys(viewTitles) as ViewName[];
/**
 * A view's address carries a hash of its document, `ui://trestl/board.1a2b3c4d5e6f.html`, so
 * a host that caches views by address (ChatGPT does) loads the new one after an upgrade.
 */
export function viewUri(name: ViewName) {
  const document = viewDocument(name);
  const known = addresses.get(name);
  if (known?.document === document) return known.uri;
  const hash = createHash('sha256').update(document).digest('hex').slice(0, 12);
  const uri = `ui://trestl/${name}.${hash}.html`;
  addresses.set(name, { document, uri });
  return uri;
}
const addresses = new Map<ViewName, { document: string; uri: string }>();
/** The views with their current addresses. */
export const views = () =>
  viewNames.map((name) => ({ name, title: viewTitles[name], uri: viewUri(name) }));
/**
 * The view an address names: the current address, an older hash of it, or the address
 * without a hash that earlier builds used. A host that cached a tool list from before an
 * upgrade asks for the address it saw, and gets the current view instead of an error.
 */
export function viewNameOf(uri: string): ViewName | null {
  const match = /^ui:\/\/trestl\/([a-z-]+)(?:\.[0-9a-f]{6,64})?\.html$/.exec(uri);
  return match && (viewNames as string[]).includes(match[1]) ? (match[1] as ViewName) : null;
}

// ---- structuredContent contracts ----------------------------------------------------------
const projectRefSchema = z
  .object({
    id: z.string().describe('Project ID'),
    key: z.string().describe('Project key such as K8S'),
    name: z.string().describe('Project name'),
    color: z.string().describe('Project colour, as a CSS colour'),
  })
  .describe('The project');
const viewerIdSchema = z
  .string()
  .describe('The current user: items assigned to this ID are claimed by the viewer');
const peopleSchema = z.record(z.string(), z.string().describe('Name')).describe('User ID → name');
const canWriteSchema = z.boolean().describe('False when the connection is read-only');
const webUrlSchema = z.string().describe('The same view in the Trestl web app');
const commentSchema = z
  .object({
    id: z.string().describe('Comment ID'),
    authorId: z.string().describe('Author user ID'),
    author: z.string().describe('Author name'),
    via: viaSchema.optional(),
    body: z.string().describe('Comment text (Markdown), written by people'),
    createdAt: z.string().describe('When, ISO 8601'),
  })
  .describe('A comment');
/** `show_work_item`: the item, its project, the last five comments and the people named. */
export const workItemViewSchema = z.object({
  item: workItemSchema,
  project: projectRefSchema.nullable().describe('The project, or null for the personal inbox'),
  comments: z.array(commentSchema).describe('The latest comments, oldest first (at most 5)'),
  people: peopleSchema,
  webUrl: webUrlSchema,
  canWrite: canWriteSchema,
  viewerId: viewerIdSchema,
});
/** `show_ready_work`: ready items (summaries) and the projects they belong to. */
export const readyWorkViewSchema = z.object({
  items: z.array(workItemSummarySchema).describe('Ready work, in queue order'),
  projects: z
    .record(
      z.string(),
      z
        .object({
          key: z.string().describe('Project key'),
          name: z.string().describe('Project name'),
          color: z.string().describe('Project colour, as a CSS colour'),
        })
        .describe('A project'),
    )
    .describe('Project ID → key, name, color'),
  nextCursor: z.string().optional().describe('Pass as cursor to get the next page'),
  webUrl: webUrlSchema,
  canWrite: canWriteSchema,
  viewerId: viewerIdSchema,
});
/** `show_project_board`: one column per status, in workflow order. */
export const boardViewSchema = z.object({
  project: projectRefSchema,
  columns: z
    .array(
      z
        .object({
          status: statusSchema,
          label: z.string().describe('Column heading'),
          items: z.array(workItemSummarySchema).describe('Items in this status (at most 100)'),
          /** Items in this status; `items` holds at most the first 100. */
          total: z.number().describe('All items in this status'),
        })
        .describe('One status column'),
    )
    .describe('One column per status, in workflow order'),
  people: peopleSchema,
  webUrl: webUrlSchema,
  canWrite: canWriteSchema,
  viewerId: viewerIdSchema,
});
export type WorkItemView = z.infer<typeof workItemViewSchema>;
export type ReadyWorkView = z.infer<typeof readyWorkViewSchema>;
export type BoardView = z.infer<typeof boardViewSchema>;

const uiMeta = (name: ViewName) => () => {
  const uri = viewUri(name);
  return {
    ui: { resourceUri: uri, visibility: ['model', 'app'] },
    // The flat key is the legacy form some hosts still read.
    'ui/resourceUri': uri,
  };
};
/**
 * What the text of a show_* result says about the view, from what the request declared:
 * never that the person saw something the host may not display.
 */
function displayNote(display: ToolContext['display'], view: string, link: string) {
  if (display === 'shown') return `The person sees this as ${view} now. Open in Trestl: ${link}`;
  if (display === 'hidden')
    return `This app does not display Trestl views, so the person does not see ${view}. Pass on what matters from the summary below, and this link to open it in Trestl: ${link}`;
  return `If this app displays Trestl views, the person sees this as ${view} now. Otherwise pass on what matters from the summary below, and this link to open it in Trestl: ${link}`;
}
const projectColor = (project: { color?: string }) => project.color || '#7d8792';
const workflow = ['backlog', 'todo', 'in_progress', 'in_review', 'done', 'canceled'] as const;
const boardColumnLimit = 100;
/** Items per column the text result lists. */
const boardTextLimit = 25;

export const appTools: ToolDefinition[] = [
  defineTool({
    name: 'show_work_item',
    title: 'Show a work item',
    description: `Display one work item to the person as an interactive card they can act on (status, claim, comment), in apps that display Trestl views. The result also carries the item, its description and latest comments as text. Use get_work_item when you only need the data. ${peopleText}`,
    write: false,
    destructive: false,
    idempotent: true,
    input: z.object({ item: itemRef }).strict(),
    output: workItemViewSchema,
    _meta: uiMeta('work-item'),
    async run(input, { api, canWrite, viewerId, webUrl, display }) {
      const detail = await readItem(api, input.item);
      const names = await people(api);
      const item = detail.item;
      const project = item.projectId
        ? (await allProjects(api)).find((p) => p.id === item.projectId)
        : undefined;
      const allComments = detail.activity.filter((entry) => entry.kind === 'comment');
      const comments = allComments.slice(-5).map((entry) => ({
        id: entry.id,
        authorId: entry.userId,
        author:
          entry.source?.author ??
          entry.importedFrom?.authorName ??
          names[entry.userId] ??
          'Unknown person',
        ...(entry.via ? { via: entry.via } : {}),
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
        text: [
          displayNote(display, 'a card', data.webUrl),
          '',
          `${itemLine(item)}. Project ${project ? `${project.key} ${project.name}` : 'personal inbox'}, assigned to ${assignee}.`,
          '',
          discussionText(
            item.description,
            comments.map((comment) => ({ ...comment, kind: 'comment' })),
            allComments.length > comments.length
              ? `Latest ${comments.length} of ${allComments.length} comments:`
              : `Comments (${comments.length}):`,
          ),
        ].join('\n'),
      };
    },
  }),
  defineTool({
    name: 'show_ready_work',
    title: 'Show ready work',
    description: `Display the work that is ready to pick up as an interactive list the person can claim from, in apps that display Trestl views. The result also lists the items as text. Use list_ready_work when you only need the data. ${peopleText}`,
    write: false,
    destructive: false,
    idempotent: true,
    input: z
      .object({ project: projectRef.optional(), limit: pageInput.limit, cursor: pageInput.cursor })
      .strict(),
    output: readyWorkViewSchema,
    _meta: uiMeta('ready-work'),
    async run(input, { api, canWrite, viewerId, webUrl, display }) {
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
          ? [
              displayNote(display, 'a list', data.webUrl),
              '',
              `${page.data.length} ready item${page.data.length === 1 ? '' : 's'}${page.nextCursor ? ` (more: call again with cursor "${page.nextCursor}")` : ''}:`,
              ...page.data.map((item) => `- ${itemLine(item)}`),
            ].join('\n')
          : 'No work is ready right now.',
      };
    },
  }),
  defineTool({
    name: 'show_project_board',
    title: 'Show a project board',
    description: `Display a project's work items to the person as a board with one column per status, where they can open cards and change their status, in apps that display Trestl views. The result also lists each column as text. ${peopleText}`,
    write: false,
    destructive: false,
    idempotent: true,
    input: z.object({ project: projectRef }).strict(),
    output: boardViewSchema,
    _meta: uiMeta('board'),
    async run(input, { api, canWrite, viewerId, webUrl, display }) {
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
        text: [
          displayNote(display, 'a board', data.webUrl),
          '',
          `${project.key} ${project.name} board: ${columns.map((c) => `${c.label} ${c.total}`).join(', ')}.`,
          ...columns
            .filter((column) => column.total)
            .flatMap((column) => [
              '',
              `${column.label} (${column.total}):`,
              ...column.items.slice(0, boardTextLimit).map((item) => `- ${itemLine(item)}`),
              ...(column.total > boardTextLimit
                ? [`- and ${column.total - boardTextLimit} more (search_work_items finds them)`]
                : []),
            ]),
        ].join('\n'),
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
  const title = viewTitles[name];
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
/** The current document of the view an address names, under the address asked for. */
export function readView(uri: string) {
  const name = viewNameOf(uri);
  if (!name) return null;
  return {
    contents: [
      {
        uri,
        mimeType: appMimeType,
        text: viewDocument(name),
        _meta: { ui: { csp: {}, prefersBorder: true } },
      },
    ],
  };
}

// ---- Server icons -------------------------------------------------------------------------
/**
 * The server's icons, embedded as data URIs: clients fetch icons without credentials, and an
 * installation behind a sign-in proxy answers every address with a sign-in page. PNG is the
 * format every client that shows icons must support; SVG scales. Copies of public/
 * trestl-icon.svg and apple-touch-icon.png live in views/ so the desktop bundle has them
 * (tests/mcp-metadata.test.ts keeps them the same). Read once.
 */
let icons: Array<{ src: string; mimeType: string; sizes: string[] }> | undefined;
export function serverIcons() {
  if (icons) return icons;
  const directory = viewsDirectory();
  icons = (
    [
      ['icon.png', 'image/png', '180x180'],
      ['icon.svg', 'image/svg+xml', 'any'],
    ] as const
  ).flatMap(([file, mimeType, size]) => {
    if (!directory) return [];
    try {
      const bytes = readFileSync(directory + file);
      return [
        { src: `data:${mimeType};base64,${bytes.toString('base64')}`, mimeType, sizes: [size] },
      ];
    } catch {
      return [];
    }
  });
  return icons;
}
