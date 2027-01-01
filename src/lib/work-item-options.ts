import type { Project, WorkItem } from '../../shared/types';
import { matchedFormerIdentifier } from '../../shared/identifiers';

export function workItemOptions(
  items: Pick<WorkItem, 'id' | 'identifier' | 'formerIdentifiers' | 'title' | 'projectId'>[],
  projects: Pick<Project, 'id' | 'name' | 'key' | 'formerKeys'>[],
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
  const byId = new Map(projects.map((project) => [project.id, project]));
  const search = query.trim().toLowerCase();
  // Items already come from the access-controlled bootstrap. Keep every eligible
  // project available and preserve its existing order within each priority group.
  return items
    .filter((item) => item.id !== excludeItemId)
    .map((item) => {
      // Shown only when searched for, which also explains why the item matched.
      const former = matchedFormerIdentifier(search, item, byId.get(item.projectId ?? ''));
      return {
        id: item.id,
        projectId: item.projectId,
        label: item.identifier,
        detail: `${former ? `Formerly ${former} · ` : ''}${item.title} · ${item.projectId ? projectNames.get(item.projectId) || 'Unavailable project' : 'Personal inbox'}`,
      };
    })
    .filter((option) => `${option.label} ${option.detail}`.toLowerCase().includes(search))
    .sort(
      (a, b) =>
        Number(!!projectId && b.projectId === projectId) -
        Number(!!projectId && a.projectId === projectId),
    )
    .slice(0, limit);
}
