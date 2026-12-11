#!/usr/bin/env node
/**
 * MCP app preview: a small host for developing and testing Trestl's MCP app views.
 *
 *   TRESTL_TOKEN=<api token> node scripts/mcp-app-preview.mjs --url http://127.0.0.1:4422/mcp [--port 4599]
 *   node scripts/mcp-app-preview.mjs --fixtures <dir> [--port 4599]
 *
 * It plays the host side of MCP Apps (2026-01-26) the way a web host does: the view runs in a
 * sandboxed iframe (srcdoc, sandbox="allow-scripts", so it has an opaque origin) under the
 * CSP built from the resource's _meta.ui.csp (the restrictive default when empty), injected as a
 * <meta http-equiv>. It answers ui/initialize, sends tool-input then tool-result once the view
 * says initialized, proxies tools/call and resources/read, applies size-changed, sends
 * host-context-changed for theme and width changes, and logs every message.
 *
 * Live mode calls the MCP endpoint from this process, so the token never reaches the browser.
 * The token comes from TRESTL_TOKEN (--token still works, but other people on this computer
 * can read a command line). The harness listens on 127.0.0.1 only and answers only its own
 * page: the Host header must be 127.0.0.1:<port> or localhost:<port> (a DNS-rebinding page
 * sends its own host name), and every call needs the page's Origin and a per-process key the
 * page carries, which no other web page can read or send.
 * Fixture mode answers from JSON files (see "Fixtures" below) and simulates writes in memory.
 * Query parameters for scripted runs: ?tool=show_work_item&args={"item":"K8S-12"}&theme=dark
 * &width=480&styles=host&run=1. window.harness exposes the log and controls.
 *
 * Dependency-free: node:http only.
 */
import { createServer } from 'node:http';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { randomBytes, timingSafeEqual } from 'node:crypto';

const options = parseArgs(process.argv.slice(2));
if (options.help || (!options.url && !options.fixtures) || options.host) {
  console.log(
    'Usage: TRESTL_TOKEN=<token> node scripts/mcp-app-preview.mjs --url <mcp url> [--port 4599]\n' +
      '       node scripts/mcp-app-preview.mjs --fixtures <dir> [--port 4599]\n' +
      'It listens on 127.0.0.1 only.',
  );
  process.exit(options.help ? 0 : 1);
}
const port = Number(options.port || 4599);
const host = '127.0.0.1';
if (options.token)
  console.warn(
    'Warning: --token is visible to other people on this computer (in the process list). Prefer TRESTL_TOKEN=<token>.',
  );
const token = process.env.TRESTL_TOKEN || options.token || '';
/** Sent by the harness page with every call; other pages cannot read it. */
const pageKey = randomBytes(24).toString('base64url');

function parseArgs(args) {
  const out = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') out.help = true;
    else if (arg.startsWith('--')) out[arg.slice(2)] = args[++i];
  }
  return out;
}

// ---- Live mode: a minimal Streamable HTTP client ----------------------------------------------

