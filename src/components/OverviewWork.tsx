import { useState, type ReactNode } from 'react';
import { ArrowUpRight, Ban, CheckCircle2, Clock3, Plus } from 'lucide-react';
import type { Project, WorkItem } from '../../shared/types';
import { useApp } from '../lib/context';
import { isDone, navigate, statuses, today } from '../lib/model';
import { overviewDate, type OverviewWorkData, type WorkFilter } from '../lib/project-overview';
import { workTab } from '../lib/project-sections';
import { Avatar, Modal, PriorityIcon, StatusIcon } from './ui';

const slices = [
  { key: 'in_progress', label: 'In progress', color: 'var(--status-progress)' },
  { key: 'in_review', label: 'In review', color: 'var(--status-review)' },
  { key: 'todo', label: 'To do', color: 'var(--info)' },
  { key: 'backlog', label: 'Backlog', color: 'var(--border-strong)' },
] as const;

const flags = [
  { key: 'overdue', label: 'Overdue', icon: Clock3 },
  { key: 'blocked', label: 'Blocked', icon: Ban },
  { key: 'done', label: 'Done', icon: CheckCircle2 },
] as const;

function ItemRow({
  item,
  onOpen,
  blockers,
}: {
  item: WorkItem;
  onOpen: (id: string) => void;
  blockers?: WorkItem[];
}) {
  const { data } = useApp();
  const owner = data.users.find((u) => u.id === item.assigneeId);
  const date = today();
  const due = !isDone(item) && item.dueDate;
  return (
    <button className="project-item" onClick={() => onOpen(item.id)}>
      <StatusIcon status={item.status} />
      <span className="sr-only">{statuses.find((s) => s.id === item.status)?.name}</span>
      <span className="project-item-name">
        <code>{item.identifier}</code> {item.title}
        {blockers && (
          <small>Blocked by {blockers.map((other) => other.identifier).join(', ')}</small>
        )}
        {!isDone(item) && item.followUpDate && item.followUpDate <= date && (
          <small>Follow up · {overviewDate(item.followUpDate, date)}</small>
        )}
      </span>
      {item.priority === 'urgent' && !isDone(item) && <PriorityIcon priority="urgent" />}
      {due && (
        <time className={due < date ? 'overview-date overdue' : 'overview-date'} dateTime={due}>
          {due === date ? 'Today' : overviewDate(due, date)}
        </time>
      )}
      <Avatar user={owner} size={21} />
    </button>
  );
}

export function WorkDetails({
  title,
  items,
  work,
  close,
  children,
}: {
  title: string;
  items: WorkItem[];
  work: OverviewWorkData;
  close: () => void;
  children?: ReactNode;
}) {
  const { openItem } = useApp();
  const open = (id: string) => {
    close();
    openItem(id);
  };
  return (
    <Modal title={title} className="overview-work-modal" onClose={close}>
      <div className="project-work-detail">
        {children}
        <ul className="overview-rows">
          {!items.length && !children && <li className="muted">No matching items.</li>}
          {items.map((item) => (
            <li key={item.id}>
              <ItemRow item={item} onOpen={open} />
              {work.blockers.get(item.id)?.map((other) => (
                <button
                  className="project-dependency"
                  key={other.id}
                  onClick={() => open(other.id)}
                >
                  <Ban size={12} /> Blocked by {other.identifier} · {other.title}
                </button>
              ))}
              {work.dependents.get(item.id)?.map((other) => (
                <button
                  className="project-dependency"
                  key={other.id}
                  onClick={() => open(other.id)}
                >
                  <ArrowUpRight size={12} /> Blocks {other.identifier} · {other.title}
                </button>
              ))}
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}

export function PriorityItems({ work }: { work: OverviewWorkData }) {
  const { openItem } = useApp();
  const [show, setShow] = useState(false);
  const { title, items } = work.focus;
  if (!items.length) return null;
  return (
    <section className="overview-priorities">
      <div className="section-heading">
        <h2>{title}</h2>
        {items.length > 3 && (
          <button className="button ghost sm" onClick={() => setShow(true)}>
            View all {items.length} <ArrowUpRight />
          </button>
        )}
      </div>
      <ul className="overview-rows">
        {items.slice(0, 3).map((item) => (
          <li key={item.id}>
            <ItemRow item={item} blockers={work.blockers.get(item.id)} onOpen={openItem} />
          </li>
        ))}
      </ul>
      {show && <WorkDetails title={title} work={work} items={items} close={() => setShow(false)} />}
    </section>
  );
}

export function OverviewWork({ project, work }: { project: Project; work: OverviewWorkData }) {
  const { data, createItem } = useApp();
  const [filter, setFilter] = useState<WorkFilter>();
  const { matches } = work;
  const total = matches.open.length;
  const groups = slices.filter(({ key }) => matches[key].length);
  const selected = [...slices, ...flags].find((group) => group.key === filter);
  const hasWork = total + matches.done.length + matches.canceled.length > 0;
  return (
    <section className="work-summary" aria-labelledby="work-summary-title">
      <div className="section-heading">
        <h2 id="work-summary-title">Work</h2>
        {hasWork && (
          <button
            className="button ghost sm"
            onClick={() => navigate('project', project.id, workTab(data.user.id, project.id))}
          >
            View work <ArrowUpRight />
          </button>
        )}
      </div>
      {total ? (
        <div className="open-breakdown">
          <button
            className="open-ring"
            onClick={() => setFilter('open')}
            aria-label={`Show all ${total} open items`}
          >
            <svg viewBox="0 0 100 100" aria-hidden="true">
              {groups.map(({ key, color }, index) => {
                const start = groups
                  .slice(0, index)
                  .reduce((n, group) => n + matches[group.key].length, 0);
                const length = (matches[key].length * 100) / total;
                const gap = groups.length > 1 ? Math.min(0.9, length / 4) : 0;
                return (
                  <circle
                    key={key}
                    cx="50"
                    cy="50"
                    r="44"
                    fill="none"
                    pathLength="100"
                    transform="rotate(-90 50 50)"
                    stroke={color}
                    strokeWidth="9"
                    strokeDasharray={`${length - gap} 100`}
                    strokeDashoffset={(-100 * start) / total - gap / 2}
                  />
                );
              })}
            </svg>
            <strong>{total}</strong>
            <span>Open</span>
          </button>
          <div className="work-legend">
            {groups.map(({ key, color, label }) => (
              <button key={key} onClick={() => setFilter(key)}>
                <i style={{ background: color }} />
                {label}
                <strong>{matches[key].length}</strong>
              </button>
            ))}
          </div>
        </div>
      ) : hasWork ? (
        <p className="muted">No open work items.</p>
      ) : (
        <button
          className="button ghost sm overview-inline-action"
          onClick={() => createItem(project.id)}
        >
          <Plus /> Create first item
        </button>
      )}
      <div className="work-flags">
        {flags.map(
          ({ key, label, icon: Icon }) =>
            matches[key].length > 0 && (
              <button className={key} key={key} onClick={() => setFilter(key)}>
                <Icon size={14} /> {matches[key].length} {label.toLowerCase()}
              </button>
            ),
        )}
      </div>
      {filter && (
        <WorkDetails
          title={selected?.label ?? 'Open work'}
          work={work}
          items={matches[filter]}
          close={() => setFilter(undefined)}
        />
      )}
    </section>
  );
}
