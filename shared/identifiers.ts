import type { Project, WorkItem } from './types.ts';

/** Splits `OLD-12` into its project key and number. The number keeps its leading zeros. */
export function parseIdentifier(value: string): { prefix: string; number: string } | null {
  const match = /^(.+)-([0-9]+)$/.exec(value.trim());
  return match && { prefix: match[1].toUpperCase(), number: match[2] };
}

type Keys = Pick<Project, 'formerKeys'>;
type Identified = Pick<WorkItem, 'identifier' | 'formerIdentifiers'>;

/**
 * Every earlier identifier that still leads to the item. A number never changes or gets reused
 * within a project, so the project's former keys cover renames. Items that moved between projects
 * carry the identifiers they had there.
 */
export function formerIdentifiers(item: Identified, project?: Keys | null): string[] {
  const number = parseIdentifier(item.identifier)?.number;
  const renamed =
    project && number !== undefined
      ? (project.formerKeys ?? []).map((key) => `${key}-${number}`)
      : [];
  return [...new Set([...(item.formerIdentifiers ?? []), ...renamed])].filter(
    (identifier) => identifier !== item.identifier,
  );
}

/**
 * The earlier identifier a search refers to, if any. Only text that looks like an identifier
 * counts, so searching for a word never returns a whole renamed project.
 */
export function matchedFormerIdentifier(
  search: string,
  item: Identified,
  project?: Keys | null,
): string | undefined {
  const query = search.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9]*-[0-9]+$/.test(query)) return undefined;
  return formerIdentifiers(item, project).find((identifier) => identifier.startsWith(query));
}
