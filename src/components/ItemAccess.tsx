import { useCallback, useState, type ReactNode } from 'react';
import type { User, WorkItem } from '../../shared/types';
import { useApp } from '../lib/context';
import {
  accessSteps,
  gainedAccess,
  isRestrictedProject,
  itemAccessMembers,
  joinsProjectPrivately,
} from '../lib/project-access';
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

type Answer = 'cancel' | 'move' | 'share';
interface Request {
  items: WorkItem[];
  people: User[];
  /** Set when a private inbox item moves into a project, which may be what sharing it means. */
  shareWith?: { project: string; label: string };
  resolve: (answer: Answer) => void;
}

/**
 * Asks before a move lets more people open the items, and whether a private inbox item should be
 * shared with the project it joins. Other moves are never interrupted.
 */
export function useAccessConfirm(): {
  confirmAccess: (items: WorkItem[], changes: Partial<WorkItem>) => Promise<boolean>;
  /** Resolves to the changes to save, or null when the move is canceled. */
  confirmMove: (item: WorkItem, changes: Partial<WorkItem>) => Promise<Partial<WorkItem> | null>;
  accessDialog: ReactNode;
} {
  const { data } = useApp();
  const [request, setRequest] = useState<Request | null>(null);
  const ask = useCallback(
    (question: Omit<Request, 'resolve'>) =>
      new Promise<Answer>((resolve) => setRequest({ ...question, resolve })),
    [],
  );
  const confirmAccess = useCallback(
    async (items: WorkItem[], changes: Partial<WorkItem>) => {
      const people = gainedAccess(items, changes, data);
      return !people.length || (await ask({ items, people })) !== 'cancel';
    },
    [data, ask],
  );
  const confirmMove = useCallback(
    async (item: WorkItem, changes: Partial<WorkItem>) => {
      const project = data.projects.find((entry) => entry.id === changes.projectId);
      const people =
        project && joinsProjectPrivately(item, changes)
          ? gainedAccess([item], { ...changes, visibility: 'workspace' }, data)
          : [];
      if (!project || !people.length)
        return (await confirmAccess([item], changes)) ? changes : null;
      const restricted = isRestrictedProject(project.id, data.projects);
      const answer = await ask({
        items: [item],
        people,
        shareWith: {
          project: project.name,
          label: restricted ? 'project members' : 'the workspace',
        },
      });
      if (answer === 'cancel') return null;
      return answer === 'share' ? { ...changes, visibility: 'workspace' as const } : changes;
    },
    [data, ask, confirmAccess],
  );
  const answer = (value: Answer) => {
    request?.resolve(value);
    setRequest(null);
  };
  const what =
    request?.items.length === 1 ? request.items[0].identifier : `${request?.items.length} items`;
  const count =
    request && `${request.people.length} more ${request.people.length === 1 ? 'person' : 'people'}`;
  const share = request?.shareWith;
  return {
    confirmAccess,
    confirmMove,
    accessDialog: request && (
      <Modal
        title={share ? `Share with ${share.label}?` : 'Give more people access?'}
        className="project-access-dialog"
        onClose={() => answer('cancel')}
      >
        <div className="project-access-summary">
          <p>
            {share
              ? `${what} is private, so only you can open it. Share it to let ${count} open it in ${share.project}, including earlier comments and images.`
              : `Moving ${what} lets ${count} open ${request.items.length === 1 ? 'it' : 'them'}, including earlier comments and images.`}
          </p>
        </div>
        <AccessPeople people={request.people} />
        <div className="modal-footer">
          <button type="button" className="button ghost lg" onClick={() => answer('cancel')}>
            Cancel
          </button>
          {share && (
            <button type="button" className="button lg" onClick={() => answer('move')}>
              Move and keep private
            </button>
          )}
          <button
            type="button"
            className="button primary lg"
            onClick={() => answer(share ? 'share' : 'move')}
          >
            {share ? 'Move and share' : 'Move and give access'}
          </button>
        </div>
      </Modal>
    ),
  };
}
