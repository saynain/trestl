import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { menuActions, onMenuAction } from '../src/lib/desktop-window.ts';
import { shortcuts } from '../src/lib/shortcuts.ts';

const source = (path: string) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

/** Just enough of an element for the window script: attributes, parents and `closest`. */
class FakeElement {
  constructor(
    readonly tag: string,
    readonly region?: string,
    readonly parent?: FakeElement,
  ) {}
  getAttribute(name: string) {
    return name === 'data-tauri-drag-region' ? (this.region ?? null) : null;
  }
  closest(selector: string): FakeElement | null {
    const matches = selector.startsWith('[data-tauri-drag-region')
      ? this.region !== undefined
      : selector.split(', ').includes(this.tag);
    return matches ? this : (this.parent?.closest(selector) ?? null);
  }
  contains(other: FakeElement | undefined): boolean {
    for (let at = other; at; at = at.parent) if (at === this) return true;
    return false;
  }
}
async function windowPage(frame: string) {
  const handlers: Record<string, (event: Record<string, unknown>) => void> = {};
  const commands: string[] = [];
  const root = { dataset: {} as Record<string, string> };
  runInNewContext(await source('src-tauri/src/page.js'), {
    Element: FakeElement,
    document: { documentElement: root },
    window: {
      __TRESTL_WINDOW__: { frame, look: { color: '#0e0f11', dark: true } },
      __TAURI_INTERNALS__: {
        invoke: async (command: string) => commands.push(command.replace('plugin:window|', '')),
      },
      addEventListener: (type: string, handler: (event: Record<string, unknown>) => void) =>
        (handlers[type] = handler),
    },
  });
  const send = (type: string, target: FakeElement, x = 0, y = 0, buttons = 1) =>
    handlers[type]?.({
      target,
      button: 0,
      buttons,
      screenX: x,
      screenY: y,
      preventDefault() {},
      stopImmediatePropagation() {},
    });
  return { commands, root, send };
}

test('a page that draws the frame moves its window only when the pointer moves', async () => {
  const { commands, root, send } = await windowPage('page');
  assert.equal(root.dataset.theme, 'dark', 'dark before the stylesheet arrives');
  const header = new FakeElement('header', 'deep');
  const title = new FakeElement('span', undefined, header);
  send('mousedown', title, 100, 20);
  send('mousemove', title, 102, 21);
  assert.deepEqual(commands, [], 'a click that trembles stays a click');
  send('mousemove', title, 106, 21);
  send('mousemove', title, 120, 21);
  assert.deepEqual(commands.splice(0), ['start_dragging']);

  send('mousedown', title, 100, 20);
  send('mouseup', title, 100, 20, 0);
  send('mousemove', title, 140, 20, 0);
  assert.deepEqual(commands, [], 'released');
  send('mousedown', title, 100, 20);
  send('mousemove', title, 140, 20, 0);
  send('mousemove', title, 180, 20, 1);
  assert.deepEqual(commands, [], 'released outside the window');

  send('dblclick', title);
  assert.deepEqual(commands.splice(0), ['internal_toggle_maximize']);
});

test('controls in a header, and everything outside it, keep their own clicks', async () => {
  const { commands, send } = await windowPage('page');
  const header = new FakeElement('header', 'deep');
  const strip = new FakeElement('div', '');
  const icon = new FakeElement('svg', undefined, new FakeElement('button', undefined, header));
  const row = new FakeElement('div', undefined, new FakeElement('main'));
  const inStrip = new FakeElement('span', undefined, strip);
  for (const target of [icon, row, inStrip]) {
    send('mousedown', target, 0, 0);
    send('mousemove', target, 50, 50);
    send('dblclick', target);
  }
  assert.deepEqual(commands, []);
  send('mousedown', strip, 0, 0);
  send('mousemove', strip, 50, 50);
  assert.deepEqual(commands, ['start_dragging']);
});

test('macOS and tiling compositors keep moving the window themselves', async () => {
  for (const frame of ['overlay', 'compositor']) {
    const { commands, send } = await windowPage(frame);
    const header = new FakeElement('header', 'deep');
    send('mousedown', header);
    send('mousemove', header, 50, 50);
    send('dblclick', header);
    assert.deepEqual(commands, [], frame);
  }
});

test('every item of the macOS menu bar is an action of the workspace', async () => {
  const menu = await source('src-tauri/src/menu.rs');
  const items = [...menu.matchAll(/"page:(\w+)"/g)].map((match) => match[1]);
  assert.deepEqual(items.sort(), [...menuActions].sort());
  for (const action of menuActions) assert.ok(action in shortcuts, action);

  const target = new EventTarget();
  Object.assign(globalThis, { window: target });
  const chosen: string[] = [];
  const stop = onMenuAction((action) => chosen.push(action));
  const send = (detail: unknown) =>
    target.dispatchEvent(new CustomEvent('trestl:menu', { detail }));
  send('create');
  send('constructor');
  send({ create: true });
  stop();
  send('home');
  assert.deepEqual(chosen, ['create']);
});

test('the native window and its bundled pages start in the colours of the workspace', async () => {
  const tokens = await source('src/styles/tokens.css');
  const [light, dark] = [...tokens.matchAll(/--frame: #(\w{6});/g)].map((match) => match[1]);
  const chrome = await source('src-tauri/src/chrome.rs');
  const bytes = (hex: string) =>
    hex
      .match(/../g)!
      .map((part) => `0x${part}`)
      .join(', ');
  assert.ok(chrome.includes(`color: [${bytes(light)}]`));
  assert.ok(chrome.includes(`color: [${bytes(dark)}]`));
  const bundled = await source('src-tauri/bootstrap/window.css');
  const gateway = await source('server/desktop-gateway.ts');
  for (const color of [light, dark]) {
    assert.ok(bundled.includes(`--frame: #${color};`));
    assert.ok(gateway.includes(`background:#${color}`));
  }
});
