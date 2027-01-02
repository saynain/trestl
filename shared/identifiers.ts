import type { WorkItem } from './types.ts';

/** Splits `OLD-12` into its project key and number. The number keeps its leading zeros. */
export function parseIdentifier(value: string): { prefix: string; number: string } | null {
  const match = /^(.+)-([0-9]+)$/.exec(value.trim());
  return match && { prefix: match[1].toUpperCase(), number: match[2] };
}

/**
 * The former identifier a search refers to, if any. Only text that looks like an identifier
 * counts, so searching for a word never returns a whole renamed project.
 */
export function matchedFormerIdentifier(
  search: string,
  item: Pick<WorkItem, 'formerIdentifiers'>,
): string | undefined {
  const query = search.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9]*-[0-9]+$/.test(query)) return undefined;
  // `OLD-1` and `OLD-001` also mean `OLD-01`, as in lookups.
  const canonical = (identifier: string) => identifier.replace(/-0+(?=[0-9]+$)/, '-');
  return item.formerIdentifiers?.find(
    (identifier) => identifier.startsWith(query) || canonical(identifier) === canonical(query),
  );
}