const PROTOCOL = '2025-11-25';
let rpcId = 1;
async function live(method, params) {
  const response = await fetch(options.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`,
      'mcp-protocol-version': PROTOCOL,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }),
  });
  const text = await response.text();
  if (!response.ok)
    return {
      jsonrpc: '2.0',
      error: { code: -32000, message: `HTTP ${response.status}: ${text.slice(0, 300)}` },
    };
  if ((response.headers.get('content-type') || '').includes('text/event-stream')) {
    // Take the last JSON-RPC message carried in the stream.
    const data = text
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim());
    return JSON.parse(data[data.length - 1] || 'null');
  }
  return JSON.parse(text);
}
async function liveInitialize() {
  return live('initialize', {
    protocolVersion: PROTOCOL,
    capabilities: {
      extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } },
    },
    clientInfo: { name: 'trestl-mcp-app-preview', version: '1' },
  });
}

// ---- Fixture mode: an in-memory Trestl ----------------------------------------------------------
//
// Every *.json file in the folder is read. A file may be a seed
// ({ viewerId, canWrite, origin, people, projects, items, comments }), a CallToolResult, a
// JSON-RPC response, or a bare structuredContent object from one of the app tools. Items,
// people, projects and comments are collected from all of them; tool results are then
// computed from that store, so writes (update, claim, release, comment) show up on re-read.

function loadFixtures(dir) {
  const store = {
    viewerId: 'u-me',
    canWrite: true,
    origin: 'https://trestl.example.com',
    people: {},
    projects: {},
    items: new Map(),
    comments: new Map(),
    keys: new Map(),
  };
  const files = readdirSync(dir).filter((file) => file.endsWith('.json'));
  for (const file of files) {
    let data = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    if (data && data.result) data = data.result;
    if (data && data.structuredContent) data = data.structuredContent;
    absorb(store, data);
  }
  return store;
}
function absorb(store, data) {
  if (!data || typeof data !== 'object') return;
  if (typeof data.viewerId === 'string') store.viewerId = data.viewerId;
  if (typeof data.canWrite === 'boolean') store.canWrite = data.canWrite;
  if (typeof data.origin === 'string') store.origin = data.origin;
  if (data.people && typeof data.people === 'object') Object.assign(store.people, data.people);
  if (data.projects && typeof data.projects === 'object')
    Object.assign(store.projects, data.projects);
  if (data.project && data.project.id)
    store.projects[data.project.id] = {
      key: data.project.key,
      name: data.project.name,
      color: data.project.color,
    };
  const items = [
    ...(Array.isArray(data.items) ? data.items : []),
    ...(data.item ? [data.item] : []),
    ...(Array.isArray(data.columns) ? data.columns.flatMap((c) => c.items || []) : []),
  ];
  for (const item of items)
    if (item && item.id) store.items.set(item.id, { ...store.items.get(item.id), ...item });
  if (Array.isArray(data.comments) && data.item) store.comments.set(data.item.id, data.comments);
  else if (data.comments && typeof data.comments === 'object' && !Array.isArray(data.comments))
    for (const [id, list] of Object.entries(data.comments)) store.comments.set(id, list);
}

const statusOrder = ['backlog', 'todo', 'in_progress', 'in_review', 'done', 'canceled'];
const statusLabels = {
  backlog: 'Backlog',
  todo: 'Todo',
  in_progress: 'In progress',
  in_review: 'In review',
  done: 'Done',
  canceled: 'Canceled',
};
const priorityRank = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };
const KEY = /^[A-Za-z0-9._:-]{1,128}$/;
const summaryFields = [
  'id',
  'identifier',
  'title',
  'status',
  'priority',
  'type',
  'projectId',
  'parentId',
  'assigneeId',
  'labels',
  'startDate',
  'dueDate',
  'revision',
  'updatedAt',
];
const summary = (item) => Object.fromEntries(summaryFields.map((f) => [f, item[f] ?? null]));

const fixtureTools = [
  appTool('show_work_item', 'Show a work item', 'ui://trestl/work-item.html', {
    item: { type: 'string' },
  }),
  appTool('show_ready_work', 'Show ready work', 'ui://trestl/ready-work.html', {
    project: { type: 'string' },
    limit: { type: 'number' },
    cursor: { type: 'string' },
  }),
  appTool('show_project_board', 'Show a project board', 'ui://trestl/board.html', {
    project: { type: 'string' },
  }),
  plainTool('get_work_item'),
  plainTool('update_work_item'),
  plainTool('claim_work_item'),
  plainTool('release_work_item'),
  plainTool('add_comment'),
];
function appTool(name, title, uri, properties) {
  return {
    name,
    title,
    inputSchema: { type: 'object', properties },
    _meta: { ui: { resourceUri: uri, visibility: ['model', 'app'] }, 'ui/resourceUri': uri },
  };
}
function plainTool(name) {
  return { name, title: name, inputSchema: { type: 'object' } };
}

function createFixtureServer(store) {
  const control = { fail: 'none', delay: 250, readOnly: false };
  const ok = (data, text) => ({
    content: [{ type: 'text', text }],
    structuredContent: data,
  });
  const toolError = (text) => ({ content: [{ type: 'text', text }], isError: true });
  const find = (ref) =>
    [...store.items.values()].find((item) => item.identifier === ref || item.id === ref);
  const projectRef = (ref) =>
    Object.entries(store.projects).find(
      ([id, p]) => id === ref || (p.key || '').toLowerCase() === String(ref).toLowerCase(),
    );
  const canWrite = () => store.canWrite && !control.readOnly;
  const url = (hash) => `${store.origin.replace(/\/$/, '')}/${hash}`;
  const replays = new Map();
  const bump = (item, patch) => {
    Object.assign(item, patch, {
      revision: (typeof item.revision === 'number' ? item.revision : 0) + 1,
      updatedAt: new Date().toISOString(),
    });
  };
  function showWorkItem(ref) {
    const item = find(ref);
    if (!item) return toolError(`Work item ${ref} was not found (HTTP 404)`);
    const project = item.projectId ? store.projects[item.projectId] : null;
    const comments = (store.comments.get(item.id) || []).slice(-5);
    const named = new Set([item.assigneeId, ...comments.map((c) => c.authorId)]);
    return ok(
      {
        item: { ...item },
        project: project ? { id: item.projectId, ...project } : null,
        comments,
        people: Object.fromEntries(Object.entries(store.people).filter(([id]) => named.has(id))),
        webUrl: url(`#/item/${item.id}`),
        canWrite: canWrite(),
        viewerId: store.viewerId,
      },
      `${item.identifier} ${item.title}`,
    );
  }
  function readyWork(args) {
    let ready = [...store.items.values()].filter(
      (item) => item.status === 'todo' && (!item.assigneeId || item.assigneeId === store.viewerId),
    );
    if (args.project) {
      const match = projectRef(args.project);
      ready = ready.filter((item) => match && item.projectId === match[0]);
    }
    ready.sort(
      (a, b) =>
        (priorityRank[a.priority] ?? 5) - (priorityRank[b.priority] ?? 5) ||
        String(a.dueDate || '9').localeCompare(String(b.dueDate || '9')),
    );
    const limit = Math.max(1, Math.min(200, Number(args.limit) || 25));
    const offset = Number(args.cursor) || 0;
    const page = ready.slice(offset, offset + limit);
    const used = new Set(page.map((item) => item.projectId));
    return ok(
      {
        items: page.map(summary),
        projects: Object.fromEntries(Object.entries(store.projects).filter(([id]) => used.has(id))),
        ...(offset + limit < ready.length ? { nextCursor: String(offset + limit) } : {}),
        webUrl: url('#/'),
        canWrite: canWrite(),
        viewerId: store.viewerId,
      },
      `${page.length} ready items`,
    );
  }
  function board(args) {
    const match = projectRef(args.project || '');
    if (!match) return toolError(`Project ${args.project} was not found (HTTP 404)`);
    const [id, project] = match;
    const items = [...store.items.values()].filter((item) => item.projectId === id);
    const assigned = new Set(items.map((item) => item.assigneeId));
    return ok(
      {
        project: { id, ...project },
        columns: statusOrder.map((status) => {
          const all = items.filter((item) => item.status === status);
          return {
            status,
            label: statusLabels[status],
            items: all.slice(0, 100).map(summary),
            total: all.length,
          };
        }),
        people: Object.fromEntries(Object.entries(store.people).filter(([p]) => assigned.has(p))),
        webUrl: url(`#/project/${id}`),
        canWrite: canWrite(),
        viewerId: store.viewerId,
      },
      `${project.key} board`,
    );
  }
  function replay(key, tool, run) {
    if (!KEY.test(String(key || '')))
      return toolError('Invalid arguments: idempotencyKey: Invalid string');
    const id = `${tool}:${key}`;
    if (!replays.has(id)) replays.set(id, run());
    return replays.get(id);
  }
  function call(name, args) {
    const write = [
      'update_work_item',
      'claim_work_item',
      'release_work_item',
      'add_comment',
    ].includes(name);
    if (write && !canWrite()) return toolError('This connection is read-only.');
    if (write && control.fail === 'conflict') {
      control.fail = 'none';
      const item = find(args.item);
      if (item) bump(item, { title: `${item.title} (edited elsewhere)` });
      return toolError(
        'The item was changed by someone else. (conflict: read the item again before deciding what to do)',
      );
    }
    if (control.fail === 'error') {
      control.fail = 'none';
      return toolError('Trestl is unavailable right now (HTTP 503)');
    }
    switch (name) {
      case 'show_work_item':
        return showWorkItem(args.item);
      case 'get_work_item': {
        const item = find(args.item);
        if (!item) return toolError(`Work item ${args.item} was not found (HTTP 404)`);
        return ok({ item, activity: store.comments.get(item.id) || [] }, item.identifier);
      }
      case 'show_ready_work':
        return readyWork(args);
      case 'show_project_board':
        return board(args);
      case 'update_work_item': {
        const item = find(args.item);
        if (!item) return toolError('Not found (HTTP 404)');
        if (args.expectedRevision !== (item.revision ?? 0))
          return toolError(
            `${item.identifier} was changed since revision ${args.expectedRevision}. (conflict: read the item again before deciding what to do)`,
          );
        const patch = {};
        for (const field of ['title', 'status', 'priority', 'dueDate', 'labels'])
          if (field in args) patch[field] = args[field];
        if (args.status === 'done') patch.completedAt = new Date().toISOString();
        bump(item, patch);
        return ok({ ...item }, `Updated ${item.identifier}`);
      }
      case 'claim_work_item':
        return replay(args.idempotencyKey, name, () => {
          const item = find(args.item);
          if (!item) return toolError('Not found (HTTP 404)');
          if (item.status !== 'todo' || (item.assigneeId && item.assigneeId !== store.viewerId))
            return toolError(
              `${item.identifier} is already ${statusLabels[item.status] || item.status}. Choose another ready item. (conflict: read the item again before deciding what to do)`,
            );
          bump(item, { status: 'in_progress', assigneeId: store.viewerId });
          return ok({ item: { ...item } }, `Claimed ${item.identifier}`);
        });
      case 'release_work_item':
        return replay(args.idempotencyKey, name, () => {
          const item = find(args.item);
          if (!item) return toolError('Not found (HTTP 404)');
          if (item.assigneeId !== store.viewerId)
            return toolError(`${item.identifier} is not claimed by you. (conflict)`);
          bump(item, { status: 'todo', assigneeId: null });
          return ok({ item: { ...item } }, `Released ${item.identifier}`);
        });
      case 'add_comment':
        return replay(args.idempotencyKey, name, () => {
          const item = find(args.item);
          if (!item) return toolError('Not found (HTTP 404)');
          if (typeof args.body !== 'string' || !args.body.trim())
            return toolError('Invalid arguments: body: Too small');
          const comment = {
            id: `c-${Date.now()}`,
            authorId: store.viewerId,
            author: store.people[store.viewerId] || 'You',
            body: args.body,
            createdAt: new Date().toISOString(),
          };
          store.comments.set(item.id, [...(store.comments.get(item.id) || []), comment]);
          return ok({ item: { ...item }, comment }, `Commented on ${item.identifier}`);
        });
      default:
        return null;
    }
  }
  return {
    control,
    async rpc(method, params) {
      await new Promise((r) => setTimeout(r, control.delay));
      if (control.fail === 'host-error' && method === 'tools/call') {
        control.fail = 'none';
        return {
          jsonrpc: '2.0',
          error: { code: -32603, message: 'The host could not reach the server.' },
        };
      }
      if (method === 'tools/list') return { jsonrpc: '2.0', result: { tools: fixtureTools } };
      if (method === 'resources/read') {
        const text = viewFromSource(params && params.uri);
        if (!text)
          return { jsonrpc: '2.0', error: { code: -32002, message: 'Resource not found' } };
        return {
          jsonrpc: '2.0',
          result: {
            contents: [
              {
                uri: params.uri,
                mimeType: 'text/html;profile=mcp-app',
                text,
                _meta: { ui: { csp: {}, prefersBorder: true } },
              },
            ],
          },
        };
      }
      if (method === 'tools/call') {
        const result = call(params && params.name, (params && params.arguments) || {});
        if (!result)
          return {
            jsonrpc: '2.0',
            error: { code: -32602, message: `Unknown tool: ${params && params.name}` },
          };
        return { jsonrpc: '2.0', result };
      }
      return { jsonrpc: '2.0', error: { code: -32601, message: `Method not found: ${method}` } };
    },
  };
}

