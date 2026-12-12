import ActivityHeatmap from './ActivityHeatmap';
import { Avatar, EmptyState } from './ui';
import { Select } from './Select';
import { useApp } from '../lib/context';
import { navigate } from '../lib/model';
import './people.css';

export default function People({ userId }: { userId?: string }) {
  const { data } = useApp();
  const person = data.users.find((user) => user.id === (userId || data.user.id));
  if (!person)
    return (
      <div className="people-content page-column">
        <EmptyState
          title="Person not found"
          description="Choose someone in this workspace."
          action={
            <button className="button" onClick={() => navigate('people')}>
              My activity
            </button>
          }
        />
      </div>
    );
  return (
    <div className="people-page">
      <div className="people-content page-column">
        <header
          className="people-profile"
          title="Activity across the work you can see in this workspace."
        >
          <Avatar user={person} size={40} />
          <div>
            <h1>{person.name}</h1>
            <p>{person.id === data.user.id ? 'Your activity' : 'Workspace activity'}</p>
          </div>
          <span className="people-picker">
            <Select
              className="toolbar"
              aria-label="Person"
              searchable
              value={person.id}
              onChange={(event) => navigate('people', event.target.value)}
            >
              {[...data.users]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((user) => (
                  <option key={user.id} value={user.id}>
                    {user.name}
                    {user.id === data.user.id ? ' (you)' : ''}
                  </option>
                ))}
            </Select>
          </span>
        </header>
        <ActivityHeatmap key={`${data.user.workspaceId}:${person.id}`} userId={person.id} />
      </div>
    </div>
  );
}
