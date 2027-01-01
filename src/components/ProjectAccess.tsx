import { useState } from 'react';
import { LockKeyhole, Users } from 'lucide-react';
import type { Project } from '../../shared/types';
import { useApp } from '../lib/context';
import { accessSteps, projectAccessMembers, projectTeamMembers } from '../lib/project-access';
import { AccessPeople, AccessSteps, peopleCount } from './AccessOverview';
import { Avatar, Modal } from './ui';
import './project-access.css';

export default function ProjectAccess({ project }: { project: Project }) {
  const { data, editProject } = useApp();
  const [open, setOpen] = useState(false);
  const isPrivate = project.visibility === 'private';
  const members = isPrivate
    ? projectAccessMembers(project, data.projects, data.users)
    : projectTeamMembers(project, data.users);
  const onlyYou = members.length === 1 && members[0].id === data.user.id;
  const summary =
    isPrivate && onlyYou
      ? 'Only you'
      : `${members.length} ${members.length === 1 ? 'person' : 'people'}`;
  return (
    <>
      <button
        type="button"
        className="project-access-trigger"
        aria-label={
          isPrivate
            ? `Private · ${summary}. View people with access`
            : `Workspace · ${summary}. View project members`
        }
        aria-haspopup="dialog"
        title={isPrivate ? 'People with access' : 'Project members'}
        onClick={() => setOpen(true)}
      >
        {isPrivate ? <LockKeyhole size={12} /> : <Users size={12} />}
        <span>{isPrivate ? 'Private' : 'Workspace'}</span>
        <span className="project-access-count">{summary}</span>
        {!onlyYou && (
          <span className="project-access-avatars" aria-hidden="true">
            {members.slice(0, 3).map((member) => (
              <Avatar key={member.id} user={member} size={19} />
            ))}
          </span>
        )}
      </button>
      {open && (
        <Modal
          title={isPrivate ? 'People with access' : 'Project members'}
          className="project-access-dialog"
          onClose={() => setOpen(false)}
        >
          <div className="project-access-summary">
            <p>
              {isPrivate
                ? `Only these people can access ${project.name}.`
                : `The project team for ${project.name}. Everyone in the workspace can access this project.`}
            </p>
          </div>
          <AccessSteps steps={accessSteps({ project }, data)} />
          <h3 className="access-heading">
            {isPrivate ? `${peopleCount(members)} with access` : 'Project members'}
          </h3>
          <AccessPeople people={members} ownerId={project.ownerId} />
          <div className="modal-footer">
            <p className="modal-footer-note">Each level can only narrow access, never widen it.</p>
            {project.ownerId === data.user.id && (
              <button
                type="button"
                className="button lg"
                onClick={() => {
                  setOpen(false);
                  editProject(project);
                }}
              >
                {isPrivate ? 'Manage access' : 'Manage members'}
              </button>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