/** Assembles a view from server/mcp/views the way server/mcp/apps.ts does (fixture mode). */
function viewFromSource(uri) {
  // The server adds a content hash to each address (ui://trestl/board.<hash>.html).
  const match = /^ui:\/\/trestl\/(work-item|ready-work|board)(?:\.[0-9a-f]{6,64})?\.html$/.exec(
    String(uri),
  );
  if (!match) return null;
  const dir = resolve(new URL('../server/mcp/views/', import.meta.url).pathname);
  const read = (file) => readFileSync(join(dir, file), 'utf8');
  const inline = (text, element) => text.replace(new RegExp(`</(${element})`, 'gi'), '<\\/$1');
  const script = ['bridge.js', 'render.js', `${match[1]}.js`].map(read).join('\n');
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>Trestl ${match[1]}</title>`,
    `<style>${inline(read('base.css'), 'style')}</style></head>`,
    `<body><div id="app"></div><script>${inline(script, 'script')}</script></body></html>`,
  ].join('');
}

// ---- HTTP server -----------------------------------------------------------------------------

const fixtures = options.fixtures ? resolve(options.fixtures) : null;
if (fixtures && !statSync(fixtures).isDirectory()) throw new Error(`${fixtures} is not a folder`);
let backend = fixtures ? createFixtureServer(loadFixtures(fixtures)) : null;
let liveReady = null;

const server = createServer(async (request, response) => {
  const send = (status, type, body) => {
    response.writeHead(status, {
      'content-type': type,
      'cache-control': 'no-store',
      // The host page itself: inline only, no network beyond this origin.
      'content-security-policy':
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:",
    });
    response.end(body);
  };
  try {
    // Only this computer's own names: a DNS-rebinding page arrives with its own host name.
    const own = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (!own.includes(request.headers.host ?? '')) return send(403, 'text/plain', 'Forbidden');
    const origin = request.headers.origin;
    const sameOrigin = origin === `http://${request.headers.host}`;
    const path = new URL(request.url, `http://${host}`).pathname;
    if (request.method === 'GET' && path === '/') {
      if (origin !== undefined && !sameOrigin) return send(403, 'text/plain', 'Forbidden');
      return send(200, 'text/html; charset=utf-8', hostDocument());
    }
    if (request.method === 'POST' && (path === '/rpc' || path === '/control')) {
      // The harness page only: its Origin (browsers always send one on POST) and its key.
      const key = Buffer.from(String(request.headers['x-preview-key'] ?? ''));
      const expected = Buffer.from(pageKey);
      if (!sameOrigin || key.length !== expected.length || !timingSafeEqual(key, expected))
        return send(403, 'text/plain', 'Forbidden');
      let body = '';
      for await (const chunk of request) body += chunk;
      const message = JSON.parse(body || '{}');
      if (path === '/control') {
        if (!backend) return send(400, 'application/json', '{"error":"fixture mode only"}');
        if (message.reset) {
          backend = createFixtureServer(loadFixtures(fixtures));
          delete message.reset;
        }
        Object.assign(backend.control, message);
        return send(200, 'application/json', JSON.stringify(backend.control));
      }
      let result;
      if (backend) result = await backend.rpc(message.method, message.params);
      else {
        liveReady ??= liveInitialize();
        await liveReady;
        result = await live(message.method, message.params);
      }
      return send(200, 'application/json', JSON.stringify(result));
    }
    send(404, 'text/plain', 'Not found');
  } catch (error) {
    send(
      500,
      'application/json',
      JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: String(error.message) } }),
    );
  }
});
server.listen(port, host, () => {
  console.log(
    `MCP app preview on http://${host}:${port}/ (${fixtures ? `fixtures: ${fixtures}` : `live: ${options.url}`})`,
  );
});

