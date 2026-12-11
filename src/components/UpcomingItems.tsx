import type { WorkItem } from '../../shared/types';
import { useApp } from '../lib/context';
import { isOverdue, shortDate, today } from '../lib/model';
import { StatusIcon } from './ui';
import './projects.css';

/** Compact rows of dated work (status, title, due date) for a page's rail: "Coming up". */
export function UpcomingItems({ items, empty }: { items: WorkItem[]; empty: string }) {
  const { openItem } = useApp();
  if (!items.length) return <p className="overview-aside-empty">{empty}</p>;
  return (
    <ul className="overview-rows">
      {items.map((item) => (
        <li key={item.id}>
          <button
            className="upcoming-item"
            title={`${item.identifier} ${item.title}`}
            onClick={() => openItem(item.id)}
          >
            <StatusIcon status={item.status} />
            <span className="upcoming-title">{item.title}</span>
            <time
              className={`overview-date${
                isOverdue(item) ? ' overdue' : item.dueDate === today() ? ' today' : ''
              }`}
            >
              {shortDate(item.dueDate)}
            </time>
          </button>
        </li>
      ))}
    </ul>
  );
}
