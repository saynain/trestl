import type { Bootstrap } from '../../shared/types';
import type { AgentEvent, AgentChange, AgentOutcome } from '../../shared/agent-activity';

export const toolLabels: Record<string, string> = {
  create_work_item: 'Created',
  update_work_item: 'Updated',
  claim_work_item: 'Claimed',
  release_work_item: 'Released',
  hand_off_work_item: 'Handed off',
  add_comment: 'Commented on',
  get_work_item: 'Read',
  show_work_item: 'Opened',
  show_project_board: 'Opened board',
  search_work_items: 'Searched work items',
  list_ready_work: 'Listed ready work',
  show_ready_work: 'Opened ready work',
  list_projects: 'Listed projects',
  list_users: 'Listed people',
  get_current_user: 'Checked account',
};
export const outcomes: Record<AgentOutcome, string> = {
  changed: 'Changed',
  read: 'Read',
  unchanged: 'No change',
  replayed: 'Retry',
  denied: 'Denied',
  conflict: 'Conflict',
  failed: 'Failed',
};
export function actionLabel(event: AgentEvent) {
  return event.outcome === 'changed' || event.outcome === 'read'
    ? (toolLabels[event.tool] ?? event.tool)
    : outcomes[event.outcome];
}
export function eventAge(event: AgentEvent, now: number) {
  const s = Math.max(0, Math.floor((now - Date.parse(event.at)) / 1000));
  return s < 5
    ? 'now'
    : s < 60
      ? s + 's'
      : s < 3600
        ? Math.floor(s / 60) + 'm'
        : s < 86400
          ? Math.floor(s / 3600) + 'h'
          : Math.floor(s / 86400) + 'd';
}
const flags: Record<string, string> = {
  created: 'Created work item',
  title: 'Updated title',
  description: 'Updated description',
  labels: 'Changed labels',
  assigneeId: 'Changed assignee',
  projectId: 'Moved project',
  milestoneId: 'Changed milestone',
  parentId: 'Changed parent',
  identifier: 'Renumbered work item',
  comment: 'Added comment',
  pullRequest: 'Linked pull request',
  recurring: 'Created recurring follow-up',
  canvasLinks: 'Removed canvas links',
};
const fields: Record<string, string> = {
  status: 'Status',
  priority: 'Priority',
  type: 'Type',
  startDate: 'Start date',
  dueDate: 'Due date',
  followUpDate: 'Follow-up date',
  visibility: 'Visibility',
};
const value = (s?: string | null) =>
  s ? s.charAt(0).toUpperCase() + s.slice(1).replaceAll('_', ' ') : 'None';
export function changeLabel(change: AgentChange) {
  return (
    flags[change.field] ??
    [fields[change.field] ?? change.field, value(change.before), '→', value(change.after)].join(' ')
  );
}

/** Group nearby changes to the same item. Reads, retries and failures stay distinct. */
export function activityGroups(events: AgentEvent[]) {
  const groups: AgentEvent[][] = [];
  const recent = new Map<string, AgentEvent[]>();
  for (const event of events) {
    const key = JSON.stringify([
      event.connection.id,
      event.project?.id,
      event.item?.id,
      event.outcome,
      event.outcome === 'changed' ? null : event.tool,
    ]);
    const last = recent.get(key);
    const span = event.outcome === 'changed' ? 5 * 60_000 : 10_000;
    if (last && Date.parse(last[0].at) - Date.parse(event.at) <= span) last.push(event);
    else {
      const group = [event];
      recent.set(key, group);
      groups.push(group);
    }
  }
  return groups;
}

// The activity endpoint checks access itself and can be newer than bootstrap.
// Only reconcile those rows when a subsequent workspace snapshot arrives.
export function reconcileActivity(events: AgentEvent[], data: Bootstrap) {
  if (!events.length) return events;
  const items = new Map(data.items.map((i) => [i.id, i]));
  const projects = new Map(data.projects.map((p) => [p.id, p]));
  const links = new Map(data.links.map((l) => [l.id, l]));
  const visible: AgentEvent[] = [];
  for (const e of events) {
    const item = e.item && items.get(e.item.id);
    if (e.item && !item) continue;
    const projectId = item ? item.projectId : e.project?.id;
    const project = projectId ? projects.get(projectId) : undefined;
    if (projectId && !project) continue;
    const link = e.pullRequest && links.get(e.pullRequest.id);
    const pullRequest =
      link && item && link.itemId === item.id && !link.projectId && /^https?:\/\//i.test(link.url)
        ? link
        : undefined;
    visible.push({
      ...e,
      item: item && { id: item.id, title: item.title, identifier: item.identifier },
      project: project && { id: project.id, name: project.name },
      pullRequest,
    });
  }
  return visible;
}
