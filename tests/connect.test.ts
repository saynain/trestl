import test from 'node:test';
import assert from 'node:assert/strict';
import {
  base64Json,
  classifyHost,
  connectGuide,
  cursorInstallLink,
  fallbackInfo,
  hostedProblem,
  initialClient,
  joinNames,
  readConnectTab,
  saveConnectTab,
  shellQuote,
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
  'any',
  'cli',
];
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

test('an older server without the info route gets its address and token access', () => {
  assert.deepEqual(fallbackInfo('http://192.168.1.20:4317', false), {
    url: 'http://192.168.1.20:4317/api/v1/mcp',
    origin: 'http://192.168.1.20:4317',
    oauth: false,
    desktop: false,
    https: false,
    reach: 'private',
    legacy: true,
  });
  const guide = connectGuide('claude-code', fallbackInfo('https://x.example.com', false), options);
  assert.deepEqual(guide.terminal, [
    'trestl login --url https://x.example.com',
    'claude mcp add --scope user trestl -- trestl mcp',
  ]);
  assert.match(guide.token!.code, /--header "Authorization: Bearer <token>"$/);
  assert.equal(
    connectGuide('claude', fallbackInfo('https://x.example.com', false), options).notice?.includes(
      'app sign-in',
    ),
    true,
  );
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
  assert.deepEqual(g('claude').link, {
    label: 'Open Claude connectors',
    href: 'https://claude.ai/customize/connectors',
  });
  assert.equal(g('claude').notice, undefined);
  assert.deepEqual(g('chatgpt').link, {
    label: 'Open ChatGPT',
    href: 'https://chatgpt.com/plugins',
  });
  assert.deepEqual(g('claude-code').terminal, [
    'claude mcp add --transport http --scope user trestl https://projects.example.com/mcp',
    'claude mcp login trestl',
  ]);
  assert.deepEqual(g('codex').terminal, [
    'codex mcp add trestl --url https://projects.example.com/mcp',
    'codex mcp login trestl',
  ]);
  assert.deepEqual(decodeCursor(g('cursor').link!.href), {
    url: 'https://projects.example.com/mcp',
  });
  assert.deepEqual(JSON.parse(g('cursor').snippets[0].code), {
    mcpServers: { trestl: { url: 'https://projects.example.com/mcp' } },
  });
  assert.deepEqual(g('vscode').terminal, [
    `code --add-mcp '{"name":"trestl","type":"http","url":"https://projects.example.com/mcp"}'`,
  ]);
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
  }
  assert.match(
    g('codex').token!.code,
    /^\[mcp_servers\.trestl\]\nurl = "https:\/\/projects\.example\.com\/mcp"\nbearer_token_env_var = "TRESTL_TOKEN"$/,
  );
});

test('on a private network, hosted apps explain why and local tools still sign in', () => {
  const g = (client: ConnectClient) => connectGuide(client, privateInfo, options);
  for (const client of ['claude', 'chatgpt'] as const) {
    assert.equal(hostedProblem(privateInfo, client), 'not-public');
    const guide = g(client);
    assert.equal(guide.link, undefined);
    assert.match(
      guide.notice!,
      /public HTTPS address\. It is currently http:\/\/192\.168\.1\.20:4317\.$/,
    );
    assert.equal(guide.instead!.client, client === 'claude' ? 'claude-code' : 'codex');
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
  assert.deepEqual(guide.terminal, [
    'codex mcp add trestl --url http://127.0.0.1:4317/mcp',
    'codex mcp login trestl',
  ]);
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
  for (const client of ['claude', 'chatgpt'] as const) {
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
  assert.deepEqual(g('vscode').terminal, [
    'trestl login --desktop',
    `code --add-mcp '{"name":"trestl","type":"stdio","command":"trestl","args":["mcp"]}'`,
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
