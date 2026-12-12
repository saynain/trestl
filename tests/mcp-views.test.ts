/**
 * Static checks for the MCP app views (server/mcp/views). They run inside hosts' sandboxed
 * iframes with no network, and render text written by people, so the sources must never parse
 * HTML, evaluate code, reach the network or wire inline event handlers.
 * Behaviour is checked in a browser with scripts/mcp-app-preview.mjs.
 */
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../server/mcp/views/', import.meta.url));
const scripts = ['bridge.js', 'render.js', 'work-item.js', 'ready-work.js', 'board.js'];
const files = ['base.css', ...scripts];
const read = (file: string) => readFileSync(dir + file, 'utf8');

/** Removes comments so prose that names a banned API does not count as using it. */
function code(source: string) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

test('every view file exists and is not empty', () => {
  for (const file of files) assert.ok(statSync(dir + file).size > 200, `${file} is empty`);
});

test('view scripts parse as plain scripts', () => {
  for (const file of scripts)
    assert.doesNotThrow(() => new Function(read(file)), `${file} does not parse`);
});

test('view sources never parse HTML, evaluate code or reach the network', () => {
  const banned: [RegExp, string][] = [
    [/\binnerHTML\b/, 'innerHTML'],
    [/\bouterHTML\s*=/, 'outerHTML assignment'],
    [/insertAdjacentHTML/, 'insertAdjacentHTML'],
    [/document\.write/, 'document.write'],
    [/\beval\s*\(/, 'eval'],
    [/new\s+Function\b/, 'new Function'],
    [/\bfetch\s*\(/, 'fetch('],
    [/XMLHttpRequest/, 'XMLHttpRequest'],
    [/WebSocket|EventSource|sendBeacon/, 'network API'],
    [/createContextualFragment|DOMParser/, 'HTML parser'],
    [/setTimeout\s*\(\s*['"`]/, 'setTimeout with a string'],
    [/<script\s+src/i, '<script src'],
    [/\bimport\s*\(|^\s*import\s/m, 'import'],
  ];
  for (const file of files) {
    const source = code(read(file));
    for (const [pattern, name] of banned) assert.doesNotMatch(source, pattern, `${file}: ${name}`);
  }
});

test('view sources reference no external resources', () => {
  // Allowed: the SVG namespace (an identifier, never fetched). Links in people's text are
  // validated at run time and opened through the host, so no address appears in the code.
  const allowed = new Set(['http://www.w3.org/2000/svg']);
  for (const file of files) {
    const found = code(read(file)).match(/https?:\/\/[^\s'"`)]+/g) ?? [];
    for (const url of found) assert.ok(allowed.has(url), `${file} references ${url}`);
    assert.doesNotMatch(
      code(read(file)),
      /url\(\s*['"]?(?!data:)[a-z]+:/i,
      `${file}: url() to a resource`,
    );
    assert.doesNotMatch(code(read(file)), /@import|@font-face/, `${file}: external CSS`);
  }
});

test('no inline event-handler attributes in the view sources', () => {
  for (const file of files) {
    const source = code(read(file));
    // An on*= attribute in markup, or set through setAttribute / the builder's props.
    assert.doesNotMatch(source, /<[a-z][^>]*\son[a-z]+\s*=/i, `${file}: on*= in markup`);
    assert.doesNotMatch(source, /setAttribute\(\s*['"]on/i, `${file}: setAttribute('on…')`);
    assert.doesNotMatch(source, /[{,]\s*['"]?on[a-z]+['"]?\s*:\s*(?!\{)/, `${file}: on* prop`);
  }
});

test('the DOM builder refuses event-handler and style attributes', () => {
  // render.js's setAttr is the one place props become attributes; keep its guard.
  assert.match(read('render.js'), /if \(\/\^on\/i\.test\(name\) \|\| name === 'style'/);
});

test('the bridge sends ui/initialize the way the reference App does', () => {
  const bridge = read('bridge.js');
  assert.match(bridge, /'ui\/initialize',\s*\{\s*appInfo:/);
  assert.match(bridge, /appCapabilities:/);
  assert.match(bridge, /protocolVersion: PROTOCOL_VERSION/);
  assert.match(bridge, /const PROTOCOL_VERSION = '2026-01-26'/);
  assert.match(bridge, /event\.source !== window\.parent/);
});

test('model context updates name the item key and the action, never text other people wrote', () => {
  for (const file of scripts) {
    const source = code(read(file));
    for (const call of source.matchAll(/updateModelContext\(([\s\S]*?)\);/g))
      assert.doesNotMatch(
        call[1],
        /\.(title|description|body|name)\b/,
        `${file}: ${call[1].trim().slice(0, 120)}`,
      );
  }
});
