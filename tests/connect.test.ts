import test from 'node:test';
import assert from 'node:assert/strict';
import {
  base64Json,
  claudeConnectorLink,
  classifyHost,
  clientForName,
  connectGuide,
  connectionLifetime,
  connectionSummary,
  connectorName,
  connectRequests,
  cursorInstallLink,
  hostedProblem,
  infoUnavailable,
  initialClient,
  joinNames,
  readConnectTab,
  requestActions,
  saveConnectTab,
  shellQuote,
  tabOf,
  vscodeInstallLink,
  type ConnectClient,
  type McpInfo,
} from '../src/lib/connect.ts';

const options = { cliVersion: '0.6.0' };
const info = (origin: string, extra: Partial<McpInfo> = {}): McpInfo => {
  const url = new URL(origin);
  return {
    url: `${origin.replace(/\/$/, '')}/mcp`,
    origin: origin.replace(/\/$/, ''),
    oauth: true,
    desktop: false,
    https: url.protocol === 'https:',
    reach: classifyHost(url.hostname),
    ...extra,
  };
};
const publicInfo = info('https://projects.example.com');
const privateInfo = info('http://192.168.1.20:4317');
const loopbackInfo = info('http://127.0.0.1:4317');
const pathInfo = info('https://example.com:8443/trestl');
const desktopInfo: McpInfo = {
  ...info('http://127.0.0.1:51234'),
  oauth: false,
  desktop: true,
};
const all: ConnectClient[] = [
  'claude',
  'chatgpt',
  'claude-code',
  'codex',
  'cursor',
  'vscode',
  'grok',
  'opencode',
  'any',
  'cli',
];
const decodeVscode = (href: string) =>
  JSON.parse(decodeURIComponent(href.replace(/^vscode(-insiders)?:mcp\/install\?/, '')));
const decodeCursor = (href: string) => {
  const config = new URL(href.replace('cursor://', 'https://')).searchParams.get('config')!;
  return JSON.parse(Buffer.from(config, 'base64').toString('utf8'));
};

test('hosts are classified as public, private or loopback', () => {
  for (const host of ['localhost', 'app.localhost', '127.0.0.1', '127.8.0.1', '[::1]', '::1'])
    assert.equal(classifyHost(host), 'loopback', host);
  for (const host of [
    '10.0.0.4',
    '172.16.0.1',
    '172.31.255.1',
    '192.168.1.20',
    '100.64.1.1',
    '169.254.0.9',
    'fd12:3456::1',
    '[fe80::1]',
    'trestl',
    'nas.local',
  ])
    assert.equal(classifyHost(host), 'private', host);
  for (const host of ['projects.example.com', '172.32.0.1', '8.8.8.8', '2001:db8::1'])
    assert.equal(classifyHost(host), 'public', host);
});

test('without connection details the page says why instead of guessing an address', () => {
  // The website demo's mock API refuses the info route with its own explanation.
  assert.equal(
    infoUnavailable(new Error('This needs your own Trestl installation.')),
    'This needs your own Trestl installation.',
  );
  assert.match(infoUnavailable(null), /^Could not load the connection details/);
  assert.match(infoUnavailable(new Error('  ')), /^Could not load the connection details/);
});

test('shell quoting leaves plain URLs alone and quotes everything else safely', () => {
  assert.equal(shellQuote('https://projects.example.com/mcp'), 'https://projects.example.com/mcp');
  assert.equal(shellQuote('http://[::1]:4317/mcp'), "'http://[::1]:4317/mcp'");
  assert.equal(shellQuote('https://x.example.com/a?b=1&c=2'), "'https://x.example.com/a?b=1&c=2'");
  assert.equal(shellQuote("it's"), `'it'\\''s'`);
  assert.equal(shellQuote('{"a":1}'), `'{"a":1}'`);
});

test('base64 payloads decode to the right JSON', () => {
  assert.deepEqual(
    JSON.parse(
      Buffer.from(base64Json({ url: 'https://ä.example/mcp' }), 'base64').toString('utf8'),
    ),
    {
      url: 'https://ä.example/mcp',
    },
  );
  const link = cursorInstallLink({ url: 'https://projects.example.com/mcp' });
  assert.match(link, /^cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?name=trestl&config=/);
  assert.deepEqual(decodeCursor(link), { url: 'https://projects.example.com/mcp' });
  // Standard base64 is URL-encoded in the link.
  assert.doesNotMatch(link.split('config=')[1], /[+/=]/);
});

