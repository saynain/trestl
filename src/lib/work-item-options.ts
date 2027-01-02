import type { Project, WorkItem } from '../../shared/types';
import { matchedFormerIdentifier } from '../../shared/identifiers';

export function workItemOptions(
  items: Pick<WorkItem, 'id' | 'identifier' | 'formerIdentifiers' | 'title' | 'projectId'>[],
  projects: Pick<Project, 'id' | 'name' | 'key'>[],
  {
    projectId,
    excludeItemId,
    query = '',
    limit,
  }: {
    projectId?: string | null;
    excludeItemId?: string;
    query?: string;
    limit?: number;
  } = {},
) {
  const projectNames = new Map(
    projects.map((project) => [project.id, `${project.name} (${project.key})`]),
  );
  const search = query.trim().toLowerCase();
  const matchesText = ({ label, detail }: { label: string; detail: string }) =>
    `${label} ${detail}`.toLowerCase().includes(search);
  // Items already come from the access-controlled bootstrap. Keep every eligible
  // project available and preserve its existing order within each priority group.
  return items
    .filter((item) => item.id !== excludeItemId)
    .map((item) => {
      // Shown only when searched for, which also explains why the item matched.
      const former = matchedFormerIdentifier(search, item);
      const option = {
        id: item.id,
        projectId: item.projectId,
        label: item.identifier,
        detail: `${former ? `Formerly ${former} · ` : ''}${item.title} · ${item.projectId ? projectNames.get(item.projectId) || 'Unavailable project' : 'Personal inbox'}`,
      };
      return { option, matches: !!former || matchesText(option) };
    })
    .filter(({ matches }) => matches)
    .map(({ option }) => option)
    .sort(
      (a, b) =>
        Number(!!projectId && b.projectId === projectId) -
        Number(!!projectId && a.projectId === projectId),
    )
    .slice(0, limit);
}
