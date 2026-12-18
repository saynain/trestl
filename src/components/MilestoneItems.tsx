import { CanvasBacklinks } from './CanvasBacklinks';
import { ChevronRight } from 'lucide-react';
import type { Milestone } from '../../shared/types';
import { useApp } from '../lib/context';
import { shortDate } from '../lib/model';
import { StatusIcon } from './ui';
import './milestone-items.css';

export function MilestoneProgress({ milestone }: { milestone: Milestone }) {
  const { data } = useApp();
  const items = data.items.filter(
    (item) => item.milestoneId === milestone.id && item.projectId === milestone.projectId,
  );
  const done = items.filter((item) => item.status === 'done').length;
  if (!items.length)
    return (
      <span className="milestone-progress is-empty" title="No linked work items">
        –
      </span>
    );
  return (
    <span className="milestone-progress" aria-label={`${done} of ${items.length} work items done`}>
      <span className="progress-track" aria-hidden="true">
        <span style={{ width: `${items.length ? (done / items.length) * 100 : 0}%` }} />
      </span>
      <span>
        {done}/{items.length}
      </span>
    </span>
  );
}

export function MilestoneItems({ milestone }: { milestone: Milestone }) {
  const { data, openItem } = useApp();
  const items = data.items.filter(
    (item) => item.milestoneId === milestone.id && item.projectId === milestone.projectId,
  );
  return (
    <div className="milestone-items">
      <CanvasBacklinks kind="milestone" id={milestone.id} />
      {items.length > 0 && <MilestoneProgress milestone={milestone} />}
      {items.length ? (
        <ul>
          {items.map((item) => (
            <li key={item.id}>
              <button type="button" onClick={() => openItem(item.id)}>
                <StatusIcon status={item.status} />
                <code>{item.identifier}</code>
                <span>{item.title}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="milestone-items-empty">
          No linked work items. Choose this milestone in a work item’s properties.
        </p>
      )}
    </div>
  );
}

export function MilestoneList({
  milestones,
  onEdit,
}: {
  milestones: Milestone[];
  onEdit?: (milestone: Milestone) => void;
}) {
  return (
    <div className="milestone-linked-list">
      {milestones.map((milestone) => (
        <details key={milestone.id}>
          <summary>
            <strong>{milestone.title}</strong>
            <MilestoneProgress milestone={milestone} />
            <span className={`milestone-date ${milestone.dueDate ? '' : 'empty'}`}>
              {shortDate(milestone.dueDate) || 'No date'}
            </span>
            <ChevronRight className="milestone-chevron" size={14} aria-hidden="true" />
          </summary>
          <MilestoneItems milestone={milestone} />
          {onEdit && (
            <button type="button" className="button" onClick={() => onEdit(milestone)}>
              Edit milestone
            </button>
          )}
        </details>
      ))}
    </div>
  );
}
