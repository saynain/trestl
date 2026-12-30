import { useCallback, useState, type ReactNode } from 'react';
import type { User, WorkItem } from '../../shared/types';
import { useApp } from '../lib/context';
import { accessSteps, gainedAccess, itemAccessMembers } from '../lib/project-access';
import { AccessPeople, AccessSteps, peopleCount } from './AccessOverview';
import { Modal } from './ui';

/** The "Who can open" property: a count that explains itself when opened. */
export function ItemAccess({ item }: { item: WorkItem }) {
  const { data } = useApp();
  const [open, setOpen] = useState(false);
  const people = itemAccessMembers(item, data);
  const summary =
    people.length === 1 && people[0].id === data.user.id ? 'Only you' : peopleCount(people);
  return (
    <div className="item-property" data-property="Who can open">
      <span className="item-property-label">Who can open</span>
      <button
        type="button"
        className="item-access-trigger"
        aria-haspopup="dialog"
        aria-label={`${summary} can open this item. View access`}
        onClick={() => setOpen(true)}
      >
        {summary}
      </button>
      {open && (
        <Modal
          title={`Who can open ${item.identifier}`}
          className="project-access-dialog"
          onClose={() => setOpen(false)}
        >
          <AccessSteps steps={accessSteps({ item }, data)} />
          <h3 className="access-heading">{peopleCount(people)} with access</h3>
          <AccessPeople people={people} />
        </Modal>
      )}
    </div>
  );
}

interface Request {
  items: WorkItem[];
  people: User[];
  resolve: (confirmed: boolean) => void;
}

/** Asks before a move lets more people open the items. Moves that do not are never interrupted. */
export function useAccessConfirm(): {
  confirmAccess: (items: WorkItem[], changes: Partial<WorkItem>) => Promise<boolean>;
  accessDialog: ReactNode;
} {
  const { data } = useApp();
  const [request, setRequest] = useState<Request | null>(null);
  const confirmAccess = useCallback(
    (items: WorkItem[], changes: Partial<WorkItem>) => {
      const people = gainedAccess(items, changes, data);
      if (!people.length) return Promise.resolve(true);
      return new Promise<boolean>((resolve) => setRequest({ items, people, resolve }));
    },
    [data],
  );
  const answer = (confirmed: boolean) => {
    request?.resolve(confirmed);
    setRequest(null);
  };
  const what =
    request?.items.length === 1 ? request.items[0].identifier : `${request?.items.length} items`;
  return {
    confirmAccess,
    accessDialog: request && (
      <Modal
        title="Give more people access?"
        className="project-access-dialog"
        onClose={() => answer(false)}
      >
        <div className="project-access-summary">
          <p>
            Moving {what} lets {request.people.length} more{' '}
            {request.people.length === 1 ? 'person' : 'people'} open{' '}
            {request.items.length === 1 ? 'it' : 'them'}, including earlier comments and images.
          </p>
        </div>
        <AccessPeople people={request.people} />
        <div className="modal-footer">
          <button type="button" className="button ghost lg" onClick={() => answer(false)}>
            Cancel
          </button>
          <button type="button" className="button primary lg" onClick={() => answer(true)}>
            Move and give access
          </button>
        </div>
      </Modal>
    ),
  };
}
