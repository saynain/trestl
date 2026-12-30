import { Building2, CheckSquare, Folder, LockKeyhole } from 'lucide-react';
import type { User } from '../../shared/types';
import { useApp } from '../lib/context';
import type { AccessStep } from '../lib/project-access';
import { Avatar } from './ui';
import './project-access.css';

const icons = { workspace: Building2, project: Folder, items: CheckSquare, private: LockKeyhole };
export const peopleCount = (people: User[]) =>
  `${people.length} ${people.length === 1 ? 'person' : 'people'}`;

/** Shows how each level narrows access, ending with the project's items or a single item. */
export function AccessSteps({ steps }: { steps: AccessStep[] }) {
  return (
    <ol className="access-steps" aria-label="How access is decided">
      {steps.map((step) => {
        const Icon = icons[step.kind];
        return (
          <li key={step.id}>
            <span className="access-step-icon">
              <Icon size={14} aria-hidden="true" />
            </span>
            <span className="access-step-text">
              <strong>{step.title}</strong>
              <span>{step.rule}</span>
            </span>
            {step.people && (
              <span className="access-step-people">
                <span className="project-access-avatars" aria-hidden="true">
                  {step.people.slice(0, 3).map((user) => (
                    <Avatar key={user.id} user={user} size={19} />
                  ))}
                </span>
                {peopleCount(step.people)}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export function AccessPeople({ people, ownerId }: { people: User[]; ownerId?: string }) {
  const { data } = useApp();
  return (
    <ul className="project-access-list">
      {people.map((member) => (
        <li key={member.id}>
          <Avatar user={member} size={24} />
          <strong>
            {member.name}
            {member.id === data.user.id ? ' (you)' : ''}
          </strong>
          <span className="project-access-email">{member.email}</span>
          {member.id === ownerId && <span className="project-access-role">Owner</span>}
        </li>
      ))}
    </ul>
  );
}
