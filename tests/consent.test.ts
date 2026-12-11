import test from 'node:test';
import assert from 'node:assert/strict';
import { consentNotes, requestOutcome, type ConsentClient } from '../src/lib/consent.ts';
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
    kind: 'registered',
    loopbackOnly: true,
    ...extra,
  });
  assert.deepEqual(consentNotes(client({})), { unverifiedName: true, localApp: true });
  assert.deepEqual(
    consentNotes(client({ kind: 'metadata', id: 'https://app.example/client.json' })),
    { unverifiedName: false, localApp: true },
  );
  assert.deepEqual(consentNotes(client({ loopbackOnly: false, redirectHost: 'app.example' })), {
    unverifiedName: true,
    localApp: false,
  });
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
