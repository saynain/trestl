import { compareProjectUpdates } from '../../shared/project-updates';
import { useState, type FormEvent } from 'react';
import { Plus, Search, UserRound } from 'lucide-react';
import type { Project, ProjectHealth, ProjectUpdate } from '../../shared/types';
import { useApp } from '../lib/context';
import { post } from '../lib/api';
import { navigate, shortDate } from '../lib/model';
import {
  latestProjectUpdate,
  latestProjectUpdates,
  projectHealth,
  projectReviewEvidence,
  projectEvidenceDraft,
  projectDraftEvidence,
  type ProjectReviewEvidence,
  reviewProjects,
  updateIsStale,
} from '../lib/project-updates';
import { Avatar, EmptyState, Modal, ProjectIcon } from './ui';
import { Select } from './Select';
import { MarkdownBody } from './MarkdownBody';
import { toggleDetails } from '../lib/motion';
import './projects.css';
import './project-updates.css';

export function HealthBadge({ health }: { health?: ProjectHealth }) {
  return (
    <span className={`project-health ${health || 'unknown'}`}>
      <span className="project-health-dot" aria-hidden="true" />
      {health ? projectHealth[health] : 'No update'}
    </span>
  );
}
function UpdateBody({ update, latest = true }: { update: ProjectUpdate; latest?: boolean }) {
  const { data } = useApp();
  const author = data.users.find((u) => u.id === update.authorId);
  return (
    <>
      <div className="project-update-meta">
        <HealthBadge health={update.health} />
        <span className="project-update-author">
          {update.importedFrom ? <UserRound size={14} /> : <Avatar user={author} size={20} />}
          {update.importedFrom?.authorName || author?.name || 'Former member'}
        </span>
        {update.importedFrom && (
          <span title="Original author name from the imported project file">Imported</span>
        )}
        <time dateTime={update.createdAt} title={new Date(update.createdAt).toLocaleString()}>
          {shortDate(update.createdAt.slice(0, 10))}
        </time>
        {latest && updateIsStale(update) && (
          <span className="update-stale" title="The latest update is more than 7 days old">
            Needs update
          </span>
        )}
      </div>
      <MarkdownBody>{update.body}</MarkdownBody>
    </>
  );
}
export function UpdateComposer({
  project,
  onClose,
  initialBody = '',
}: {
  project: Project;
  onClose: () => void;
  initialBody?: string;
}) {
  const { data, refresh, toast } = useApp();
  const [health, setHealth] = useState<ProjectHealth>(
    latestProjectUpdate(data.projectUpdates || [], project.id)?.health || 'on_track',
  );
  const [body, setBody] = useState(initialBody);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !body.trim()) return;
    setBusy(true);
    setError('');
    try {
      await post(`/projects/${project.id}/updates`, { health, body: body.trim() });
    } catch (error) {
      setError((error as Error).message);
      setBusy(false);
      return;
    }
    // Once saved, close even if refresh fails so retrying cannot duplicate the update.
    try {
      await refresh();
      toast('Project update posted');
    } catch {
      toast('Update saved. Refresh to see it.', 'error');
    }
    onClose();
  }
  return (
    <Modal
      title={`Update ${project.name}`}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form className="simple-form" onSubmit={submit}>
        <label className="field">
          Project health
          <Select
            className="select"
            value={health}
            disabled={busy}
            onChange={(e) => setHealth(e.target.value as ProjectHealth)}
          >
            {Object.entries(projectHealth).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </Select>
        </label>
        <label className="field">
          Update
          <textarea
            className="input project-update-input"
            autoFocus
            required
            maxLength={20000}
            disabled={busy}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="What changed? Any blockers or decisions needed? What’s next?"
          />
        </label>
        {initialBody && (
          <p className="project-update-note">
            The draft lists work shared with everyone who can access this project. Add context and
            choose the health before posting.
          </p>
        )}
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        <div className="form-actions project-update-actions">
          <span className="project-update-hint">
            Markdown supported. Visible to everyone with access to this project.
          </span>
          <button type="button" className="button ghost lg" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button className="button primary lg" disabled={busy || !body.trim()}>
            {busy ? 'Posting…' : 'Post update'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
export function ProjectUpdates({ project }: { project: Project }) {
  const { data } = useApp();
  const [compose, setCompose] = useState(false);
  const updates = (data.projectUpdates || [])
    .filter((u) => u.projectId === project.id)
    .sort(compareProjectUpdates);
  return (
    <section className="overview-section project-updates-section">
      <div className="section-heading">
        <h2>Latest update</h2>
        {updates[0] && (
          <button className="button ghost sm" onClick={() => setCompose(true)}>
            <Plus size={14} />
            Write update
          </button>
        )}
      </div>
      {updates[0] ? (
        <UpdateBody update={updates[0]} />
      ) : (
        <div className="overview-empty">
          <p>No updates yet.</p>
          <button
            className="button ghost sm"
            title="Share progress, blockers and next steps with a health status"
            onClick={() => setCompose(true)}
          >
            <Plus size={14} />
            Write update
          </button>
        </div>
      )}
      {updates.length > 1 && (
        <details className="update-history">
          <summary onClick={toggleDetails}>
            Previous updates <span className="count-badge">{updates.length - 1}</span>
          </summary>
          <div className="details-body">
            {updates.slice(1).map((u) => (
              <article key={u.id}>
                <UpdateBody update={u} latest={false} />
              </article>
            ))}
          </div>
        </details>
      )}
      {compose && <UpdateComposer project={project} onClose={() => setCompose(false)} />}
    </section>
  );
}
export function WeeklyReview() {
  const { data } = useApp();
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [compose, setCompose] = useState<{ project: Project; body: string } | null>(null);
  const updates = latestProjectUpdates(data.projectUpdates || []);
  const projects = reviewProjects(data.projects, updates);
  const needsUpdate = (p: Project) => {
    const u = updates.get(p.id);
    return !u || updateIsStale(u);
  };
  const shown = projects.filter((p) => {
    const u = updates.get(p.id);
    return (
      (filter === 'all' || (filter === 'needs_update' ? needsUpdate(p) : u?.health === filter)) &&
      `${p.name} ${p.key}`.toLowerCase().includes(query.toLowerCase())
    );
  });
  return (
    <div className="weekly-review">
      <div className="review-toolbar">
        <label className="review-search">
          <Search size={15} aria-hidden="true" />
          <input
            aria-label="Search active projects"
            placeholder="Search projects…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <Select
          aria-label="Filter project health"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          <option value="all">All health statuses</option>
          {Object.entries(projectHealth).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
          <option value="needs_update">Needs update</option>
        </Select>
        <span className="review-summary" title="Risks appear first.">
          {projects.length} active, {projects.filter(needsUpdate).length} need an update
        </span>
      </div>
      <div className="review-projects">
        {shown.map((project) => {
          const update = updates.get(project.id);
          const owner = data.users.find((u) => u.id === project.ownerId);
          const evidence = projectReviewEvidence(data, project.id);
          const parent = project.parentId
            ? data.projects.find((p) => p.id === project.parentId)
            : undefined;
          return (
            <article className="review-project" key={project.id}>
              <div className="review-project-heading">
                <button
                  className="review-project-name"
                  onClick={() => navigate('project', project.id, 'overview')}
                >
                  <span
                    className="project-tile"
                    style={{ background: `color-mix(in srgb, ${project.color} 14%, transparent)` }}
                  >
                    <ProjectIcon project={project} size={14} />
                  </span>
                  <strong>{project.name}</strong>
                  <code>{project.key}</code>
                  {parent && <small>{parent.name}</small>}
                </button>
                <span className="review-project-facts">
                  <span title="Owner">
                    <Avatar user={owner} size={20} />
                    {owner?.name || 'Unassigned'}
                  </span>
                  <span title="Target date">
                    {shortDate(project.dueDate) ||
                      (project.lifecycle === 'ongoing' ? 'Ongoing' : 'No target')}
                  </span>
                </span>
                <button
                  className="button sm"
                  aria-label={`Write an update for ${project.name}`}
                  onClick={() => setCompose({ project, body: '' })}
                >
                  <Plus size={14} />
                  Update
                </button>
              </div>
              <div className="review-project-body">
                {update ? (
                  <UpdateBody update={update} />
                ) : (
                  <div className="review-no-update">
                    <HealthBadge />
                    <span>No update yet. Add progress and next steps before the meeting.</span>
                  </div>
                )}
                <ReviewEvidence
                  project={project}
                  evidence={evidence}
                  omittedRestricted={
                    projectDraftEvidence(evidence, data, project.id).omittedRestricted
                  }
                  onDraft={() =>
                    setCompose({ project, body: projectEvidenceDraft(evidence, data, project.id) })
                  }
                />
              </div>
            </article>
          );
        })}
      </div>
      {!shown.length && (
        <EmptyState
          title={projects.length ? 'No matching projects' : 'No active projects'}
          description={
            projects.length
              ? 'Try another search or health filter.'
              : 'Projects with an Active status appear here.'
          }
        />
      )}
      {compose && (
        <UpdateComposer
          key={compose.project.id}
          project={compose.project}
          initialBody={compose.body}
          onClose={() => setCompose(null)}
        />
      )}
    </div>
  );
}

function ReviewEvidence({
  project,
  evidence,
  onDraft,
  omittedRestricted,
}: {
  project: Project;
  evidence: ProjectReviewEvidence;
  onDraft: () => void;
  omittedRestricted: boolean;
}) {
  const { openItem } = useApp();
  const itemGroup = (
    label: string,
    items: ProjectReviewEvidence['completed'],
    date: 'dueDate' | 'completedAt',
  ) => (
    <details className="review-evidence-group">
      <summary onClick={toggleDetails}>
        {label}
        <strong>{items.length}</strong>
      </summary>
      <div className="details-body">
        {items.length ? (
          <ul>
            {items.slice(0, 10).map((item) => (
              <li key={item.id}>
                <button className="review-evidence-link" onClick={() => openItem(item.id)}>
                  <code>{item.identifier}</code>
                  <span>{item.title}</span>
                  <time dateTime={item[date] || undefined}>{shortDate(item[date])}</time>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="review-evidence-empty">None recorded.</p>
        )}
        {items.length > 10 && (
          <button className="text-button" onClick={() => navigate('project', project.id)}>
            View project work, {items.length - 10} more
          </button>
        )}
      </div>
    </details>
  );
  return (
    <section className="review-evidence" aria-label={`Delivery evidence for ${project.name}`}>
      <div className="review-evidence-grid">
        <span
          className="review-evidence-since"
          title={evidence.includesSubprojects ? 'Includes subprojects' : undefined}
        >
          Since {shortDate(evidence.since)}
        </span>
        {itemGroup('Completed', evidence.completed, 'completedAt')}
        {itemGroup('Overdue', evidence.overdue, 'dueDate')}
        {itemGroup('Next 7 days', evidence.upcoming, 'dueDate')}
        <details className="review-evidence-group">
          <summary onClick={toggleDetails}>
            Dependencies<strong>{evidence.blockers.length}</strong>
          </summary>
          <div className="details-body">
            {evidence.blockers.length ? (
              <ul>
                {evidence.blockers.slice(0, 10).map(({ relation, blocker, dependent, state }) => (
                  <li key={relation.id}>
                    <button className="review-evidence-link" onClick={() => openItem(dependent.id)}>
                      <code>{dependent.identifier}</code>
                      <span>{dependent.title}</span>
                    </button>
                    <small className="review-evidence-waits">
                      Waits on{' '}
                      <button className="text-button" onClick={() => openItem(blocker.id)}>
                        {blocker.identifier}
                      </button>
                      {state === 'conflict' ? ', schedule conflict' : ''}
                    </small>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="review-evidence-empty">No unresolved dependencies.</p>
            )}
            {evidence.blockers.length > 10 && (
              <button
                className="text-button"
                onClick={() => navigate('project', project.id, 'gantt')}
              >
                View timeline, {evidence.blockers.length - 10} more
              </button>
            )}
          </div>
        </details>
        <details className="review-evidence-group">
          <summary onClick={toggleDetails}>
            Milestone slips<strong>{evidence.slippedMilestones.length}</strong>
          </summary>
          <div className="details-body">
            {evidence.slippedMilestones.length ? (
              <ul>
                {evidence.slippedMilestones.slice(0, 10).map((milestone) => (
                  <li key={milestone.id}>
                    <button
                      className="review-evidence-link"
                      onClick={() => navigate('project', milestone.projectId, 'overview')}
                    >
                      <span>{milestone.title}</span>
                      <time dateTime={milestone.dueDate || undefined}>
                        {shortDate(milestone.dueDate)}
                      </time>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="review-evidence-empty">No past-due milestones.</p>
            )}
            {evidence.slippedMilestones.length > 10 && (
              <button
                className="text-button"
                onClick={() => navigate('project', project.id, 'overview')}
              >
                View milestones, {evidence.slippedMilestones.length - 10} more
              </button>
            )}
          </div>
        </details>
        <button className="button ghost sm review-draft" onClick={onDraft}>
          Draft from evidence
        </button>
      </div>
      {omittedRestricted && (
        <p className="muted review-evidence-privacy">
          Restricted work is visible here to you but omitted from the shared update draft.
        </p>
      )}
    </section>
  );
}