test('every client has copy-paste commands for a public HTTPS installation', () => {
  const g = (client: ConnectClient) => connectGuide(client, publicInfo, options);
  const encoded = encodeURIComponent('https://projects.example.com/mcp');
  assert.deepEqual(g('claude').link, {
    label: 'Add Trestl to Claude',
    href: `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Trestl&connectorUrl=${encoded}`,
  });
  assert.deepEqual(g('claude').altLinks, [
    {
      label: 'Add for your organization',
      href: `https://claude.ai/admin-settings/connectors?modal=add-custom-connector&connectorName=Trestl&connectorUrl=${encoded}`,
    },
  ]);
  // The address field stays as the fallback when the link opens only the connectors page.
  assert.equal(g('claude').field!.value, 'https://projects.example.com/mcp');
  assert.match(g('claude').steps[1], /Automatic registration \(DCR\)/);
  assert.equal(g('claude').notice, undefined);
  assert.deepEqual(g('chatgpt').link, {
    label: 'Open ChatGPT Plugins',
    href: 'https://chatgpt.com/plugins',
  });
  assert.match(g('chatgpt').steps.join(' '), /Add custom MCP server/);
  assert.match(g('chatgpt').steps.join(' '), /leave the client ID and secret empty/);
  assert.match(g('chatgpt').steps.join(' '), /Dynamic Client Registration \(DCR\)/);
  assert.deepEqual(g('grok').link, {
    label: 'Open Grok connectors',
    href: 'https://grok.com/connectors',
  });
  assert.deepEqual(g('claude-code').terminal, [
    'claude mcp add --transport http --scope user trestl https://projects.example.com/mcp',
    'claude mcp login trestl',
  ]);
  assert.match(g('claude-code').footnote!, /claude mcp login --no-browser trestl/);
  // `codex mcp add` signs in by itself; a second login line would make a second connection
  // (checked with Codex 0.175.0 against a real server).
  assert.deepEqual(g('codex').terminal, [
    'codex mcp add trestl --url https://projects.example.com/mcp',
  ]);
  assert.match(g('codex').footnote!, /`codex mcp login trestl`/);
  assert.match(g('codex').lead, /The Codex IDE extension uses the same setup\./);
  assert.equal(g('cursor').link!.label, 'Add Trestl to Cursor');
  assert.deepEqual(decodeCursor(g('cursor').link!.href), {
    url: 'https://projects.example.com/mcp',
  });
  assert.match(
    g('cursor').steps[1],
    /Cursor Settings → Tools & MCP, choose Connect next to trestl/,
  );
  assert.deepEqual(JSON.parse(g('cursor').snippets[0].code), {
    mcpServers: { trestl: { url: 'https://projects.example.com/mcp' } },
  });
  assert.equal(g('vscode').heading, 'Use Trestl in GitHub Copilot');
  assert.equal(g('vscode').link!.label, 'Add Trestl to VS Code');
  assert.match(g('vscode').link!.href, /^vscode:mcp\/install\?/);
  assert.deepEqual(decodeVscode(g('vscode').link!.href), {
    name: 'trestl',
    type: 'http',
    url: 'https://projects.example.com/mcp',
  });
  assert.match(g('vscode').altLinks![0].href, /^vscode-insiders:mcp\/install\?/);
  assert.deepEqual(
    g('vscode').snippets.map((snippet) => snippet.code),
    [
      `code --add-mcp '{"name":"trestl","type":"http","url":"https://projects.example.com/mcp"}'`,
      JSON.stringify(
        { servers: { trestl: { type: 'http', url: 'https://projects.example.com/mcp' } } },
        null,
        2,
      ),
    ],
  );
  assert.match(g('vscode').footnote!, /Copilot Business or Enterprise/);
  assert.deepEqual(g('opencode').terminal, [
    'opencode mcp add --global trestl --url https://projects.example.com/mcp',
    'opencode mcp auth trestl',
  ]);
  assert.deepEqual(JSON.parse(g('opencode').snippets[0].code), {
    $schema: 'https://opencode.ai/config.json',
    mcp: { servers: { trestl: { type: 'remote', url: 'https://projects.example.com/mcp' } } },
  });
  assert.deepEqual(JSON.parse(g('any').config!.code), {
    mcpServers: { trestl: { type: 'http', url: 'https://projects.example.com/mcp' } },
  });
  assert.match(g('any').lead, /No client ID or secret is needed\./);
  assert.deepEqual(g('any').field, {
    label: 'Server address',
    value: 'https://projects.example.com/mcp',
  });
  assert.deepEqual(
    g('cli').sections!.map((s) => s.lines),
    [
      [
        "gh release download v0.6.0 --repo saynain/trestl --pattern 'trestl-cli-*.tgz' --pattern SHA256SUMS",
        'shasum -a 256 -c SHA256SUMS',
        'npm install --global ./trestl-cli-0.6.0.tgz --ignore-scripts',
      ],
      ['trestl login --url https://projects.example.com'],
      ['trestl ready'],
      ['claude mcp add --scope user trestl -- trestl mcp'],
    ],
  );
  for (const client of all) {
    const guide = g(client);
    assert.ok(guide.heading, client);
    for (const line of [
      ...(guide.terminal ?? []),
      ...(guide.sections ?? []).flatMap((s) => s.lines),
    ])
      assert.doesNotMatch(line, /^\$ /, `${client} copies without a prompt`);
    assert.equal(guide.note, undefined, `${client} has no plain-HTTP warning on HTTPS`);
    if (client !== 'cli') {
      assert.ok(guide.steps.length, `${client} has steps`);
      assert.match(guide.intro!, /opens a Trestl sign-in page/, client);
    }
    if (client !== 'cli' && client !== 'any') assert.match(guide.docs!, /^https:\/\//, client);
  }
  assert.match(
    g('codex').token!.code,
    /^\[mcp_servers\.trestl\]\nurl = "https:\/\/projects\.example\.com\/mcp"\nbearer_token_env_var = "TRESTL_TOKEN"$/,
  );
});

test('the Claude connector keeps an installation’s own name', () => {
  assert.equal(connectorName(undefined), 'Trestl');
  assert.equal(connectorName('Trestl'), 'Trestl');
  assert.equal(connectorName(' trestl '), 'Trestl');
  assert.equal(connectorName('Acme'), 'Trestl (Acme)');
  assert.equal(connectorName('Acme  Trestl'), 'Acme Trestl');
  const guide = connectGuide('claude', publicInfo, { ...options, installationName: 'Acme & Co' });
  assert.equal(new URL(guide.link!.href).searchParams.get('connectorName'), 'Trestl (Acme & Co)');
  assert.equal(
    new URL(claudeConnectorLink('https://x.example/mcp?a=1&b=2', 'T')).searchParams.get(
      'connectorUrl',
    ),
    'https://x.example/mcp?a=1&b=2',
  );
  assert.deepEqual(decodeVscode(vscodeInstallLink({ type: 'http', url: 'https://x/mcp' }, true)), {
    name: 'trestl',
    type: 'http',
    url: 'https://x/mcp',
  });
});

test('requests follow the selected app and quote safely for a shell', () => {
  const coding = connectRequests('claude-code', 'Platform');
  assert.equal(coding.length, 4);
  assert.match(coding[2].prompt, /^Summarise where Platform stands/);
  assert.match(coding[3].prompt, /hand it off with the pull request/);
  // Chat apps do not get the repository request.
  assert.equal(connectRequests('claude', null).length, 3);
  assert.match(connectRequests('chatgpt', null)[2].prompt, /\[project\]/);
  assert.deepEqual(connectRequests('cli'), []);

  const claude = requestActions('claude', publicInfo, 'What is ready?');
  const query = new URL(claude.tryIn!.href).searchParams.get('q')!;
  assert.equal(claude.tryIn!.label, 'Try in Claude');
  assert.match(claude.tryIn!.href, /^https:\/\/claude\.ai\/new\?q=/);
  assert.equal(
    query,
    'What is ready?\n\nIf Trestl is not connected, ask me to connect it from https://projects.example.com/#/connect?tab=claude first.',
  );
  assert.match(
    requestActions('chatgpt', publicInfo, 'x').tryIn!.href,
    /^https:\/\/chatgpt\.com\/\?q=/,
  );
  assert.match(requestActions('grok', publicInfo, 'x').tryIn!.href, /^https:\/\/grok\.com\/\?q=/);
  // A hosted app that cannot reach this installation gets no "Try in" link.
  assert.deepEqual(requestActions('claude', privateInfo, 'x'), {});
  assert.deepEqual(requestActions('grok', desktopInfo, 'x'), {});
  assert.deepEqual(requestActions('claude-code', privateInfo, "Fix Bob's bug"), {
    command: `claude 'Fix Bob'\\''s bug'`,
  });
  assert.deepEqual(requestActions('codex', publicInfo, 'Use $HOME and `ls`'), {
    command: "codex 'Use $HOME and `ls`'",
  });
  assert.deepEqual(requestActions('opencode', publicInfo, 'Hi'), {
    command: "opencode --prompt 'Hi'",
  });
  assert.deepEqual(requestActions('cursor', publicInfo, 'Hi'), {});
});

test('connections are counted per app and say how long they last', () => {
  assert.equal(connectionSummary([]), '');
  assert.equal(
    connectionSummary(['Claude Code', 'Claude Code', 'Cursor']),
    'Claude Code ×2 and Cursor',
  );
  assert.equal(connectionSummary(['Claude', ' Claude ']), 'Claude ×2');
  assert.equal(
    connectionLifetime(30, []),
    'A connection ends 30 days after you approve it. The app then asks you to sign in again.',
  );
  assert.match(
    connectionLifetime(undefined, [
      { createdAt: '2026-12-01T10:00:00Z', expiresAt: '2026-12-15T10:00:00Z' },
    ]),
    /^A connection ends 14 days after/,
  );
  assert.match(connectionLifetime(1, []), /ends 1 day after/);
  // Older rows without an end date: nothing to say.
  assert.equal(connectionLifetime(undefined, [{ createdAt: '2026-12-01T10:00:00Z' }]), '');
  assert.equal(clientForName('Claude Code'), 'claude-code');
  assert.equal(clientForName('claude-code'), 'claude-code');
  assert.equal(clientForName('Claude'), 'claude');
  assert.equal(clientForName('Visual Studio Code'), 'vscode');
  assert.equal(clientForName('My script'), null);
});

test('on a private network, hosted apps explain why and local tools still sign in', () => {
  const g = (client: ConnectClient) => connectGuide(client, privateInfo, options);
  for (const client of ['claude', 'chatgpt', 'grok'] as const) {
    assert.equal(hostedProblem(privateInfo, client), 'not-public');
    const guide = g(client);
    assert.equal(guide.link, undefined);
    assert.match(
      guide.notice!,
      /public HTTPS address\. It is currently http:\/\/192\.168\.1\.20:4317\.$/,
    );
    assert.equal(guide.instead!.client, client === 'chatgpt' ? 'codex' : 'claude-code');
  }
  assert.match(g('claude').notice!, /^Claude connects from Anthropic’s servers/);
  assert.deepEqual(g('claude-code').terminal, [
    'claude mcp add --transport http --scope user trestl http://192.168.1.20:4317/mcp',
    'claude mcp login trestl',
  ]);
  // Plain HTTP to another computer: some clients refuse OAuth; say what to do.
  assert.match(g('claude-code').note!, /Trestl CLI/);
  assert.deepEqual(decodeCursor(g('cursor').link!.href), { url: 'http://192.168.1.20:4317/mcp' });
});

test('loopback installations sign in locally without the plain-HTTP warning', () => {
  const guide = connectGuide('codex', loopbackInfo, options);
  assert.deepEqual(guide.terminal, ['codex mcp add trestl --url http://127.0.0.1:4317/mcp']);
  assert.equal(guide.note, undefined);
  assert.equal(hostedProblem(loopbackInfo, 'claude'), 'not-public');
});

test('an origin with a path or port keeps them, and Claude needs port 443', () => {
  assert.equal(hostedProblem(pathInfo, 'claude'), 'port');
  assert.equal(hostedProblem(pathInfo, 'chatgpt'), null);
  assert.match(connectGuide('claude', pathInfo, options).notice!, /port 443/);
  assert.deepEqual(
    connectGuide('claude-code', pathInfo, options).terminal![0],
    'claude mcp add --transport http --scope user trestl https://example.com:8443/trestl/mcp',
  );
  assert.deepEqual(connectGuide('cli', pathInfo, options).sections![1].lines, [
    'trestl login --url https://example.com:8443/trestl',
  ]);
  const ipv6 = info('http://[::1]:4317');
  assert.equal(
    connectGuide('codex', ipv6, options).terminal![0],
    "codex mcp add trestl --url 'http://[::1]:4317/mcp'",
  );
});

test('the desktop app uses the Trestl CLI for every local tool and explains hosted apps', () => {
  const g = (client: ConnectClient) => connectGuide(client, desktopInfo, options);
  for (const client of ['claude', 'chatgpt', 'grok'] as const) {
    assert.equal(hostedProblem(desktopInfo, client), 'desktop');
    assert.match(g(client).notice!, /^Trestl Desktop runs only on this computer/);
    assert.equal(g(client).field, null);
  }
  assert.deepEqual(g('claude-code').terminal, [
    'trestl login --desktop',
    'claude mcp add --scope user trestl -- trestl mcp',
  ]);
  assert.deepEqual(g('codex').terminal, [
    'trestl login --desktop',
    'codex mcp add trestl -- trestl mcp',
  ]);
  assert.deepEqual(g('cursor').terminal, ['trestl login --desktop']);
  assert.deepEqual(decodeCursor(g('cursor').link!.href), { command: 'trestl', args: ['mcp'] });
  assert.deepEqual(g('vscode').terminal, ['trestl login --desktop']);
  assert.deepEqual(decodeVscode(g('vscode').link!.href), {
    name: 'trestl',
    type: 'stdio',
    command: 'trestl',
    args: ['mcp'],
  });
  assert.equal(
    g('vscode').snippets[0].code,
    `code --add-mcp '{"name":"trestl","type":"stdio","command":"trestl","args":["mcp"]}'`,
  );
  assert.deepEqual(g('opencode').terminal, [
    'trestl login --desktop',
    'opencode mcp add --global trestl -- trestl mcp',
  ]);
  assert.deepEqual(g('any').field, { label: 'Command', value: 'trestl mcp' });
  assert.deepEqual(g('cli').sections![1].lines, ['trestl login --desktop']);
  // No token header advice: the desktop server listens only on this computer.
  assert.equal(g('claude-code').token, undefined);
});

test('connected app names read as a sentence', () => {
  assert.equal(joinNames([]), '');
  assert.equal(joinNames(['Claude Code']), 'Claude Code');
  assert.equal(joinNames(['Claude Code', 'Cursor']), 'Claude Code and Cursor');
  assert.equal(
    joinNames(['Claude', 'Claude Code', 'Cursor', 'Claude']),
    'Claude, Claude Code and Cursor',
  );
});

test('the tab comes from the address, then the saved choice, then what works here', () => {
  assert.equal(initialClient('cursor', 'codex', publicInfo), 'cursor');
  assert.equal(initialClient('other', null, publicInfo), 'vscode');
  assert.equal(initialClient('other', 'any', publicInfo), 'any');
  assert.equal(initialClient('other', 'grok', publicInfo), 'grok');
  assert.equal(initialClient('copilot', null, publicInfo), 'vscode');
  assert.equal(tabOf('opencode'), 'other');
  assert.equal(tabOf('codex'), 'codex');
  assert.equal(initialClient('nonsense', 'codex', publicInfo), 'codex');
  assert.equal(initialClient(null, null, publicInfo), 'claude');
  assert.equal(initialClient(null, null, privateInfo), 'claude-code');
  assert.equal(initialClient(null, null, desktopInfo), 'claude-code');
});

test('the chosen tab is remembered per profile and survives unavailable storage', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map<string, string>();
  try {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    });
    assert.equal(readConnectTab('one'), null);
    saveConnectTab('one', 'cursor');
    assert.equal(readConnectTab('one'), 'cursor');
    assert.equal(readConnectTab('two'), null);
    values.set('trestl.connect-tab.v1.two', 'bogus');
    assert.equal(readConnectTab('two'), null);
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('blocked');
      },
    });
    assert.equal(readConnectTab('one'), null);
    assert.doesNotThrow(() => saveConnectTab('one', 'codex'));
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});
