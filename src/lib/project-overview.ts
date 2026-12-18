import { blockingRelations } from '../../shared/dependencies';
import type { Bootstrap, Milestone, Project, WorkItem } from '../../shared/types';
import { isDone, priorities, shortDate, today } from './model';

export function overviewDate(date: string, now = today()) {
  return shortDate(date) + (date.slice(0, 4) === now.slice(0, 4) ? '' : ' ' + date.slice(0, 4));
}

export function orderMilestones(a: Milestone, b: Milestone) {
  return (
    Number(a.completed) - Number(b.completed) ||
    (a.dueDate || '9999-12-31').localeCompare(b.dueDate || '9999-12-31') ||
    a.title.localeCompare(b.title)
  );
}

function byDeadline(a: WorkItem, b: WorkItem) {
  return (
    (a.dueDate || '9999-12-31').localeCompare(b.dueDate || '9999-12-31') ||
    priorities.findIndex((p) => p.id === a.priority) -
      priorities.findIndex((p) => p.id === b.priority) ||
    a.position - b.position
  );
}

/** Status slices partition the open work. An item can be both overdue and blocked. */
export function overviewWork(
  items: WorkItem[],
  data: Pick<Bootstrap, 'items' | 'relations'>,
  date = today(),
) {
  // Include visible blockers outside this project, including for linked roadmap work.
  const blockers = new Map<string, WorkItem[]>();
  const dependents = new Map<string, WorkItem[]>();
  for (const link of blockingRelations(data.relations ?? [], data.items)) {
    if (link.state === 'resolved') continue;
    const { blocker, dependent } = link;
    const before = blockers.get(dependent.id) ?? [];
    before.push(blocker);
    blockers.set(dependent.id, before);
    const after = dependents.get(blocker.id) ?? [];
    after.push(dependent);
    dependents.set(blocker.id, after);
  }

  const open = items.filter((item) => !isDone(item)).sort(byDeadline);
  const matches = {
    open,
    in_progress: open.filter((item) => item.status === 'in_progress'),
    in_review: open.filter((item) => item.status === 'in_review'),
    todo: open.filter((item) => item.status === 'todo'),
    backlog: open.filter((item) => item.status === 'backlog'),
    overdue: open.filter((item) => item.dueDate && item.dueDate < date),
    blocked: open.filter((item) => blockers.has(item.id)),
    done: items.filter((item) => item.status === 'done'),
    canceled: items.filter((item) => item.status === 'canceled'),
  };
  for (const list of [matches.done, matches.canceled])
    list.sort((a, b) => (b.completedAt ?? b.updatedAt).localeCompare(a.completedAt ?? a.updatedAt));

  // When a project has no written priorities, start with time-sensitive work.
  const attention = open.filter(
    (item) =>
      item.priority === 'urgent' ||
      blockers.has(item.id) ||
      (item.dueDate && item.dueDate <= date) ||
      (item.followUpDate && item.followUpDate <= date),
  );
  const active = open.filter(
    (item) => item.status === 'in_progress' || item.status === 'in_review',
  );
  const focus = attention.length
    ? { title: 'Needs attention', items: attention }
    : active.length
      ? { title: 'Active work', items: active }
      : { title: 'Up next', items: matches.todo };
  return { matches, focus, blockers, dependents };
}

export type OverviewWorkData = ReturnType<typeof overviewWork>;
export type WorkFilter = keyof OverviewWorkData['matches'];

/** Respect the roadmap owner's order and keep speculative or deferred work out of the overview. */
export function overviewPriorities(project: Pick<Project, 'roadmap'>) {
  const features = project.roadmap?.features ?? [];
  const current = features.filter((feature) => feature.horizon === 'current');
  return current.length ? current : features.filter((feature) => feature.horizon === 'next');
}
