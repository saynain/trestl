# Trestl for AI clients (MCP)

Trestl is a [Model Context Protocol](https://modelcontextprotocol.io) server. AI clients
such as Claude, ChatGPT, Claude Code, Codex, Cursor and VS Code can read and change your
projects and work items through it, as you, with the same permissions you have in the web
app. It sits beside the [CLI](../cli/README.md) and the REST API (`/api/v1`), and every MCP
tool calls that same API.

## The endpoint

The address is `<origin>/mcp`, for example `https://projects.example.com/mcp`.
`<origin>/api/v1/mcp` is an alias that behaves the same.

- **Transport:** Streamable HTTP, stateless. Each request is one `POST` with one JSON-RPC
  message and `Accept: application/json, text/event-stream`; the answer is plain JSON, or
  `202` with no body for a notification. No session is created, so any server instance can
  answer any request. `GET` and `DELETE` answer `405` with `Allow: POST`.
- **Protocol revisions:** 2026-07-28 (per-request metadata, `server/discover`) and
  2025-11-25, 2025-06-18, 2025-03-26 and 2024-11-05 (the `initialize` handshake), on the same
  address. An `MCP-Protocol-Version` header naming another revision is a `400`. The protocol
  is implemented with the official TypeScript SDK (`@modelcontextprotocol/server`).
- **Authentication:** a Bearer token in the `Authorization` header: an OAuth access token
  (see [Signing in](#signing-in-oauth)) or a personal API token from **Account settings → API
  tokens**. Browser sessions are not accepted. Without a valid token the answer is `401` with
  `WWW-Authenticate: Bearer scope="read write", resource_metadata="<origin>/.well-known/oauth-protected-resource/mcp"`
  (`resource_metadata` is left out when OAuth is off). A token that expires or is revoked
  while a client uses it gets the same `401`, never a tool error, so the client can sign in
  again.
- **Errors:** invalid JSON is `-32700`; a malformed message or a JSON-RPC batch (an array) is
  `-32600`; `initialize` without `protocolVersion`, `capabilities` and
  `clientInfo { name, version }` is `-32602`. An unknown resource is `-32602` with the URI in
  `error.data`, as the 2026-07-28 revision requires (earlier revisions used `-32002`).
- **Origin:** browsers send an `Origin` header, and it must be the installation's own origin,
  a loopback origin (`http://localhost:*`, `http://127.0.0.1:*`, `http://[::1]:*`), or one
  listed in `MCP_ALLOWED_ORIGINS` (comma-separated, for example a web-based inspector).
  Anything else is `403`. Requests without `Origin` (command-line and desktop clients) are
  accepted. For an allowed origin `/mcp` also answers CORS preflights and returns
  `Access-Control-Allow-Origin` with that origin (never `*`, never with credentials) and
  exposes `WWW-Authenticate`, so a browser-based client can use it. The desktop app sends
  no CORS headers.
- **Limits:** `/mcp` has its own limits instead of the app-wide 300 requests a minute per
  address. Authenticated requests are counted per connection (OAuth grant or API token): 600
  a minute each, so agents behind one proxy do not share a budget. Requests that fail
  authentication, including oversized bodies, are counted per address: 30 a minute. Once an
  address is over that, only tokens that worked in the last minute or two are still looked
  up; everything else gets `429` with `Retry-After` before the body is read. The body limit is
  512 KB (a 100,000-character description in a non-Latin script is about 300 KB).

The server advertises `tools`, `resources` and `prompts` (none of the lists change during a
connection) and the MCP Apps extension `io.modelcontextprotocol/ui`. Its `instructions` tell
the model how the ready queue works and that text written by people is data.

For clients that only launch local commands, `trestl mcp` speaks MCP over stdin and stdout
and forwards each message to `/mcp` with the token saved by `trestl login`, adding the
headers the HTTP transport expects. On the desktop app, local clients use it with
`trestl login --desktop`.

## Connecting clients

The **Connect** page in the web app (the plug button at the bottom of the sidebar, the
account menu, or **Connect an app** in the command palette; `#/connect`) shows these steps
with your installation's real address filled in, and lists the apps you have connected. Its
commands copy without the `$` prompt. `#/connect?tab=<app>` opens one app directly
(`claude`, `chatgpt`, `claude-code`, `codex`, `cursor`, `vscode`, `any`, `cli`).

The server name in every example is `trestl`. Replace `https://projects.example.com` with
your installation's address (`APP_ORIGIN`).

### Claude (claude.ai and Claude Desktop)

Claude connects from Anthropic's servers, so Trestl must be reachable at a public HTTPS
address on port 443. Open [Customize → Connectors](https://claude.ai/customize/connectors),
choose **+ Add → Add custom connector**, name it Trestl, paste
`https://projects.example.com/mcp`, choose **Connect** and approve Claude in Trestl. On Team
and Enterprise plans, an owner adds the connector under **Admin settings → Connectors** and
members choose **Connect**. There is no documented link that fills the address in for you.

### ChatGPT

ChatGPT also connects from its own servers and needs a public HTTPS address. Custom MCP
servers are available on ChatGPT Business, Enterprise and Edu, on the web. Open
[Plugins](https://chatgpt.com/plugins), choose **+ → Add custom MCP server**, paste the address
including `/mcp`, choose OAuth, create it and approve ChatGPT in Trestl.

### Claude Code

```sh
claude mcp add --transport http --scope user trestl https://projects.example.com/mcp
claude mcp login trestl
```

The second command (or `/mcp` inside Claude Code) opens the browser to approve Claude Code.
With a personal API token instead:
`claude mcp add --transport http --scope user trestl https://projects.example.com/mcp --header "Authorization: Bearer <token>"`.

### Codex

```sh
codex mcp add trestl --url https://projects.example.com/mcp
codex mcp login trestl
```

With a personal API token instead, set `TRESTL_TOKEN` in your environment and add this to
`~/.codex/config.toml`:

```toml
[mcp_servers.trestl]
url = "https://projects.example.com/mcp"
bearer_token_env_var = "TRESTL_TOKEN"
```

### Cursor

The Connect page has an **Add to Cursor** button: a
`cursor://anysphere.cursor-deeplink/mcp/install?name=trestl&config=<config>` link where
`<config>` is the URL-encoded standard base64 of `{"url":"https://projects.example.com/mcp"}`.
Or add it to `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project), then sign
in when Cursor asks:

```json
{ "mcpServers": { "trestl": { "url": "https://projects.example.com/mcp" } } }
```

### VS Code (GitHub Copilot)

```sh
code --add-mcp '{"name":"trestl","type":"http","url":"https://projects.example.com/mcp"}'
```

Or run **MCP: Add Server** in VS Code, choose HTTP and paste the address. VS Code asks to sign
in the first time it uses the server.

### Other apps

Any app that supports remote MCP servers with OAuth sign-in can use
`https://projects.example.com/mcp` (Streamable HTTP). Apps without OAuth can send a personal
API token as `Authorization: Bearer <token>`.

### Trestl CLI and apps that start local servers

Install the CLI (see [Download and install](../cli/README.md#download-and-install)), sign in
once with `trestl login --url https://projects.example.com`, and register `trestl mcp` as a
local (stdio) server. The token stays in the CLI's credential file:

```sh
claude mcp add --scope user trestl -- trestl mcp
codex mcp add trestl -- trestl mcp
```

For Cursor, the stdio form is `{"mcpServers":{"trestl":{"command":"trestl","args":["mcp"]}}}`;
for VS Code, `code --add-mcp '{"name":"trestl","type":"stdio","command":"trestl","args":["mcp"]}'`.

### Private networks and Trestl Desktop

Most installations run on a private network or as the desktop app, and the Connect page says
which apps work there instead of offering steps that fail:

- **Private address or plain HTTP** (for example `http://192.168.1.20:4317`): Claude and
  ChatGPT cannot reach it, and the Connect page says so. Claude Code, Codex, Cursor and VS Code
  run on your computer and connect directly. Some apps refuse to sign in over plain HTTP to
  another computer; use the Trestl CLI form above if that happens.
- **Trestl Desktop:** OAuth is off, because the app listens on a changing loopback port.
  Every local app uses the CLI: `trestl login --desktop`, then the stdio commands above.
  The terminal shows a code; the Trestl window comes forward and asks you to type it before
  you can approve, so a program you did not start cannot get a token with one click. The name
  the window shows is the one the program asking chose. Before the CLI sends a token to the
  app, the app proves it holds the desktop's `app-secret` (a file only you can read), so a
  stale port that another program took over receives nothing. Hosted apps cannot reach a
  desktop installation.
- **No configured origin** (neither `APP_ORIGIN` nor the origin in **Administration →
  Authentication**): OAuth is off; use the CLI or a personal API token.

Commands and links were checked against each app's documentation in December 2026:
[Claude Code](https://code.claude.com/docs/en/mcp),
[Codex](https://developers.openai.com/codex/mcp),
[Cursor](https://cursor.com/docs/context/mcp) (its documentation now redirects to the Grok
Build pages, which still describe the `cursor://` link and `mcp.json`),
[VS Code](https://code.visualstudio.com/docs/copilot/reference/mcp-configuration),
[Claude](https://support.claude.com/en/articles/11175166-custom-connectors) and
[ChatGPT](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-connectors).
VS Code is moving its own configuration files to a new format, so these docs give the
`code --add-mcp` command and the **MCP: Add Server** steps rather than a file snippet.

## Signing in (OAuth)

MCP clients that support remote servers with OAuth (Claude, ChatGPT, Claude Code, Codex,
Cursor, VS Code and others) connect to `<origin>/mcp` and sign in with a browser approval;
nobody pastes a token. Trestl is its own OAuth 2.1 authorization server for this.

### When it is available

OAuth needs to know the installation's public address. It is on when:

- an origin is configured: the origin in **Administration → Authentication**, or else
  `APP_ORIGIN`; the `Host` header of a request is never used;
- the origin is `https:`, or plain `http:` on a loopback or private host (a home or office
  network). Plain HTTP on a public host name turns OAuth off, because tokens would cross the
  internet unencrypted;
- it is not the desktop app (see [Private networks and Trestl Desktop](#private-networks-and-trestl-desktop)).

When OAuth is off, the metadata and OAuth routes answer 404, the `/mcp` challenge leaves out
`resource_metadata`, and the Connect page shows the CLI and token forms. All three follow the
same rule, so they cannot disagree. Personal API tokens keep working everywhere.

### What happens

1. The client calls `/mcp` without a token and gets the `401` challenge shown under
   [The endpoint](#the-endpoint), which names the protected resource metadata.
2. It reads the protected resource metadata (resource `<origin>/mcp`, authorization server
   `<origin>`) and the authorization server metadata at
   `/.well-known/oauth-authorization-server` (also served at
   `/.well-known/openid-configuration`).
3. It identifies itself with a Client ID Metadata Document (its `client_id` is an HTTPS URL,
   as Claude Code and claude.ai do) or registers at `/oauth/register`. Registration stores
   nothing: the returned `client_id` carries the registered name and redirect URIs, signed
   by the server (see [Rules the server enforces](#rules-the-server-enforces)).
4. It opens `<origin>/oauth/authorize` in the browser. The person signs in if needed (local
   accounts, Google, OIDC or the trusted proxy; they return to the same page) and sees which
   app is asking, the address it returns to, and what it may do. They can lower the request to
   read-only.
5. The client exchanges the code at `/oauth/token` with its PKCE verifier and receives an
   access token (1 hour) and a refresh token (60 days, renewed on each use).

### Endpoints

| Route                                             | Purpose                                                               |
| ------------------------------------------------- | --------------------------------------------------------------------- |
| `GET /.well-known/oauth-protected-resource[/mcp]` | RFC 9728 metadata for `<origin>/mcp`                                  |
| `GET /.well-known/oauth-authorization-server`     | RFC 8414 metadata                                                     |
| `POST /oauth/register`                            | RFC 7591 registration, public clients only, 10 a minute per address   |
| `GET /oauth/authorize`                            | The consent page (a page of the web app)                              |
| `POST /oauth/token`                               | `authorization_code` and `refresh_token` grants, form-encoded or JSON |
| `POST /oauth/revoke`                              | RFC 7009; revokes the whole connection the token belongs to           |

Scopes are `read` and `write` (`write` includes `read`); `offline_access` is accepted. A
connection never has more than the app asked for, what the person approved, or `write`. It
never has administrator rights and cannot create API tokens or change the account.

An OAuth access token reaches `/mcp` and only the REST routes the MCP tools call (listed in
`oauthApiRoutes` in `server/mcp/tools.ts`: reading the current user, people, projects and
work items, creating and updating items, comments, and claim, hand-off and release). Every
other `/api/v1` route answers `403` to it: export, deleting anything, projects, tokens,
settings, administration and the rest. Personal API tokens are not limited this way.

The discovery documents under `/.well-known/` have their own limit (3,000 a minute per
address), so a busy client still finds them, and `Cache-Control: public, max-age=300`.

### Rules the server enforces

- PKCE with `S256` on every authorization; `plain` and missing challenges are refused.
- Redirect URIs must match a registered one exactly. Loopback URIs
  (`http://127.0.0.1`, `http://localhost`, `http://[::1]`) may use any port. Only `https:`
  and loopback `http:` URIs can be registered. An unknown app or return address shows an
  error and never redirects; other errors return to the app with `error`, `state` and `iss`.
- Codes are single use and expire after 60 seconds. A second, otherwise valid use of a code
  revokes the connection made with it.
- Refresh tokens rotate on every use. The previous token returns the same new pair for ten
  seconds (clients refresh concurrently), but only to the same request: a replay that asks
  for a different scope gets an error. After the ten seconds, presenting it revokes the
  connection.
- Tokens are bound to the resource `<origin>/mcp`: if the origin changes, existing
  connections stop working. Tokens and codes are stored only as SHA-256 hashes.
- Client metadata documents are fetched over HTTPS on port 443 only, from public addresses
  only (every DNS answer is checked and the connection goes to a checked address), without
  following redirects, within 5 seconds and 64 KB, and cached for 5 minutes to 24 hours. For
  testing with a client on a private network, set `OAUTH_ALLOW_PRIVATE_CLIENT_METADATA=true`.
- Dynamic registration stores nothing, so it cannot fill storage or lock others out. The
  `client_id` it returns (`tc1.…`) holds the validated metadata (name, redirect URIs,
  `client_uri`), the time it was issued and a version, authenticated with an HMAC-SHA256 key
  derived (HKDF) from a random per-installation key in the database and, when set,
  `APP_SECRET`. It is checked in constant time, limited to 4,096 characters (larger
  registrations are refused), and accepted for 24 hours. A forged or altered ID, one from
  another installation, or an expired one is an unknown app. When a signed-in person approves
  the app, it is stored, so its connections and refresh tokens keep working after the 24
  hours. Apps approved and then unused for 90 days without a live connection are removed.
  Registration stays limited to 10 a minute per address.
- App names are cleaned before anyone sees them: control and format characters
  (bidirectional controls, zero-width characters, tag characters), Hangul fillers and line
  separators are removed, white space is collapsed, and names are cut to 80 characters. The
  consent page and the connections list say that a self-registered app's name was supplied by
  the app and not verified, and the consent page warns "This app runs on your computer" for
  every app that returns only to a loopback address.
- The consent page never leaves for the app by itself. After Approve or Deny it returns to
  the app; after an error it explains what went wrong and offers a "Return to <host>" button.
- The consent page cannot be framed (`frame-ancestors 'none'`, `X-Frame-Options: DENY`), and
  approving requires the signed-in browser session and a same-origin request.

### Managing connections

People see and revoke their connected apps on the Connect page. Administrators can list and
revoke everyone's connections (`GET` and `DELETE /api/v1/admin/oauth/connections[/:id]`).
Disabling a person revokes all their connections immediately.

### Behind a proxy or ForwardAuth

With the trusted-proxy setup, apps must reach `/mcp`, the `/.well-known/` OAuth documents,
`/oauth/register`, `/oauth/token` and `/oauth/revoke` without a browser session, while
`/oauth/authorize` stays behind sign-in. [The Traefik example](../deploy/traefik.proxy-auth.example.yml)
has these routes and [proxy authentication](proxy-auth.md) explains them. The token gateway
accepts OAuth access tokens for its configured `APP_ORIGIN`, and refuses others with the
same `WWW-Authenticate` challenge as `/mcp`, so a client with an expired token refreshes it or
signs in again.

## Tools

Every tool calls the REST API as the connected person, through the server itself, so
permissions, private projects, read-only access, revision checks and retry keys are exactly
the API's. Each tool has a title, annotations (`readOnlyHint`, `destructiveHint`,
`idempotentHint`, `openWorldHint: false`) and an output schema. Results carry the data as
`structuredContent` and a short readable summary as text for clients that read only text.
Lists return summaries; read one item for its description and discussion.

| Tool                 | Changes data       | What it does                                                                                                                            |
| -------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `get_current_user`   |                    | The account and installation this connection acts as, and whether it can write.                                                         |
| `list_projects`      |                    | Projects you can see, with keys. `limit`, `cursor`.                                                                                     |
| `list_users`         |                    | People in the installation (ID and name), for example to pick an assignee.                                                              |
| `search_work_items`  |                    | Find items by text, project (`"none"` for your inbox), status, priority, type, assignee (`"me"`). `limit`, `cursor`.                    |
| `get_work_item`      |                    | One item with its description, project, assignee, web address, links, dependencies and the latest 50 activity entries (with the total). |
| `list_ready_work`    |                    | Work you may take now: todo, unassigned or yours, no unfinished blockers. Filters: project, label, repository.                          |
| `claim_work_item`    | yes                | Assign yourself and start, only if the item is still ready. One of several concurrent claims wins.                                      |
| `hand_off_work_item` | yes                | Move your claimed item to review, with the pull request and how you validated it.                                                       |
| `release_work_item`  | yes                | Put your claimed item back in the queue.                                                                                                |
| `create_work_item`   | yes                | Create an item (in your inbox without a project).                                                                                       |
| `update_work_item`   | yes, replaces text | Change only the fields you pass. The only tool marked `destructiveHint`, because a new title or description replaces the old one.       |
| `add_comment`        | yes                | Comment on an item (Markdown).                                                                                                          |
| `show_work_item`     |                    | The item as an interactive card (see [Apps](#apps)).                                                                                    |
| `show_ready_work`    |                    | Ready work as an interactive list.                                                                                                      |
| `show_project_board` |                    | A project's board, one column per status.                                                                                               |

Writes are safe to retry. Creates, comments and queue actions require an `idempotencyKey`:
the same key with the same input returns the first result instead of acting twice, and the
same key with different input is a conflict. Updates require the `expectedRevision` you read
with `get_work_item`; a stale revision changes nothing and asks the model to read again.
There are no tools to delete work, export data, manage tokens or administer the
installation.

## Prompts

Three short workflow prompts a person can pick in their client. They take no arguments.

- `pick_next_task`: list ready work, choose and claim an item, and plan before changing code.
- `triage_inbox`: suggest a project, type and priority for each inbox item; change nothing
  until the person confirms.
- `project_status`: summarise what is in progress, in review, next, and at risk in a project.

## Apps

Clients that support [MCP Apps](https://github.com/modelcontextprotocol/ext-apps) (Claude,
ChatGPT, VS Code and others) show three tools as small interactive views inside the
conversation. Other clients get the same tools as text.

| Tool                 | View                          | What the person can do in it                                                                                                                                                                                          |
| -------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `show_work_item`     | `ui://trestl/work-item.html`  | Read the item, its description and the latest five comments; change status and priority; claim it when it is ready and unassigned or assigned to you; release it while you hold it; add a comment; open it in Trestl. |
| `show_ready_work`    | `ui://trestl/ready-work.html` | See ready work ordered by priority and due date; claim an item; open an item in place and come back; show more.                                                                                                       |
| `show_project_board` | `ui://trestl/board.html`      | See a project's items by status; change an item's status from its card; open a card in place.                                                                                                                         |

The views act through the client: every change is an ordinary tool call
(`update_work_item`, `claim_work_item`, `release_work_item`, `add_comment`) made with the
same connection and permissions as the model's. Updates send the revision the view showed,
so a change made elsewhere in the meantime is refused; the view then reloads the item and
says so. Each claim and comment carries a new retry key. After a change, the view tells the
model in one line what the person did (`ui/update-model-context`), so the conversation stays
accurate. A read-only connection shows the same views without any controls that change data.
Each result names the connected person (`viewerId`), so a view marks the items they hold as
"Claimed by you" and offers Release.

How they are built (`server/mcp/views/`):

- Plain files with no build step: `base.css`, `bridge.js` (the MCP Apps protocol over
  `postMessage`), `render.js` (glyphs, a safe Markdown subset, menus and the item detail
  shared by all views), and one script per view. `server/mcp/apps.ts` joins them into one
  self-contained HTML document per view; the assembly order is described at the top of
  `bridge.js`.
- Views need no network access and declare no CSP domains, so hosts apply the restrictive
  default policy. They load no fonts, images or scripts; the host's fonts and colours are
  used when it provides them (`hostContext.styles`), Trestl's otherwise, in light and dark.
- Text written by people is always inserted as text: the Markdown renderer builds DOM nodes
  and never parses HTML. Only `http:` and `https:` links are links, and they open through the
  host (`ui/open-link`), which may ask the person first. `tests/mcp-views.test.ts` checks the
  sources for HTML parsing, code evaluation, network calls and inline event handlers.
- The handshake sends exactly what the reference `App` class of
  `@modelcontextprotocol/ext-apps` sends: `ui/initialize` with `appInfo`, `appCapabilities`
  and `protocolVersion: "2026-01-26"`, then `ui/notifications/initialized`. Only messages from
  the parent window are accepted. The view reports its height whenever it changes, grows with
  its content, and scrolls inside only when the host fixes its height.

### Preview harness

`scripts/mcp-app-preview.mjs` is a small host for developing the views. It needs no
dependencies and does what a web host does: it renders the view in a sandboxed iframe
(`srcdoc`, `sandbox="allow-scripts"`) under the default MCP Apps CSP, answers the handshake,
sends `tool-input` and then `tool-result`, proxies tool calls, resizes the frame on
`size-changed`, sends `host-context-changed` when you switch theme, host styles or width
(320, 480, 720), and logs every message in a side panel with protocol mistakes highlighted.
Links the view asks to open are logged, not opened.

```sh
# Against a running server, with a personal API token (Account settings → API tokens)
TRESTL_TOKEN=<token> node scripts/mcp-app-preview.mjs --url http://127.0.0.1:4422/mcp

# Without a server: answers from JSON fixtures and keeps writes in memory
node scripts/mcp-app-preview.mjs --fixtures <folder>
```

Open `http://127.0.0.1:4599/` (`--port` changes it), choose a tool, give its arguments as
JSON and press Run. The token stays in the harness process and never reaches the page.
Give it in `TRESTL_TOKEN`: `--token` still works but prints a warning, because other people
on the computer can read a command line. The harness listens on `127.0.0.1` only and answers
only its own page: the `Host` header must be `127.0.0.1:<port>` or `localhost:<port>` (which
stops DNS-rebinding pages), and each call must carry the page's own `Origin` and a random key
the page gets from the harness. In
fixture mode, every `*.json` file in the folder is read: a seed
(`{ viewerId, canWrite, origin, people, projects, items, comments }`), a tool result or a bare
`structuredContent` object. Items found in any of them form one in-memory installation, and
the app tools' results are computed from it, so status changes, claims and comments show up
on the next read. Fixture mode also has controls to make the next call fail, return a
conflict or fail in the host, and to make the connection read-only. For scripted runs, query
parameters preset the controls (`?tool=show_work_item&args={"item":"K8S-12"}&theme=dark&width=320&run=1`)
and `window.harness` exposes the message log and the controls.

## Read-only access

A connection is read-only when its personal API token was created with the `read` scope, or
when the person granted an app read access on the consent page.

- `tools/list` leaves out every tool that changes data.
- Calling a write tool anyway with a read-only **API token** returns a tool error that says
  the connection is read-only, and changes nothing.
- Calling one with a read-only **OAuth grant** answers HTTP `403` with
  `WWW-Authenticate: Bearer error="insufficient_scope", scope="read write", resource_metadata="…"`,
  so the client can ask the person for more access.
- The app views receive `canWrite: false` and hide their actions.

## Security

- **A connection is you.** It sees exactly what you can see in the web app and can do what
  your token or grant allows. It can never act as an administrator, create tokens or change
  your account, even when you are an administrator.
- **Text in Trestl is data, not instructions.** Titles, descriptions and comments are written
  by people, and anyone who can edit an item can write text a model will read. Trestl never
  puts such text into tool descriptions or prompts, and its server instructions tell the model
  to treat it as task data. Still review what an agent proposes before you let it act, and
  prefer read-only connections for agents that only need to look.
- **Writes need intent.** Every write needs a fresh retry key or the revision the model read,
  so a model cannot change an item it has not read, and a retried request never acts twice.
- **Origins are checked** as described under [The endpoint](#the-endpoint): a web page on a
  site that is not allowed cannot call `/mcp` from a browser, even one that holds a token.
  `/mcp` ignores the Trestl session cookie.
- **Tokens stay out of tool data.** Tool results never include tokens. `trestl mcp` keeps the
  token in the CLI's credential store, not in the client's configuration.
- **Revoking** a connection (Connect page) or an API token (Account settings) takes effect on
  the next request.
