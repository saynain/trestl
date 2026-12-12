/** A CLI sign-in code as the server issues it: two groups of four, no 0, 1, I or O. */
export const cliLoginCode = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;

/**
 * What a person typed, in the server's form: upper case, without spaces, with the dash
 * added when they left it out ("abcd efgh" and "ABCDEFGH" both become "ABCD-EFGH").
 */
export function normalizeCliCode(typed: string) {
  const plain = typed.toUpperCase().replace(/[\s-]/g, '');
  return plain.length === 8 ? `${plain.slice(0, 4)}-${plain.slice(4)}` : plain;
}
