/*
 * What the Connect page shows for each app: commands, links, config snippets and steps, built from
 * the server's MCP information. Pure functions, so every app's output is tested
 * (tests/connect.test.ts). Each command and link was checked against the app's documentation or
 * its `--help`; docs/mcp.md lists the sources.
 */

export type Reach = 'public' | 'private' | 'loopback';

/** `GET /api/v1/mcp/info`. */
export interface McpInfo {
  url: string;
  origin: string;
  oauth: boolean;
  desktop: boolean;
  https: boolean;
  reach: Reach;
  /** `OAUTH_CONNECTION_DAYS`, when the server reports it. */
  connectionDays?: number;
}

export type ConnectClient =
  | 'claude'
  | 'chatgpt'
  | 'claude-code'
  | 'codex'
  | 'cursor'
  | 'vscode'
  | 'grok'
  | 'opencode'
  | 'any'
  | 'cli';
export type ConnectTab =
  'claude' | 'chatgpt' | 'claude-code' | 'codex' | 'cursor' | 'other' | 'cli';
export type OtherClient = 'vscode' | 'grok' | 'opencode' | 'any';
/** Apps that connect from their vendor's servers, not from this computer. */
export type HostedClient = 'claude' | 'chatgpt' | 'grok';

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
export const otherClients: { id: OtherClient; label: string }[] = [
  { id: 'vscode', label: 'GitHub Copilot' },
  { id: 'grok', label: 'Grok' },
  { id: 'opencode', label: 'OpenCode' },
  { id: 'any', label: 'Any app' },
];
export const clientNames: Record<ConnectClient, string> = {
  claude: 'Claude',
  chatgpt: 'ChatGPT',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor',
  vscode: 'GitHub Copilot',
  grok: 'Grok',
  opencode: 'OpenCode',
  any: 'any MCP app',
  cli: 'Trestl CLI',
};
const clients = Object.keys(clientNames) as ConnectClient[];
export const isConnectClient = (value: unknown): value is ConnectClient =>
  typeof value === 'string' && (clients as string[]).includes(value);
const isOther = (client: ConnectClient): client is OtherClient =>
  otherClients.some((other) => other.id === client);
export const tabOf = (client: ConnectClient): ConnectTab =>
  isOther(client) ? 'other' : (client as ConnectTab);
export const isHosted = (client: ConnectClient): client is HostedClient =>
  client === 'claude' || client === 'chatgpt' || client === 'grok';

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

/**
 * Why the page has no connection details. Every Trestl server with MCP has the info route, so this
 * is the website's demo (its mock API refuses the call with its own message) or a failed request.
 */