// ---- The host page ---------------------------------------------------------------------------

function hostDocument() {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MCP app preview</title>
<style>${hostCss}</style></head>
<body>
<main class="stage">
  <form id="controls" class="controls">
    <label>Tool <select id="tool"></select></label>
    <label class="grow">Arguments <input id="args" value="{}" spellcheck="false"></label>
    <button id="run" type="submit">Run</button>
    <span class="sep"></span>
    <label>Width <select id="width"><option>320</option><option selected>480</option><option>720</option></select></label>
    <label>Theme <select id="theme"><option>light</option><option>dark</option></select></label>
    <label>Host styles <select id="styles"><option value="none">None</option><option value="host">Sample host</option></select></label>
    <span class="fixture-only sep"></span>
    <label class="fixture-only">Next call <select id="fail"><option value="none">Normal</option><option value="error">Tool error</option><option value="conflict">Conflict</option><option value="host-error">Host error</option></select></label>
    <label class="fixture-only"><input id="readonly" type="checkbox"> Read-only</label>
    <button id="teardown" type="button">Tear down</button>
  </form>
  <div class="chat"><div class="bubble">Tool call: <code id="call"></code></div><div id="frame-box" class="frame-box"></div><div id="context" class="context" hidden></div></div>
</main>
<aside class="log"><div class="log-head">Messages <button id="clear" type="button">Clear</button></div><ol id="log"></ol></aside>
<script>(${hostScript.toString()})(${JSON.stringify({ fixtures: !!fixtures, key: pageKey }).replace(/</g, '\\u003c')});</script>
</body></html>`;
}

const hostCss = `
:root { color-scheme: light dark; font: 13px/1.45 system-ui, sans-serif; }
body { margin: 0; display: grid; grid-template-columns: 1fr 420px; height: 100vh; background: light-dark(#f3f3f1, #1d1d1b); color: light-dark(#222, #ddd); }
body.dark { color-scheme: dark; } body.light { color-scheme: light; }
.stage { overflow: auto; padding: 16px 24px; }
.controls { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: end; margin-bottom: 20px; }
.controls label { display: grid; gap: 2px; font-size: 11px; color: light-dark(#666, #999); }
.controls label:has(input[type=checkbox]) { display: flex; align-items: center; font-size: 12px; }
.controls .grow { flex: 1 1 220px; } .controls input:not([type]) { width: 100%; font: 12px ui-monospace, monospace; }
.sep { width: 1px; align-self: stretch; background: light-dark(#ddd, #333); }
body:not(.fixtures) .fixture-only { display: none; }
.chat { display: grid; gap: 10px; justify-items: start; }
.bubble { font-size: 12px; color: light-dark(#666, #999); }
.frame-box iframe { display: block; border: 1px solid light-dark(#e2e2de, #333); border-radius: 12px; background: transparent; transition: height 120ms; }
.context { max-width: 720px; padding: 8px 10px; border-radius: 8px; background: light-dark(#e9e7e1, #2a2926); font-size: 12px; white-space: pre-wrap; }
.log { display: grid; grid-template-rows: auto 1fr; min-height: 0; border-left: 1px solid light-dark(#ddd, #333); background: light-dark(#fff, #141413); }
.log-head { display: flex; justify-content: space-between; padding: 8px 12px; font-weight: 600; border-bottom: 1px solid light-dark(#eee, #2a2a2a); }
.log ol { margin: 0; padding: 0; list-style: none; overflow: auto; font: 11px/1.4 ui-monospace, monospace; }
.log li { padding: 4px 12px; border-bottom: 1px solid light-dark(#f2f2f2, #222); }
.log li.out { color: light-dark(#1f5fbf, #8ab4f8); } .log li.in { color: light-dark(#2d6a2d, #8bd18b); }
.log li.warn { color: #c2502c; font-weight: 600; } .log li.note { color: light-dark(#888, #888); }
.log details pre { margin: 4px 0 0; white-space: pre-wrap; word-break: break-all; color: light-dark(#444, #bbb); }
`;

/** Runs in the browser. Kept as a function so it is ordinary, checkable JavaScript. */
function hostScript(config) {
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const log = [];
  const harness = { log, warnings: [], modelContext: null, links: [], initialized: false };
  window.harness = harness;
  if (config.fixtures) document.body.classList.add('fixtures');
  let tools = [];
  let frame = null;
  let session = null;

  const hostStyles = {
    light: {
      '--color-background-primary': '#fbfaf7',
      '--color-background-secondary': '#f2f0ea',
      '--color-text-primary': '#2b2a26',
      '--color-text-secondary': '#55534c',
      '--color-border-primary': '#d9d6cc',
      '--font-sans': 'Georgia, serif',
    },
    dark: {
      '--color-background-primary': '#262624',
      '--color-background-secondary': '#30302d',
      '--color-text-primary': '#f0eee6',
      '--color-text-secondary': '#c3c0b6',
      '--color-border-primary': '#45443f',
      '--font-sans': 'Georgia, serif',
    },
  };

  function addLog(kind, label, data) {
    const entry = { kind, label, data, at: Date.now() };
    log.push(entry);
    if (kind === 'warn') harness.warnings.push(label);
    const li = document.createElement('li');
    li.className = kind;
    if (data === undefined) li.textContent = label;
    else {
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = label;
      const pre = document.createElement('pre');
      pre.textContent = JSON.stringify(data, null, 2).slice(0, 4000);
      details.append(summary, pre);
      li.append(details);
    }
    $('log').append(li);
    li.scrollIntoView({ block: 'nearest' });
  }
  const warn = (text, data) => addLog('warn', `PROTOCOL: ${text}`, data);

  async function rpc(method, params) {
    const response = await fetch('/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-preview-key': config.key },
      body: JSON.stringify({ method, params }),
    });
    return response.json();
  }

  function theme() {
    return $('theme').value;
  }
  function context() {
    const width = Number($('width').value);
    return {
      theme: theme(),
      ...($('styles').value === 'host' ? { styles: { variables: hostStyles[theme()] } } : {}),
      displayMode: 'inline',
      availableDisplayModes: ['inline'],
      containerDimensions: { width, maxHeight: 2400 },
      locale: 'en-GB',
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      platform: 'web',
      userAgent: 'trestl-mcp-app-preview',
    };
  }

  // The default MCP Apps policy, widened only by what the resource declares.
  function csp(declared) {
    const list = (values) =>
      Array.isArray(values) ? values.filter((v) => /^https:\/\/[^\s;']+$/.test(v)) : [];
    const resources = list(declared && declared.resourceDomains).join(' ');
    const connect = list(declared && declared.connectDomains).join(' ');
    const frames = list(declared && declared.frameDomains).join(' ');
    const bases = list(declared && declared.baseUriDomains).join(' ');
    return [
      "default-src 'none'",
      `script-src 'self' 'unsafe-inline' ${resources}`,
      `style-src 'self' 'unsafe-inline' ${resources}`,
      `img-src 'self' data: ${resources}`,
      `font-src 'self' ${resources}`,
      `media-src 'self' data: ${resources}`,
      `connect-src ${connect || "'none'"}`,
      `frame-src ${frames || "'none'"}`,
      `base-uri ${bases || "'self'"}`,
      "object-src 'none'",
      "form-action 'none'",
    ]
      .map((d) => d.trim())
      .join('; ');
  }
  function withCsp(html, policy) {
    const meta = `<meta http-equiv="Content-Security-Policy" content="${policy.replace(/"/g, '&quot;')}">`;
    const head = /<head[^>]*>/i.exec(html);
    if (head)
      return (
        html.slice(0, head.index + head[0].length) + meta + html.slice(head.index + head[0].length)
      );
    return meta + html;
  }

  function post(message) {
    if (!frame || !frame.contentWindow) return;
    addLog('out', `→ ${message.method || `response #${message.id}`}`, message);
    frame.contentWindow.postMessage(message, '*');
  }

  async function run() {
    const name = $('tool').value;
    let args;
    try {
      args = JSON.parse($('args').value || '{}');
    } catch {
      addLog('warn', 'Arguments are not JSON');
      return;
    }
    const tool = tools.find((t) => t.name === name);
    const uri =
      tool &&
      tool._meta &&
      ((tool._meta.ui && tool._meta.ui.resourceUri) || tool._meta['ui/resourceUri']);
    $('call').textContent = `${name} ${JSON.stringify(args)}`;
    $('context').hidden = true;
    if (frame) await teardown('replaced');
    if (!uri) {
      addLog('note', `${name} has no UI resource`);
      return;
    }
    // Like a real host: call the tool and load the view in parallel.
    const call = rpc('tools/call', { name, arguments: args });
    const read = await rpc('resources/read', { uri });
    addLog('note', `resources/read ${uri}`, read.error || read.result.contents[0]._meta);
    if (read.error) return;
    const content = read.result.contents[0];
    if (content.mimeType !== 'text/html;profile=mcp-app')
      warn(`unexpected mimeType ${content.mimeType}`);
    const policy = csp(content._meta && content._meta.ui && content._meta.ui.csp);
    addLog('note', `CSP: ${policy}`);
    session = { tool, args, result: null, initialized: false, resultSent: false, call };
    harness.initialized = false;
    frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('title', tool.title || name);
    frame.style.width = `${$('width').value}px`;
    frame.style.height = '80px';
    frame.srcdoc = withCsp(content.text, policy);
    $('frame-box').replaceChildren(frame);
    const current = session;
    call.then((response) => {
      if (current !== session) return;
      current.result = response.result || {
        isError: true,
        content: [
          { type: 'text', text: (response.error && response.error.message) || 'Tool call failed' },
        ],
      };
      addLog(
        'note',
        `tools/call ${name} answered`,
        current.result.structuredContent ? '(structuredContent)' : current.result,
      );
      deliver();
    });
  }
  function deliver() {
    if (!session || !session.initialized || !session.result || session.resultSent) return;
    session.resultSent = true;
    post({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: session.result });
  }
  function teardown(reason) {
    if (!frame) return Promise.resolve();
    const id = `teardown-${Date.now()}`;
    return new Promise((resolveTeardown) => {
      const done = () => {
        frame && frame.remove();
        frame = null;
        session = null;
        resolveTeardown();
      };
      pendingHost.set(id, (message) => {
        addLog('note', 'teardown answered', message.result);
        done();
      });
      post({ jsonrpc: '2.0', id, method: 'ui/resource-teardown', params: { reason } });
      setTimeout(
        () =>
          pendingHost.has(id) &&
          (pendingHost.delete(id), warn('no answer to ui/resource-teardown'), done()),
        1500,
      );
    });
  }
  const pendingHost = new Map();

  window.addEventListener('message', async (event) => {
    if (!frame || event.source !== frame.contentWindow) return;
    const message = event.data;
    if (!message || message.jsonrpc !== '2.0') {
      warn('message without jsonrpc "2.0"', message);
      return;
    }
    const isRequest = typeof message.method === 'string' && message.id !== undefined;
    addLog('in', `← ${message.method || `response #${message.id}`}`, message);
    if (!message.method) {
      const handler = pendingHost.get(message.id);
      if (handler) {
        pendingHost.delete(message.id);
        handler(message);
      } else warn(`response to unknown id ${message.id}`);
      return;
    }
    if (isRequest && typeof message.id !== 'number' && typeof message.id !== 'string')
      warn('request id must be a string or number');
    const reply = (result) => post({ jsonrpc: '2.0', id: message.id, result });
    const fail = (code, text) =>
      post({ jsonrpc: '2.0', id: message.id, error: { code, message: text } });
    const p = message.params || {};
    if (
      !session.initialized &&
      !['ui/initialize', 'ui/notifications/initialized', 'notifications/message'].includes(
        message.method,
      )
    )
      warn(`${message.method} before ui/notifications/initialized`);
    switch (message.method) {
      case 'ui/initialize': {
        if (!isRequest) return warn('ui/initialize must be a request');
        // McpUiInitializeRequest from @modelcontextprotocol/ext-apps: appInfo, appCapabilities, protocolVersion.
        if (
          !p.appInfo ||
          typeof p.appInfo.name !== 'string' ||
          typeof p.appInfo.version !== 'string'
        )
          warn('ui/initialize params.appInfo { name, version } missing');
        if (!p.appCapabilities || typeof p.appCapabilities !== 'object')
          warn('ui/initialize params.appCapabilities missing');
        if (typeof p.protocolVersion !== 'string')
          warn('ui/initialize params.protocolVersion missing');
        for (const extra of Object.keys(p))
          if (!['appInfo', 'appCapabilities', 'protocolVersion'].includes(extra))
            addLog(
              'note',
              `ui/initialize has extra param "${extra}" (the reference App does not send it)`,
            );
        reply({
          protocolVersion: p.protocolVersion === '2026-01-26' ? p.protocolVersion : '2026-01-26',
          hostInfo: { name: 'trestl-mcp-app-preview', version: '1' },
          hostCapabilities: {
            openLinks: {},
            serverTools: {},
            serverResources: {},
            logging: {},
            updateModelContext: { text: {} },
            message: { text: {} },
          },
          hostContext: { ...context(), toolInfo: { tool: session.tool } },
        });
        return;
      }
      case 'ui/notifications/initialized':
        if (isRequest) warn('initialized must be a notification');
        session.initialized = true;
        harness.initialized = true;
        post({
          jsonrpc: '2.0',
          method: 'ui/notifications/tool-input',
          params: { arguments: session.args },
        });
        deliver();
        return;
      case 'ui/notifications/size-changed': {
        if (typeof p.height !== 'number' || typeof p.width !== 'number')
          warn('size-changed needs numeric width and height', p);
        frame.style.height = `${Math.min(2400, Math.max(40, Math.ceil(p.height)))}px`;
        return;
      }
      case 'tools/call': {
        if (!isRequest) return warn('tools/call must be a request');
        const target = tools.find((t) => t.name === p.name);
        const visibility = target && target._meta && target._meta.ui && target._meta.ui.visibility;
        if (!target) return fail(-32602, `Unknown tool: ${p.name}`);
        if (Array.isArray(visibility) && !visibility.includes('app'))
          return fail(-32600, `${p.name} is not visible to apps`);
        if (
          p.arguments !== undefined &&
          (typeof p.arguments !== 'object' || Array.isArray(p.arguments))
        )
          warn('tools/call arguments must be an object');
        const response = await rpc('tools/call', { name: p.name, arguments: p.arguments || {} });
        if (response.error) fail(response.error.code, response.error.message);
        else reply(response.result);
        return;
      }
      case 'resources/read': {
        const response = await rpc('resources/read', { uri: p.uri });
        if (response.error) fail(response.error.code, response.error.message);
        else reply(response.result);
        return;
      }
      case 'ui/open-link':
        if (typeof p.url !== 'string' || !/^https?:\/\//.test(p.url)) {
          warn(`ui/open-link with a non-web address: ${p.url}`);
          return fail(-32000, 'Invalid URL');
        }
        harness.links.push(p.url);
        addLog('note', `OPEN LINK ${p.url} (a real host opens it in the browser)`);
        return reply({});
      case 'ui/message':
        if (!Array.isArray(p.content))
          warn('ui/message content should be an array of content blocks');
        addLog('note', `MESSAGE as user: ${JSON.stringify(p.content)}`);
        return reply({});
      case 'ui/update-model-context': {
        harness.modelContext = p;
        const text = (p.content || []).map((b) => b.text).join('\n');
        $('context').hidden = false;
        $('context').textContent = `Model context: ${text}`;
        return reply({});
      }
      case 'ui/request-display-mode':
        return reply({ mode: 'inline' });
      case 'notifications/message':
        return;
      case 'ping':
        return reply({});
      default:
        if (isRequest) {
          warn(`unknown request ${message.method}`);
          fail(-32601, `Method not found: ${message.method}`);
        } else addLog('note', `ignored notification ${message.method}`);
    }
  });

  function contextChanged() {
    document.body.className = `${config.fixtures ? 'fixtures ' : ''}${theme()}`;
    if (!frame) return;
    frame.style.width = `${$('width').value}px`;
    if (session && session.initialized) {
      const next = context();
      post({
        jsonrpc: '2.0',
        method: 'ui/notifications/host-context-changed',
        params: {
          theme: next.theme,
          containerDimensions: next.containerDimensions,
          ...($('styles').value === 'host' ? { styles: next.styles } : {}),
        },
      });
    }
  }
  async function control(patch) {
    await fetch('/control', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-preview-key': config.key },
      body: JSON.stringify(patch),
    });
  }

  $('controls').addEventListener('submit', (event) => {
    event.preventDefault();
    run();
  });
  for (const id of ['width', 'theme', 'styles']) $(id).addEventListener('change', contextChanged);
  $('fail').addEventListener('change', () => control({ fail: $('fail').value }));
  $('readonly').addEventListener('change', () => control({ readOnly: $('readonly').checked }));
  $('teardown').addEventListener('click', () => teardown('user closed the view'));
  $('clear').addEventListener('click', () => {
    log.length = 0;
    $('log').replaceChildren();
  });
  harness.run = run;
  harness.control = control;
  harness.set = (values) => {
    for (const [id, value] of Object.entries(values)) $(id).value = value;
    contextChanged();
  };

  rpc('tools/list', {}).then((response) => {
    tools = (response.result && response.result.tools) || [];
    if (response.error) addLog('warn', `tools/list failed: ${response.error.message}`);
    for (const tool of tools) {
      const uri =
        tool._meta &&
        ((tool._meta.ui && tool._meta.ui.resourceUri) || tool._meta['ui/resourceUri']);
      if (!uri) continue;
      const option = document.createElement('option');
      option.value = tool.name;
      option.textContent = tool.name;
      $('tool').append(option);
    }
    for (const id of ['tool', 'args', 'width', 'theme', 'styles'])
      if (params.has(id)) $(id).value = params.get(id);
    contextChanged();
    harness.ready = true;
    if (params.get('run') === '1') run();
  });
}
