/*
 * What the Connect page shows for each app: commands, links, config snippets and steps, built from
 * the server's MCP information. Pure functions, so every app's output is tested
 * (tests/connect.test.ts). Each command and link was checked against the app's documentation;
 * docs/mcp.md lists the sources.
 */

export type Reach = 'public' | 'private' | 'loopback';

/** `GET /api/v1/mcp/info`, or the same derived from the page's origin on an older server. */
export interface McpInfo {
  url: string;
  origin: string;
  oauth: boolean;
  desktop: boolean;
  https: boolean;
  reach: Reach;
  /** True when the server has no `/api/v1/mcp/info` route and the values were derived here. */
  legacy?: boolean;
}

export type ConnectClient =
  'claude' | 'chatgpt' | 'claude-code' | 'codex' | 'cursor' | 'vscode' | 'any' | 'cli';
export type ConnectTab =
  'claude' | 'chatgpt' | 'claude-code' | 'codex' | 'cursor' | 'other' | 'cli';

export const connectTabs: { id: ConnectTab; label: string }[] = [
  { id: 'claude', label: 'Claude' },
  { id: 'chatgpt', label: 'ChatGPT' },
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'other', label: 'Other apps' },
  { id: 'cli', label: 'Trestl CLI' },
];
/** The inner switch of "Other apps". */
export const otherClients: { id: 'vscode' | 'any'; label: string }[] = [
  { id: 'vscode', label: 'VS Code' },
  { id: 'any', label: 'Any MCP app' },
];
export const clientNames: Record<ConnectClient, string> = {
  claude: 'Claude',
  chatgpt: 'ChatGPT',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor',
  vscode: 'VS Code',
  any: 'any MCP app',
  cli: 'Trestl CLI',
};
const clients = Object.keys(clientNames) as ConnectClient[];
export const isConnectClient = (value: unknown): value is ConnectClient =>
  typeof value === 'string' && (clients as string[]).includes(value);
export const tabOf = (client: ConnectClient): ConnectTab =>
  client === 'vscode' || client === 'any' ? 'other' : client;

/** Hosts that answer only on this computer, and hosts on a private network. */
export function classifyHost(hostname: string): Reach {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return 'loopback';
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 127) return 'loopback';
    if (
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      a === 0
    )
      return 'private';
    return 'public';
  }
  if (host.includes(':')) {
    // IPv6: unique-local fc00::/7 and link-local fe80::/10.
    if (/^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host)) return 'private';
    if (host.startsWith('::ffff:')) return classifyHost(host.slice(7));
    return 'public';
  }
  if (!host.includes('.') || host.endsWith('.local')) return 'private';
  return 'public';
}

/** What an older server without `/api/v1/mcp/info` can still be told: its address, token access. */
export function fallbackInfo(origin: string, desktop: boolean): McpInfo {
  const url = new URL(origin);
  return {
    url: `${url.origin}/api/v1/mcp`,
    origin: url.origin,
    oauth: false,
    desktop,
    https: url.protocol === 'https:',
    reach: classifyHost(url.hostname),
    legacy: true,
  };
}