export function infoUnavailable(error: unknown) {
  const message = error instanceof Error ? error.message.trim() : '';
  return message || 'Could not load the connection details. Check your connection and try again.';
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

/** VS Code's install link: it shows the server and adds it to the profile on Install. */
export function vscodeInstallLink(config: Record<string, unknown>, insiders = false) {
  return `${insiders ? 'vscode-insiders' : 'vscode'}:mcp/install?${encodeURIComponent(JSON.stringify({ name: 'trestl', ...config }))}`;
}

/**
 * Claude's "Add custom connector" dialog with the name and address filled in. Not documented by
 * Anthropic, but used by other products with real clients; at worst it opens the connectors page.
 * `organization` opens the same dialog in the organization's settings (Team and Enterprise).
 */
export function claudeConnectorLink(url: string, name: string, organization = false) {
  return `https://claude.ai/${organization ? 'admin-settings' : 'customize'}/connectors?modal=add-custom-connector&connectorName=${encodeURIComponent(name)}&connectorUrl=${encodeURIComponent(url)}`;
}

/**
 * The name Claude lists the connector under. An installation with its own name keeps it, so two
 * Trestl servers (work and home) stay apart in Claude's list.
 */
export function connectorName(installationName?: string | null) {
  const name = installationName?.trim().replace(/\s+/g, ' ') ?? '';
  if (!name || name.toLowerCase() === 'trestl') return 'Trestl';
  return /trestl/i.test(name) ? name : `Trestl (${name})`;
}

const stdio = { command: 'trestl', args: ['mcp'] };

export type HostedProblem = 'desktop' | 'no-oauth' | 'not-public' | 'port';
/**
 * Claude, ChatGPT and Grok connect from their own servers: they need a public HTTPS address and
 * OAuth. Claude also connects only on port 443.
 */
export function hostedProblem(info: McpInfo, client: HostedClient): HostedProblem | null {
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
  /** A configuration to copy, shown in the panel where an app has no command or link. */
  config?: { label: string; code: string };
  /** The primary link button (an install link or the app's settings page). */
  link?: { label: string; href: string };
  /** Quieter links under the actions (an organization's settings, VS Code Insiders). */
  altLinks?: { label: string; href: string }[];
  /** Shown instead of the action when this app cannot connect to this installation. */
  notice?: string;
  /** A button to the tab that does work here, beside a notice. */
  instead?: { label: string; client: ConnectClient };
  /** One quiet line under the action. */
  note?: string;
  /** Numbered sections in place of a single terminal (the Trestl CLI). */
  sections?: GuideSection[];
  /** The "How to connect" dialog's subtitle. */
  intro?: string;
  /** The "How to connect" dialog: paragraphs, then numbered steps. Text between backticks is code. */
  preface?: string[];
  steps: string[];
  /** A quiet line after the steps. Text between backticks is code. */
  footnote?: string;
  snippets: { label: string; code: string }[];
  /** "Use a token instead", for apps that take a static header. */
  token?: { text: string; code: string; command?: boolean };
  /** The read-only field under the action. */
  field: { label: string; value: string } | null;
  /** The app's own documentation, in the dialog's footer. */
  docs?: string;
}

export interface GuideOptions {
  /** The CLI release that matches this server, for the install commands. */
  cliVersion: string;
  /** The installation's name, for the connector name in Claude. */
  installationName?: string | null;
}

const insecureNote =
  'Some apps sign in only over HTTPS. If signing in fails, use the Trestl CLI instead.';

const docs: Partial<Record<ConnectClient, string>> = {
  claude:
    'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp',
  chatgpt: 'https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-connectors',
  'claude-code': 'https://code.claude.com/docs/en/mcp',
  codex: 'https://learn.chatgpt.com/docs/extend/mcp',
  cursor: 'https://cursor.com/docs/context/mcp',
  vscode: 'https://code.visualstudio.com/docs/copilot/customization/mcp-servers',
  grok: 'https://docs.grok.com/grok/connectors',
  opencode: 'https://opencode.ai/docs/mcp-servers/',
};

export function connectGuide(client: ConnectClient, info: McpInfo, options: GuideOptions): Guide {
  const url = shellQuote(info.url);
  const viaCli = !info.oauth;
  const login = info.desktop
    ? 'trestl login --desktop'
    : `trestl login --url ${shellQuote(info.origin)}`;
  const address = { label: 'Server address', value: info.url };
  const command = { label: 'Command', value: 'trestl mcp' };
  const name = clientNames[client];
  const cliLead = (app: string) =>
    info.desktop
      ? `Sign the Trestl CLI in to this app, then add it to ${app}. You approve the sign-in in this window.`
      : `Sign the Trestl CLI in, then add it to ${app}. The CLI keeps the token, so ${app} never sees it.`;
  const cliNote = 'Needs the Trestl CLI.';
  const cliIntro = `The Trestl CLI signs in once and keeps the token. ${name} starts it as a local server.`;
  const cliSteps = (app: string, add: string) => [
    'Install the Trestl CLI (see the Trestl CLI tab).',
    info.desktop
      ? 'Run `trestl login --desktop` and approve the request in this window.'
      : `Run \`${login}\` and approve the request in your browser.`,
    add,
    `Ask ${app} about your work, for example “What is ready for me?”`,
  ];
  const intro = `The first time, ${name} opens a Trestl sign-in page in your browser. Approve it there.`;
  // Plain HTTP on another computer: clients may refuse to sign in.
  const insecure = info.oauth && !info.https && info.reach !== 'loopback';
  const note = insecure ? insecureNote : undefined;
  switch (client) {
    case 'claude':
    case 'chatgpt':
    case 'grok': {
      const problem = hostedProblem(info, client);
      const company = client === 'claude' ? 'Anthropic' : client === 'chatgpt' ? 'OpenAI' : 'xAI';
      const local = client === 'chatgpt' ? 'codex' : 'claude-code';
      const heading = `Use Trestl in ${name}`;
      const connector = connectorName(options.installationName);
      const footnote =
        client === 'claude'
          ? 'On Team and Enterprise plans, an owner adds Trestl under Organization settings → Connectors first (Add for your organization). Members then choose Connect under Customize → Connectors.'
          : client === 'chatgpt'
            ? 'Custom MCP servers are available on ChatGPT Business, Enterprise and Edu, on the web. Admins and owners add them; on Enterprise and Edu they can let others add them too.'
            : 'On Grok Business or Enterprise, a team admin adds the connector in the console first.';
      const setup =
        client === 'claude'
          ? [
              'Choose Add Trestl to Claude. Claude opens Add custom connector with the name and address filled in. If it opens only the connectors page, choose + Add, then Add custom connector, and paste the server address.',
              'Keep OAuth as the sign-in method. If Claude asks how to identify itself, choose Automatic registration (DCR). Then choose Add.',
              'Choose Connect and approve Claude in the Trestl window that opens.',
              'Trestl now works on claude.ai and in the Claude desktop and mobile apps. Try a request below.',
            ]
          : client === 'chatgpt'
            ? [
                'Open Plugins in ChatGPT on the web, choose +, then Add custom MCP server.',
                `Name it ${connector} and paste the server address, including \`/mcp\`, under Connection.`,
                'Choose OAuth for authentication and leave the client ID and secret empty. If ChatGPT asks how to register, choose Dynamic Client Registration (DCR).',
                'Confirm I understand and want to continue, choose Create as a plugin, then approve ChatGPT in the Trestl window that opens.',
                'In a new chat, type @ and choose Trestl.',
              ]
            : [
                'Open Connectors in Grok on the web and choose New Connector, then Custom.',
                `Name it ${connector} and paste the server address.`,
                'Approve Grok in the Trestl window that opens. Grok finds Trestl’s tools by itself.',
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
          steps:
            problem === 'desktop'
              ? []
              : client === 'claude'
                ? [
                    'Open Customize → Connectors in Claude, choose + Add, then Add custom connector.',
                    ...setup.slice(1),
                  ]
                : setup,
          footnote: problem === 'desktop' ? undefined : footnote,
          snippets: [],
          field: info.desktop ? null : address,
          docs: docs[client],
        };
      }
      if (client === 'claude')
        return {
          client,
          heading,
          lead: 'Claude opens with the name and address filled in. Choose Add, then Connect, and approve Claude in Trestl.',
          link: { label: 'Add Trestl to Claude', href: claudeConnectorLink(info.url, connector) },
          altLinks: [
            {
              label: 'Add for your organization',
              href: claudeConnectorLink(info.url, connector, true),
            },
          ],
          intro,
          steps: setup,
          footnote,
          snippets: [],
          field: address,
          docs: docs.claude,
        };
      return {
        client,
        heading,
        lead:
          client === 'chatgpt'
            ? 'ChatGPT can’t fill in the address for you. Copy it below, then add Trestl as a custom MCP server.'
            : 'Grok can’t fill in the address for you. Copy it below, then add Trestl as a custom connector.',
        link:
          client === 'chatgpt'
            ? { label: 'Open ChatGPT Plugins', href: 'https://chatgpt.com/plugins' }
            : { label: 'Open Grok connectors', href: 'https://grok.com/connectors' },
        intro,
        steps: setup,
        footnote,
        snippets: [],
        field: address,
        docs: docs[client],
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
          intro: cliIntro,
          steps: cliSteps(
            'Claude Code',
            'Run `claude mcp add --scope user trestl -- trestl mcp` to add Trestl for all your projects.',
          ),
          snippets: [],
          token: info.desktop ? undefined : token,
          field: info.desktop ? command : address,
          docs: docs['claude-code'],
        };
      return {
        client,
        heading,
        lead: 'Run both commands in a terminal. The second opens your browser so you can approve Claude Code.',
        terminal: [
          `claude mcp add --transport http --scope user trestl ${url}`,
          'claude mcp login trestl',
        ],
        note,
        intro,
        steps: [
          'Run the first command. It adds Trestl to Claude Code for all your projects.',
          'Run `claude mcp login trestl`, or in Claude Code run `/mcp`, choose trestl and sign in.',
          'Approve Claude Code in the browser window that opens.',
          'Ask Claude Code about your work. Try a request below.',
        ],
        footnote:
          'In an SSH session, run `claude mcp login --no-browser trestl` and paste the address your browser ends on back into the terminal.',
        snippets: [],
        token,
        field: address,
        docs: docs['claude-code'],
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
          intro: cliIntro,
          steps: cliSteps('Codex', 'Run `codex mcp add trestl -- trestl mcp`.'),
          snippets: [],
          token: info.desktop ? undefined : token,
          field: info.desktop ? command : address,
          docs: docs.codex,
        };
      // `codex mcp add` signs in by itself when the server asks for OAuth; a login line would sign
      // in a second time and leave a second connection. Checked against this server with Codex
      // 0.175.0: `add` printed "Detected OAuth support. Starting OAuth flow…" and made one
      // connection; a following `codex mcp login trestl` signed in again and made a second.
      return {
        client,
        heading,
        lead: 'Run the command in a terminal. Codex opens your browser so you can approve it. The Codex IDE extension uses the same setup.',
        terminal: [`codex mcp add trestl --url ${url}`],
        note,
        intro,
        steps: [
          'Run the command. It adds Trestl to `~/.codex/config.toml` and opens your browser.',
          'Approve Codex in the browser window that opens.',
          'Start a new Codex session, in the terminal or the IDE extension, and ask about your work.',
        ],
        footnote:
          'To sign in again later, for example after the connection ends, run `codex mcp login trestl`.',
        snippets: [],
        token,
        field: address,
        docs: docs.codex,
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
          link: { label: 'Add Trestl to Cursor', href: cursorInstallLink(stdio) },
          note: cliNote,
          intro: cliIntro,
          steps: cliSteps(
            'Cursor',
            'Choose Add Trestl to Cursor and confirm Install in Cursor, or add the configuration below to `~/.cursor/mcp.json`.',
          ),
          snippets: [
            {
              label: '~/.cursor/mcp.json',
              code: JSON.stringify({ mcpServers: { trestl: stdio } }, null, 2),
            },
          ],
          field: info.desktop ? command : address,
          docs: docs.cursor,
        };
      return {
        client,
        heading,
        lead: 'Cursor opens with Trestl filled in. Install it, then choose Connect and approve Cursor.',
        link: { label: 'Add Trestl to Cursor', href: cursorInstallLink({ url: info.url }) },
        note,
        intro,
        steps: [
          'Choose Add Trestl to Cursor and confirm Install in Cursor, or add the configuration below to `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project).',
          'In Cursor Settings → Tools & MCP, choose Connect next to trestl.',
          'Approve Cursor in the browser window that opens.',
        ],
        snippets: [
          {
            label: '~/.cursor/mcp.json',
            code: JSON.stringify({ mcpServers: { trestl: { url: info.url } } }, null, 2),
          },
        ],
        field: address,
        docs: docs.cursor,
      };
    }
    case 'vscode': {
      const heading = 'Use Trestl in GitHub Copilot';
      const footnote =
        'With Copilot Business or Enterprise, an administrator must allow MCP servers in Copilot.';
      if (viaCli) {
        const config = { type: 'stdio', ...stdio };
        return {
          client,
          heading,
          lead: info.desktop
            ? 'Sign the Trestl CLI in to this app, then add it to VS Code for Copilot. You approve the sign-in in this window.'
            : 'Sign the Trestl CLI in, then add it to VS Code for Copilot. The CLI keeps the token, so VS Code never sees it.',
          terminal: [login],
          link: { label: 'Add Trestl to VS Code', href: vscodeInstallLink(config) },
          altLinks: [{ label: 'Add to VS Code Insiders', href: vscodeInstallLink(config, true) }],
          note: cliNote,
          intro: cliIntro,
          steps: cliSteps(
            'GitHub Copilot',
            'Choose Add Trestl to VS Code and then Install, or run the command below.',
          ),
          footnote,
          snippets: [
            {
              label: 'Terminal',
              code: `code --add-mcp ${shellQuote(JSON.stringify({ name: 'trestl', ...config }))}`,
            },
          ],
          field: info.desktop ? command : address,
          docs: docs.vscode,
        };
      }
      const config = { type: 'http', url: info.url };
      return {
        client,
        heading,
        lead: 'VS Code opens with Trestl ready to install for Copilot. Install it, then allow the sign-in when VS Code asks.',
        link: { label: 'Add Trestl to VS Code', href: vscodeInstallLink(config) },
        altLinks: [{ label: 'Add to VS Code Insiders', href: vscodeInstallLink(config, true) }],
        note,
        intro,
        steps: [
          'Choose Add Trestl to VS Code, then Install. Or run the command below, or run MCP: Open User Configuration in VS Code and add the configuration below.',
          'Open Copilot Chat in Agent mode. When VS Code asks to sign in to trestl, allow it.',
          'Approve VS Code in the browser window that opens. Trestl’s tools are then available to Copilot in Agent mode.',
        ],
        footnote,
        snippets: [
          {
            label: 'Terminal',
            code: `code --add-mcp ${shellQuote(JSON.stringify({ name: 'trestl', ...config }))}`,
          },
          {
            label: 'mcp.json',
            code: JSON.stringify({ servers: { trestl: config } }, null, 2),
          },
        ],
        field: address,
        docs: docs.vscode,
      };
    }
    case 'opencode': {
      const heading = 'Use Trestl in OpenCode';
      if (viaCli)
        return {
          client,
          heading,
          lead: cliLead('OpenCode'),
          terminal: [login, 'opencode mcp add --global trestl -- trestl mcp'],
          note: cliNote,
          intro: cliIntro,
          steps: cliSteps(
            'OpenCode',
            'Run `opencode mcp add --global trestl -- trestl mcp` to add Trestl for all your projects.',
          ),
          snippets: [],
          field: info.desktop ? command : address,
          docs: docs.opencode,
        };
      return {
        client,
        heading,
        lead: 'Run both commands in a terminal. The second opens your browser so you can approve OpenCode.',
        terminal: [`opencode mcp add --global trestl --url ${url}`, 'opencode mcp auth trestl'],
        note,
        intro,
        steps: [
          'Run the first command. It adds Trestl to OpenCode for all your projects. Or add the configuration below to your OpenCode configuration.',
          'Run `opencode mcp auth trestl`, or in OpenCode run `/mcps` and choose trestl.',
          'Approve OpenCode in the browser window that opens.',
        ],
        snippets: [
          {
            label: 'opencode.json',
            code: JSON.stringify(
              {
                $schema: 'https://opencode.ai/config.json',
                mcp: { servers: { trestl: { type: 'remote', url: info.url } } },
              },
              null,
              2,
            ),
          },
        ],
        field: address,
        docs: docs.opencode,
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
          intro: cliIntro,
          steps: [
            'Install the Trestl CLI (see the Trestl CLI tab).',
            info.desktop
              ? 'Run `trestl login --desktop` and approve the request in this window.'
              : `Run \`${login}\` and approve the request in your browser.`,
            'In your app, add a local (stdio) MCP server named trestl with the command `trestl` and the argument `mcp`.',
          ],
          snippets: [
            {
              label: 'Most apps’ configuration',
              code: JSON.stringify({ mcpServers: { trestl: stdio } }, null, 2),
            },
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
        lead: 'Apps that support remote MCP servers with OAuth sign-in can use Trestl. No client ID or secret is needed.',
        config: {
          label: 'Configuration, as most apps take it',
          code: JSON.stringify({ mcpServers: { trestl: { type: 'http', url: info.url } } }),
        },
        note,
        intro:
          'The first time, your app opens a Trestl sign-in page in your browser. Approve it there.',
        steps: [
          'In your app, add a remote MCP server (it may be called a connector or an integration) with the server address or the configuration. Choose Streamable HTTP if the app asks for a transport.',
          'Choose OAuth if the app asks how to sign in. No client ID or secret is needed: the app registers itself.',
          'Approve the app in the browser window that opens.',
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

/* ---- What you can ask ------------------------------------------------------------------------ */

export interface ConnectRequest {
  id: string;
  prompt: string;
}

/**
 * Ready-made requests, drawn from what the MCP tools and prompts do. The last one is for coding
 * agents working in a repository; chat apps do not get it.
 */
export function connectRequests(client: ConnectClient, project?: string | null): ConnectRequest[] {
  if (client === 'cli') return [];
  const requests: ConnectRequest[] = [
    {
      id: 'next',
      prompt: 'What should I work on next? List my ready work in Trestl and suggest one item.',
    },
    {
      id: 'inbox',
      prompt:
        'Triage my Trestl inbox: suggest a project, type and priority for each item, and change nothing until I agree.',
    },
    {
      id: 'status',
      prompt: `Summarise where ${project?.trim() || '[project]'} stands in Trestl: what is in progress, in review, next and at risk.`,
    },
  ];
  if (!isHosted(client))
    requests.push({
      id: 'pick-up',
      prompt:
        'Pick up the next ready Trestl item for this repository, do it, and hand it off with the pull request.',
    });
  return requests;
}

export interface RequestActions {
  /** Opens a hosted app with the request filled in. */
  tryIn?: { label: string; href: string };
  /** A terminal command that starts the agent with the request. */
  command?: string;
}

/** What each request row offers for the selected app. Copying the request is always offered. */
export function requestActions(
  client: ConnectClient,
  info: McpInfo,
  prompt: string,
): RequestActions {
  if (isHosted(client)) {
    if (hostedProblem(info, client)) return {};
    const page = `${info.origin}/#/connect?tab=${client}`;
    const text = `${prompt}\n\nIf Trestl is not connected, ask me to connect it from ${page} first.`;
    const base =
      client === 'claude'
        ? 'https://claude.ai/new?q='
        : client === 'chatgpt'
          ? 'https://chatgpt.com/?q='
          : 'https://grok.com/?q=';
    return {
      tryIn: { label: `Try in ${clientNames[client]}`, href: base + encodeURIComponent(text) },
    };
  }
  const quoted = `'${prompt.replace(/'/g, `'\\''`)}'`;
  if (client === 'claude-code') return { command: `claude ${quoted}` };
  if (client === 'codex') return { command: `codex ${quoted}` };
  if (client === 'opencode') return { command: `opencode --prompt ${quoted}` };
  return {};
}

/* ---- Connections ----------------------------------------------------------------------------- */

/** The app a connection's name points to, for its mark in the list. Names are chosen by the app. */
export function clientForName(name: string): ConnectClient | null {
  const value = name.toLowerCase();
  if (/claude[\s-]?code/.test(value)) return 'claude-code';
  if (/claude/.test(value)) return 'claude';
  if (/chatgpt|openai/.test(value)) return 'chatgpt';
  if (/codex/.test(value)) return 'codex';
  if (/cursor/.test(value)) return 'cursor';
  if (/visual studio code|vs ?code|copilot/.test(value)) return 'vscode';
  if (/grok/.test(value)) return 'grok';
  if (/opencode/.test(value)) return 'opencode';
  return null;
}

/** "Claude Code", "Claude Code ×2 and Cursor": one name per app, with a count when it repeats. */
export function connectionSummary(names: string[]) {
  const counts = new Map<string, number>();
  for (const name of names.map((value) => value.trim()).filter(Boolean))
    counts.set(name, (counts.get(name) ?? 0) + 1);
  return joinNames([...counts].map(([name, count]) => (count > 1 ? `${name} ×${count}` : name)));
}

/** "Claude Code", "Claude Code and Cursor", "Claude, Claude Code and Cursor". */
export function joinNames(names: string[]) {
  const unique = [...new Set(names.filter(Boolean))];
  if (unique.length <= 1) return unique[0] ?? '';
  return `${unique.slice(0, -1).join(', ')} and ${unique[unique.length - 1]}`;
}

/**
 * How long connections last, said once near the list: the server's setting when it reports it,
 * else read from a connection's own dates. Nothing when neither is known.
 */
export function connectionLifetime(
  days: number | undefined,
  connections: { createdAt: string; expiresAt?: string | null }[],
) {
  let count = days && days > 0 ? Math.round(days) : 0;
  if (!count)
    for (const row of connections) {
      if (!row.expiresAt) continue;
      const span = Date.parse(row.expiresAt) - Date.parse(row.createdAt);
      if (span > 0) {
        count = Math.round(span / 86_400_000);
        break;
      }
    }
  if (count) {
    const length = count === 1 ? '1 day' : `${count} days`;
    return `A connection ends ${length} after you approve it. The app then asks you to sign in again.`;
  }
  if (connections.some((row) => row.expiresAt))
    return 'A connection ends on the date shown. The app then asks you to sign in again.';
  return '';
}

/** The tab to open: `?tab=` first, then the last one chosen, then the first that works here. */
export function initialClient(
  requested: string | null | undefined,
  saved: string | null | undefined,
  info: Pick<McpInfo, 'desktop' | 'oauth' | 'https' | 'reach' | 'origin'> | null,
): ConnectClient {
  if (requested === 'other')
    return isConnectClient(saved) && tabOf(saved) === 'other' ? saved : 'vscode';
  if (requested === 'copilot') return 'vscode';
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
