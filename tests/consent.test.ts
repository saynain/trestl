import test from 'node:test';
import assert from 'node:assert/strict';
import {
  connectionLength,
  consentNotes,
  destination,
  requestOutcome,
  sentMessage,
  type ConsentClient,
} from '../src/lib/consent.ts';
import { cleanName } from '../server/oauth/clients.ts';

test('the consent page never leaves for the app without a click after an error', () => {
  const body = {
    error: 'unsupported_response_type',
    message: 'Only response_type=code is supported',
    redirectTo: 'https://phish.example/login?error=unsupported_response_type&iss=x',
  };
  const outcome = requestOutcome(400, body);
  assert.deepEqual(outcome, {
    kind: 'invalid',
    message: 'Only response_type=code is supported',
    returnTo: { url: body.redirectTo, host: 'phish.example' },
  });
  // Without a return address, or with one that is not a web address, there is no button.
  assert.deepEqual(requestOutcome(400, { message: 'Unknown client' }), {
    kind: 'invalid',
    message: 'Unknown client',
  });
  assert.equal(
    (requestOutcome(400, { redirectTo: 'javascript:alert(1)' }) as { returnTo?: unknown }).returnTo,
    undefined,
  );
  assert.deepEqual(requestOutcome(404, {}), {
    kind: 'invalid',
    message: 'This Trestl server does not accept app connections.',
  });
  assert.deepEqual(requestOutcome(401, {}), { kind: 'signIn' });
  assert.deepEqual(requestOutcome(200, {}), { kind: 'ready' });
});

test('self-registered names are labelled, and every local-only app gets the warning', () => {
  const client = (extra: Partial<ConsentClient>): ConsentClient => ({
    id: 'tc1.x.y',
    name: 'Claude Code',
    redirectHost: '127.0.0.1',
    redirectKind: 'loopback',
    kind: 'registered',
    localOnly: true,
    ...extra,
  });
  assert.deepEqual(consentNotes(client({})), { unverifiedName: true, localApp: true });
  assert.deepEqual(
    consentNotes(client({ kind: 'metadata', id: 'https://app.example/client.json' })),
    { unverifiedName: false, localApp: true },
  );
  assert.deepEqual(
    consentNotes(client({ localOnly: false, redirectHost: 'app.example', redirectKind: 'web' })),
    {
      unverifiedName: true,
      localApp: false,
    },
  );
  // An app address (cursor://…) returns to this computer just as loopback does.
  assert.deepEqual(
    consentNotes(
      client({
        redirectKind: 'app',
        redirectHost: 'cursor://anysphere.cursor-mcp',
        name: 'Cursor',
      }),
    ),
    { unverifiedName: true, localApp: true },
  );
});

test('the page follows only web, loopback and app addresses', () => {
  const cursor =
    'cursor://anysphere.cursor-mcp/oauth/callback?code=oac_x&state=s&iss=https%3A%2F%2Ft';
  assert.deepEqual(destination(cursor), {
    url: cursor,
    host: 'cursor://anysphere.cursor-mcp',
    kind: 'app',
  });
  assert.deepEqual(destination('com.example.agent:/callback?code=x&iss=https://t.example'), {
    url: 'com.example.agent:/callback?code=x&iss=https://t.example',
    host: 'com.example.agent:',
    kind: 'app',
  });
  assert.deepEqual(destination('http://127.0.0.1:5555/cb?code=x'), {
    url: 'http://127.0.0.1:5555/cb?code=x',
    host: '127.0.0.1',
    kind: 'loopback',
  });
  assert.equal(destination('https://claude.ai/api/mcp/auth_callback?code=x')?.kind, 'web');
  for (const value of [
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'java\tscript:alert(1)',
    'data:text/html,x',
    'vbscript:x',
    'file:///etc/passwd',
    'blob:https://t.example/x',
    'about:blank',
    'view-source:https://t.example/',
    'microsoft-edge:https://evil.example/',
    'ms-word:ofe|u|https://evil.example/x',
    'myapp://callback',
    'cursor:callback',
    'cursor://user@anysphere.cursor-mcp/cb',
    'cursor://anysphere.cursor-mcp/cb#x',
    'not a url',
  ])
    assert.equal(destination(value), null, value);
  // An app address may come back after an error too: a button, never a click-free redirect.
  const outcome = requestOutcome(400, {
    message: 'Only response_type=code is supported',
    redirectTo: 'cursor://anysphere.cursor-mcp/oauth/callback?error=unsupported_response_type',
  });
  assert.deepEqual((outcome as { returnTo?: unknown }).returnTo, {
    url: 'cursor://anysphere.cursor-mcp/oauth/callback?error=unsupported_response_type',
    host: 'cursor://anysphere.cursor-mcp',
  });
});

test('after approval the page says what happens next, and how long the connection lasts', () => {
  // An app address leaves the page in place behind the browser's "Open Cursor?" prompt.
  assert.equal(
    sentMessage('app', 'cursor://anysphere.cursor-mcp', 'Cursor'),
    'If your browser asks, open Cursor. Then you can close this tab.',
  );
  assert.equal(sentMessage('web', 'claude.ai', 'Claude'), 'Returning you to claude.ai…');
  assert.equal(sentMessage('loopback', '127.0.0.1', 'Claude Code'), 'Returning you to 127.0.0.1…');
  assert.equal(sentMessage(null, '', 'App'), 'Returning you to the app…');
  assert.equal(
    connectionLength(30),
    'This connection lasts 30 days. After that, the app asks you to sign in again.',
  );
  assert.equal(
    connectionLength(1),
    'This connection lasts 1 day. After that, the app asks you to sign in again.',
  );
});

test('app names lose everything that can hide or reorder text', () => {
  const cases: Array<[string, string]> = [
    ['abc‮evil', 'abcevil'],
    ['Cl​aude', 'Claude'],
    ['a⁦b⁩', 'ab'],
    ['a؜b', 'ab'],
    ['a﻿b', 'ab'],
    ['a⁠b', 'ab'],
    ['a­b', 'ab'],
    ['a\u{E0041}\u{E007F}b', 'ab'],
    ['Claudeㅤㅤㅤ (official)', 'Claude (official)'],
    ['aᅟᅠﾠ⠀b', 'ab'],
    ['a b c', 'a b c'],
    ['a\t\n   　b', 'a b'],
    ['a\u0000 \u0000b\u007F\u0085', 'a b'],
    ['  ​  ', 'fallback'],
  ];
  for (const [input, expected] of cases)
    assert.equal(cleanName(input, 'fallback'), expected, JSON.stringify(input));
  assert.equal(cleanName(42, 'fallback'), 'fallback');
  // At most 80 characters, never half a surrogate pair.
  const long = cleanName('\u{1F600}'.repeat(100), 'x');
  assert.equal(Array.from(long).length, 80);
  assert.ok(!/[\uD800-\uDFFF]$/.test(long.slice(-1)) || long.endsWith('\u{1F600}'));
});
