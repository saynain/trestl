import type { Bootstrap, Project, User, Visibility, WorkItem } from '../../shared/types';

/** The audience is the intersection of the project's and each ancestor's access. */
export function projectAccessMembers(project: Project, projects: Project[], users: User[]): User[] {
  const byId = new Map(projects.map((entry) => [entry.id, entry]));
  const ancestors: Project[] = [];
  const visited = new Set<string>();
  let current: Project | undefined = project;
  while (current) {
    if (visited.has(current.id)) return [];
    visited.add(current.id);
    ancestors.push(current);
    if (!current.parentId) break;
    current = byId.get(current.parentId);
    if (!current) return [];
  }
  return users
    .filter((user) =>
      ancestors.every(
        (entry) =>
          (entry.workspaceId ?? 'default') === (user.workspaceId ?? 'default') &&
          (entry.visibility !== 'private' ||
            entry.ownerId === user.id ||
            entry.memberIds?.includes(user.id)),
      ),
    )
    .sort((a, b) =>
      a.id === project.ownerId ? -1 : b.id === project.ownerId ? 1 : a.name.localeCompare(b.name),
    );
}

/** The project team is independent of visibility; ownership implies membership. */
export function projectTeamMembers(project: Project, users: User[]): User[] {
  return users
    .filter(
      (user) =>
        (project.workspaceId ?? 'default') === (user.workspaceId ?? 'default') &&
        (user.id === project.ownerId || project.memberIds?.includes(user.id)),
    )
    .sort((a, b) =>
      a.id === project.ownerId ? -1 : b.id === project.ownerId ? 1 : a.name.localeCompare(b.name),
    );
}

type AccessData = Pick<Bootstrap, 'users' | 'projects' | 'items'>;
/** The fields that decide who can open an item. Drafts do not have an ID yet. */
export type ItemScope = Pick<WorkItem, 'projectId' | 'parentId' | 'visibility' | 'creatorId'> & {
  id?: string;
};

/** The project followed by its ancestors. */
function lineage(projectId: string | null, projects: Project[]): Project[] {
  const result: Project[] = [];
  let current = projects.find((entry) => entry.id === projectId);
  while (current && !result.includes(current)) {
    result.push(current);
    const { parentId } = current;
    current = projects.find((entry) => entry.id === parentId);
  }
  return result;
}

/** Whether the project, or a project above it, limits who can open its items. */
export const isRestrictedProject = (projectId: string | null, projects: Project[]) =>
  lineage(projectId, projects).some((entry) => entry.visibility === 'private');

/** Shared items reach whoever can open the project, which is not always the whole workspace. */
export const sharedLabel = (projectId: string | null, projects: Project[]) =>
  isRestrictedProject(projectId, projects) ? 'Project members' : 'Workspace';

/** Items follow their project. Personal inbox items start private, and subtasks follow their parent. */
export const defaultItemVisibility = (
  projectId: string | null,
  parent?: Pick<WorkItem, 'visibility'>,
): Visibility => parent?.visibility ?? (projectId ? 'workspace' : 'private');

/** Active people who can open the item: project access, parent item access and its own setting. */
export function itemAccessMembers(
  item: ItemScope,
  data: AccessData,
  visited = new Set<string>(),
): User[] {
  if (item.id) {
    if (visited.has(item.id)) return [];
    visited.add(item.id);
  }
  const project = data.projects.find((entry) => entry.id === item.projectId);
  let members = data.users.filter((user) => !user.disabledAt);
  if (item.projectId)
    members = project ? projectAccessMembers(project, data.projects, members) : [];
  if (item.visibility === 'private') members = members.filter((user) => user.id === item.creatorId);
  if (item.parentId) {
    const parent = data.items.find((entry) => entry.id === item.parentId);
    const allowed = new Set(
      parent ? itemAccessMembers(parent, data, visited).map((user) => user.id) : [],
    );
    members = members.filter((user) => allowed.has(user.id));
  }
  return members;
}

/** People who could not open at least one of the items before the change, but can after it. */
export function gainedAccess(
  items: WorkItem[],
  changes: Partial<WorkItem>,
  data: AccessData,
): User[] {
  const gained = new Set<string>();
  for (const item of items) {
    const before = new Set(itemAccessMembers(item, data).map((user) => user.id));
    for (const user of itemAccessMembers({ ...item, ...changes }, data))
      if (!before.has(user.id)) gained.add(user.id);
  }
  return data.users.filter((user) => gained.has(user.id));
}

/**
 * Inbox items start private, so moving one into a project may or may not mean sharing it. Private
 * items that already belong to a project were made private there and are left alone.
 */
export const joinsProjectPrivately = (item: WorkItem, changes: Partial<WorkItem>) =>
  !item.projectId && !!changes.projectId && (changes.visibility ?? item.visibility) === 'private';

export interface AccessStep {
  id: string;
  kind: 'workspace' | 'project' | 'items' | 'private';
  title: string;
  rule: string;
  /** Omitted when it depends on who created the item. */
  people?: User[];
}

/** The levels that narrow access, from the workspace down to the project or work item. */
export function accessSteps(
  target: { project: Project } | { item: WorkItem },
  data: AccessData,
): AccessStep[] {
  const item = 'item' in target ? target.item : null;
  const projectId = 'project' in target ? target.project.id : target.item.projectId;
  const active = data.users.filter((user) => !user.disabledAt);
  const steps: AccessStep[] = [
    {
      id: 'workspace',
      kind: 'workspace',
      title: 'Workspace',
      rule: 'Everyone in this workspace',
      people: active,
    },
  ];
  for (const project of lineage(projectId, data.projects).reverse())
    steps.push({
      id: project.id,
      kind: 'project',
      title: project.name,
      rule:
        project.visibility === 'private'
          ? 'Private project: the owner and selected members'
          : steps.length > 1
            ? 'Same people as the project above'
            : 'Open to the workspace',
      people: projectAccessMembers(project, data.projects, active),
    });
  if (!item) {
    steps.push({
      id: 'items',
      kind: 'items',
      title: 'Work items',
      rule: 'Follow the project automatically',
      people: steps[steps.length - 1].people,
    });
    steps.push({
      id: 'private',
      kind: 'private',
      title: 'Items set to private',
      rule: 'Only the person who created the item',
    });
    return steps;
  }
  const parent = data.items.find((entry) => entry.id === item.parentId);
  if (parent) {
    // Each level only narrows, so leave out people the project already excludes.
    const above = new Set(steps[steps.length - 1].people?.map((user) => user.id));
    steps.push({
      id: parent.id,
      kind: parent.visibility === 'private' ? 'private' : 'items',
      title: `Parent item ${parent.identifier}`,
      rule: 'Subtasks are limited to people who can open the parent',
      people: itemAccessMembers(parent, data).filter((user) => above.has(user.id)),
    });
  }
  steps.push({
    id: item.id,
    kind: item.visibility === 'private' ? 'private' : 'items',
    title: item.identifier,
    rule:
      item.visibility === 'private'
        ? 'Set to private: only the person who created it'
        : parent
          ? 'Follows its project and parent item'
          : item.projectId
            ? 'Follows the project automatically'
            : 'Shared with the workspace',
    people: itemAccessMembers(item, data),
  });
  return steps;
}
