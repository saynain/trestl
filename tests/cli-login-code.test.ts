import test from 'node:test';
import assert from 'node:assert/strict';
import { cliLoginCode, normalizeCliCode } from '../src/lib/cli-login.ts';

test('a typed CLI sign-in code is read the way people type it', () => {
  for (const typed of ['ABCD-EFGH', 'abcd-efgh', 'abcdefgh', ' abcd efgh ', 'AB CD-EF GH'])
    assert.equal(normalizeCliCode(typed), 'ABCD-EFGH', typed);
  for (const typed of ['', 'ABCD', 'ABCD-EFG', 'ABCD-EFGH1', 'ABC0-EFGH', 'ABCD_EFGH'])
    assert.equal(cliLoginCode.test(normalizeCliCode(typed)), false, typed);
});