/** Quote a word for POSIX shells (and zsh) only when it needs quoting. */
export function shellQuote(value: string) {
  if (/^[A-Za-z0-9_\-.,:/@%+=]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Standard base64 of a value's JSON, from its UTF-8 bytes. */
export function base64Json(value: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Cursor's install link: the server's own config object, base64 then URL-encoded. */
export function cursorInstallLink(config: Record<string, unknown>) {
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=trestl&config=${encodeURIComponent(base64Json(config))}`;
}

const stdio = { command: 'trestl', args: ['mcp'] };

export type HostedProblem = 'desktop' | 'no-oauth' | 'not-public' | 'port';
/**
 * Claude and ChatGPT connect from their own servers: they need a public HTTPS address and OAuth.
 * Claude also connects only on port 443.
 */
export function hostedProblem(info: McpInfo, client: 'claude' | 'chatgpt'): HostedProblem | null {
  if (info.desktop) return 'desktop';
  if (!info.oauth) return 'no-oauth';
  if (!info.https || info.reach !== 'public') return 'not-public';
  if (client === 'claude' && new URL(info.origin).port) return 'port';
  return null;
}

export interface GuideSection {
  title: string;
  lines: string[];
  note?: string;
}
export interface Guide {
  client: ConnectClient;
  heading: string;
  lead: string;
  /** Commands for a terminal, one per line, without a prompt. */
  terminal?: string[];
  /** A primary link button (deep link or the app's settings page). */
  link?: { label: string; href: string };
  /** Shown instead of the action when this app cannot connect to this installation. */
  notice?: string;
  /** A button to the tab that does work here, beside a notice. */
  instead?: { label: string; client: ConnectClient };
  /** One quiet line under the action. */
  note?: string;
  /** Numbered sections in place of a single terminal (the Trestl CLI). */
  sections?: GuideSection[];
  /** The "How to connect" dialog: paragraphs, then numbered steps. Text between backticks is code. */
  preface?: string[];
  steps: string[];
  /** A quiet line after the steps. */
  footnote?: string;
  snippets: { label: string; code: string }[];
  /** "Use a token instead", for apps that take a static header. */
  token?: { text: string; code: string; command?: boolean };
  /** The read-only field under the action. */
  field: { label: string; value: string } | null;
}

export interface GuideOptions {
  /** The CLI release that matches this server, for the install commands. */
  cliVersion: string;
}

const insecureNote =
  'Some apps sign in only over HTTPS. If signing in fails, use the Trestl CLI instead.';

export function connectGuide(client: ConnectClient, info: McpInfo, options: GuideOptions): Guide {
  const url = shellQuote(info.url);
  const viaCli = !info.oauth;
  const login = info.desktop
    ? 'trestl login --desktop'
    : `trestl login --url ${shellQuote(info.origin)}`;
  const address = { label: 'Server address', value: info.url };
  const command = { label: 'Command', value: 'trestl mcp' };
  const cliLead = (app: string) =>
    info.desktop
      ? `Sign the Trestl CLI in to this app, then add it to ${app}. You approve the sign-in in this window.`
      : `Sign the Trestl CLI in, then add it to ${app}. The CLI keeps the token, so ${app} never sees it.`;
  const cliNote = 'Needs the Trestl CLI.';
  const cliSteps = (app: string, add: string) => [
    'Install the Trestl CLI (see the Trestl CLI tab).',
    info.desktop
      ? 'Run `trestl login --desktop` and approve the request in this window.'
      : `Run \`${login}\` and approve the request in your browser.`,
    add,
    `Ask ${app} about your work, for example “What is ready for me?”`,
  ];
  // Plain HTTP on another computer: clients may refuse to sign in.
  const insecure = info.oauth && !info.https && info.reach !== 'loopback';
  switch (client) {
    case 'claude':
    case 'chatgpt': {
      const name = clientNames[client];
      const problem = hostedProblem(info, client);
      const company = client === 'claude' ? 'Anthropic' : 'OpenAI';
      const local = client === 'claude' ? 'claude-code' : 'codex';
      const heading = `Use Trestl in ${name}`;
      const footnote =
        client === 'claude'
          ? 'On Team and Enterprise plans, an owner adds the connector under Admin settings → Connectors first. Members then choose Connect.'
          : undefined;
      const setup =
        client === 'claude'
          ? [
              'Open Claude and go to Customize → Connectors.',
              'Choose + Add, then Add custom connector.',
              'Name it Trestl and paste the server address.',
              'Choose Connect, then approve Claude in the window that opens.',
            ]
          : [
              'Open ChatGPT on the web and go to Plugins.',
              'Choose +, then Add custom MCP server.',
              'Paste the server address, including `/mcp`.',
              'Choose OAuth for authentication and create it.',
              'Approve ChatGPT in the window that opens.',
            ];
      if (problem) {
        const notice =
          problem === 'desktop'
            ? `Trestl Desktop runs only on this computer, so ${name} cannot reach it. Coding tools on this computer can, through the Trestl CLI.`
            : problem === 'no-oauth'
              ? `${name} signs in to Trestl, and this server does not offer app sign-in. An administrator turns it on by setting APP_ORIGIN to the address people use to open Trestl.`
              : problem === 'port'
                ? `Claude connects only on port 443, so this installation must be reachable at a public HTTPS address without a port. It is currently ${info.origin}.`
                : `${name} connects from ${company}’s servers, so this installation must be reachable at a public HTTPS address. It is currently ${info.origin}.`;
        const preface =
          problem === 'desktop'
            ? [
                `${name} needs a Trestl server it can reach over the internet. To use Trestl from this computer, set up ${clientNames[local]} or another coding tool with the Trestl CLI.`,
              ]
            : problem === 'no-oauth'
              ? [
                  `First, an administrator sets APP_ORIGIN to the address people use to open Trestl and restarts it. ${name} also needs that address to be public HTTPS. Then:`,
                ]
              : [
                  `First, an administrator puts Trestl behind a public HTTPS address${client === 'claude' ? ' on port 443' : ''}, for example with a reverse proxy or a tunnel, and sets APP_ORIGIN to it. Until then, coding tools on your computer work on a private network. Then:`,
                ];
        return {
          client,
          heading,
          lead: '',
          notice,
          instead: { label: `Set up ${clientNames[local]}`, client: local },
          preface,
          steps: problem === 'desktop' ? [] : setup,
          footnote: problem === 'desktop' ? undefined : footnote,
          snippets: [],
          field: info.desktop ? null : address,
        };
      }
      return {
        client,
        heading,
        lead:
          client === 'claude'
            ? 'Claude can’t fill in the address for you. Copy it below, then add Trestl as a custom connector.'
            : 'Copy the address below, then add Trestl as a custom MCP server. Available on ChatGPT Business, Enterprise and Edu.',
        link:
          client === 'claude'
            ? { label: 'Open Claude connectors', href: 'https://claude.ai/customize/connectors' }
            : { label: 'Open ChatGPT', href: 'https://chatgpt.com/plugins' },
        steps: setup,
        footnote,
        snippets: [],
        field: address,
      };
    }
    case 'claude-code': {
      const heading = 'Use Trestl in Claude Code';
      const token = {
        text: 'To use a personal API token instead of signing in, create one under Account settings → API tokens and add it as a header:',
        code: `claude mcp add --transport http --scope user trestl ${url} --header "Authorization: Bearer <token>"`,
        command: true,
      };
      if (viaCli)
        return {
          client,
          heading,
          lead: cliLead('Claude Code'),
          terminal: [login, 'claude mcp add --scope user trestl -- trestl mcp'],
          note: cliNote,
          steps: cliSteps(
            'Claude Code',
            'Run `claude mcp add --scope user trestl -- trestl mcp` to add Trestl for all your projects.',
          ),
          snippets: [],
          token: info.desktop ? undefined : token,
          field: info.desktop ? command : address,
        };
      return {
        client,
        heading,
        lead: 'Run both commands in a terminal. The second opens your browser so you can approve Claude Code.',
        terminal: [
          `claude mcp add --transport http --scope user trestl ${url}`,
          'claude mcp login trestl',
        ],
        note: insecure ? insecureNote : undefined,
        steps: [
          'Run the first command. It adds Trestl to Claude Code for all your projects.',
          'Run `claude mcp login trestl`, or type `/mcp` in Claude Code and choose trestl.',
          'Approve Claude Code in the browser window that opens.',
          'Ask Claude Code about your work, for example “What is ready for me?”',
        ],
        snippets: [],
        token,
        field: address,
      };
    }
    case 'codex': {
      const heading = 'Use Trestl in Codex';
      const token = {
        text: 'To use a personal API token instead of signing in, create one under Account settings → API tokens, set it as TRESTL_TOKEN in your environment, and add this to ~/.codex/config.toml:',
        code: `[mcp_servers.trestl]\nurl = ${JSON.stringify(info.url)}\nbearer_token_env_var = "TRESTL_TOKEN"`,
      };
      if (viaCli)
        return {
          client,
          heading,
          lead: cliLead('Codex'),
          terminal: [login, 'codex mcp add trestl -- trestl mcp'],
          note: cliNote,
          steps: cliSteps('Codex', 'Run `codex mcp add trestl -- trestl mcp`.'),
          snippets: [],
          token: info.desktop ? undefined : token,
          field: info.desktop ? command : address,
        };
      return {
        client,
        heading,
        lead: 'Run both commands in a terminal. The second opens your browser so you can approve Codex.',
        terminal: [`codex mcp add trestl --url ${url}`, 'codex mcp login trestl'],
        note: insecure ? insecureNote : undefined,
        steps: [
          'Run the first command. It adds Trestl to ~/.codex/config.toml.',
          'Run `codex mcp login trestl`.',
          'Approve Codex in the browser window that opens.',
          'Ask Codex about your work, for example “What is ready for me?”',
        ],
        snippets: [],
        token,
        field: address,
      };
    }
    case 'cursor': {
      const heading = 'Use Trestl in Cursor';
      if (viaCli)
        return {
          client,
          heading,
          lead: info.desktop
            ? 'Sign the Trestl CLI in to this app, then add it to Cursor. You approve the sign-in in this window.'
            : 'Sign the Trestl CLI in, then add it to Cursor. The CLI keeps the token, so Cursor never sees it.',
          terminal: [login],
          link: { label: 'Add to Cursor', href: cursorInstallLink(stdio) },
          note: cliNote,
          steps: cliSteps(
            'Cursor',
            'Choose Add to Cursor and confirm in Cursor, or add the configuration below to `~/.cursor/mcp.json`.',
          ),
          snippets: [
            {
              label: '~/.cursor/mcp.json',
              code: JSON.stringify({ mcpServers: { trestl: stdio } }, null, 2),
            },
          ],
          field: info.desktop ? command : address,
        };
      return {
        client,
        heading,
        lead: 'Opens Cursor with Trestl filled in. Confirm, then sign in when Cursor asks.',
        link: { label: 'Add to Cursor', href: cursorInstallLink({ url: info.url }) },
        note: insecure ? insecureNote : undefined,
        steps: [
          'Choose Add to Cursor and confirm in Cursor, or add the configuration below to `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project).',
          'When Cursor shows that trestl needs to sign in, choose it.',
          'Approve Cursor in the browser window that opens.',
        ],
        snippets: [
          {
            label: '~/.cursor/mcp.json',
            code: JSON.stringify({ mcpServers: { trestl: { url: info.url } } }, null, 2),
          },
        ],
        field: address,
      };
    }
    case 'vscode': {
      const heading = 'Use Trestl in VS Code';
      if (viaCli)
        return {
          client,
          heading,
          lead: info.desktop
            ? 'Sign the Trestl CLI in to this app, then add it to VS Code. You approve the sign-in in this window.'
            : 'Sign the Trestl CLI in, then add it to VS Code. The CLI keeps the token, so VS Code never sees it.',
          terminal: [
            login,
            `code --add-mcp ${shellQuote(JSON.stringify({ name: 'trestl', type: 'stdio', ...stdio }))}`,
          ],
          note: cliNote,
          steps: cliSteps(
            'GitHub Copilot in VS Code',
            'Run the `code --add-mcp` command, or run MCP: Add Server in VS Code, choose a command (stdio) server and enter `trestl mcp`.',
          ),
          snippets: [],
          field: info.desktop ? command : address,
        };
      return {
        client,
        heading,
        lead: 'Run the command to add Trestl to VS Code, then sign in when VS Code asks.',
        terminal: [
          `code --add-mcp ${shellQuote(JSON.stringify({ name: 'trestl', type: 'http', url: info.url }))}`,
        ],
        note: insecure ? insecureNote : undefined,
        steps: [
          'Run the command, or run MCP: Add Server in VS Code, choose HTTP, paste the server address and name it trestl.',
          'When VS Code asks to sign in to trestl, allow it.',
          'Approve VS Code in the browser window that opens.',
          'Use Trestl from GitHub Copilot Chat in agent mode.',
        ],
        snippets: [],
        field: address,
      };
    }
    case 'any': {
      const heading = 'Use Trestl in any MCP app';
      if (viaCli)
        return {
          client,
          heading,
          lead: 'Apps that start local MCP servers can run the Trestl CLI. Sign it in, then give the app the command below.',
          terminal: [login],
          note: cliNote,
          steps: [
            'Install the Trestl CLI (see the Trestl CLI tab).',
            info.desktop
              ? 'Run `trestl login --desktop` and approve the request in this window.'
              : `Run \`${login}\` and approve the request in your browser.`,
            'In your app, add a local (stdio) MCP server named trestl with the command `trestl` and the argument `mcp`.',
          ],
          snippets: [
            { label: 'Most apps’ configuration', code: JSON.stringify({ trestl: stdio }, null, 2) },
          ],
          token: info.desktop
            ? undefined
            : {
                text: 'Apps that connect by address can use a personal API token instead. Create one under Account settings → API tokens and send it as a header with every request:',
                code: 'Authorization: Bearer <token>',
              },
          field: info.desktop ? command : address,
        };
      return {
        client,
        heading,
        lead: 'Apps that support remote MCP servers with OAuth sign-in can use Trestl. Add a custom server and paste the address.',
        note: insecure ? insecureNote : undefined,
        steps: [
          'In your app, add a remote MCP server (it may be called a connector or an integration). Choose Streamable HTTP if the app asks for a transport.',
          'Name it Trestl and paste the server address.',
          'Choose OAuth if the app asks how to sign in, then approve the app in the browser window that opens.',
        ],
        snippets: [],
        token: {
          text: 'Apps without OAuth sign-in can use a personal API token instead. Create one under Account settings → API tokens and send it as a header with every request:',
          code: 'Authorization: Bearer <token>',
        },
        field: address,
      };
    }
    case 'cli': {
      const version = options.cliVersion;
      return {
        client,
        heading: 'Use Trestl from your terminal',
        lead: 'Install the CLI, sign in once, then work with projects and items from any directory.',
        sections: [
          {
            title: 'Install',
            lines: [
              `gh release download v${version} --repo saynain/trestl --pattern 'trestl-cli-*.tgz' --pattern SHA256SUMS`,
              'shasum -a 256 -c SHA256SUMS',
              `npm install --global ./trestl-cli-${version}.tgz --ignore-scripts`,
            ],
            note: 'Needs Node.js 22.9 or newer and the GitHub CLI. On Linux, check with sha256sum -c SHA256SUMS.',
          },
          {
            title: 'Sign in',
            lines: [login],
            note: info.desktop
              ? 'This window asks you to approve the CLI.'
              : 'Your browser opens so you can approve the CLI.',
          },
          {
            title: 'Find work',
            lines: ['trestl ready'],
            note: 'Lists work that is ready to pick up. Run trestl --help for every command.',
          },
          {
            title: 'Use it as an MCP server',
            lines: ['claude mcp add --scope user trestl -- trestl mcp'],
            note: 'Apps that start local MCP servers can run trestl mcp. The token stays with the CLI.',
          },
        ],
        steps: [],
        snippets: [],
        field: null,
      };
    }
  }
}

/** "Claude Code", "Claude Code and Cursor", "Claude, Claude Code and Cursor". */
export function joinNames(names: string[]) {
  const unique = [...new Set(names.filter(Boolean))];
  if (unique.length <= 1) return unique[0] ?? '';
  return `${unique.slice(0, -1).join(', ')} and ${unique[unique.length - 1]}`;
}

/** The tab to open: `?tab=` first, then the last one chosen, then the first that works here. */
export function initialClient(
  requested: string | null | undefined,
  saved: string | null | undefined,
  info: Pick<McpInfo, 'desktop' | 'oauth' | 'https' | 'reach' | 'origin'> | null,
): ConnectClient {
  if (requested === 'other')
    return isConnectClient(saved) && tabOf(saved) === 'other' ? saved : 'vscode';
  if (isConnectClient(requested)) return requested;
  if (isConnectClient(saved)) return saved;
  return info && !hostedProblem(info as McpInfo, 'claude') ? 'claude' : 'claude-code';
}

const tabKey = (userId: string) => `trestl.connect-tab.v1.${userId}`;
export function readConnectTab(userId: string): ConnectClient | null {
  try {
    const saved = localStorage.getItem(tabKey(userId));
    return isConnectClient(saved) ? saved : null;
  } catch {
    return null;
  }
}
export function saveConnectTab(userId: string, client: ConnectClient) {
  try {
    localStorage.setItem(tabKey(userId), client);
  } catch {
    /* The tab still switches when browser storage is unavailable. */
  }
}
