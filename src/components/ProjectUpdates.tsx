import { compareProjectUpdates } from '../../shared/project-updates';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { ChevronRight, FilePen, ListFilter, Plus, Search, UserRound } from 'lucide-react';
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
import { OverviewText } from './OverviewText';
import { Disclosure } from './Disclosure';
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
function UpdateBody({
  update,
  latest = true,
  preview = false,
  knownAuthorId,
}: {
  update: ProjectUpdate;
  latest?: boolean;
  preview?: boolean;
  /** Someone already named on screen (the owner in a review row): their name is not repeated. */
  knownAuthorId?: string;
}) {
  const { data } = useApp();
  const author = data.users.find((u) => u.id === update.authorId);
  const showAuthor = update.importedFrom || !knownAuthorId || update.authorId !== knownAuthorId;
  return (
    <>
      <div className="project-update-meta">
        <HealthBadge health={update.health} />
        {showAuthor && (
          <span className="project-update-author">
            {update.importedFrom ? <UserRound size={14} /> : <Avatar user={author} size={20} />}
            {update.importedFrom?.authorName || author?.name || 'Former member'}
          </span>
        )}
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
      {preview ? (
        <OverviewText kind="update">{update.body}</OverviewText>
      ) : (
        <MarkdownBody>{update.body}</MarkdownBody>
      )}
    </>
  );
}
function UpdateComposer({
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
            Drafted from work everyone on this project can see. Add context and set the health
            before posting.
          </p>
        )}
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        <div className="form-actions project-update-actions">
          <span
            className="project-update-hint"
            title="Visible to everyone with access to this project"
          >
            Markdown supported
          </span>
          <button type="button" className="button lg" disabled={busy} onClick={onClose}>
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
    <section className="project-updates-section" aria-label="Project updates">
      {updates.length ? (
        <div className="section-heading">
          <h2>Latest update</h2>
          <button className="button ghost sm" onClick={() => setCompose(true)}>
            <FilePen size={14} /> Write update
          </button>
        </div>
      ) : (
        <button className="overview-write-first" onClick={() => setCompose(true)}>
          <FilePen size={15} /> Write first update
        </button>
      )}
      {updates[0] && (
        <article className="overview-latest">
          <UpdateBody key={updates[0].id} update={updates[0]} preview />
        </article>
      )}
      {updates.length > 1 && (
        <details className="update-history">
          <summary onClick={toggleDetails}>
            <ChevronRight size={14} aria-hidden="true" />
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
    <div className="weekly-review page-column is-mid">
      <div className="column-toolbar review-toolbar">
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
          className="toolbar"
          searchable={false}
          icon={<ListFilter size={15} />}
          aria-label="Filter project health"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          <option value="all">Any health</option>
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
                  <span title={`Owner: ${owner?.name || 'Unassigned'}`}>
                    <Avatar user={owner} size={20} />
                    <span className="review-owner-name">{owner?.name || 'Unassigned'}</span>
                  </span>
                  <span title="Target date">
                    {shortDate(project.dueDate) ||
                      (project.lifecycle === 'ongoing' ? 'Ongoing' : 'No target')}
                  </span>
                </span>
                <span className="review-project-actions">
                  <button
                    className="button ghost sm review-draft"
                    title="Draft an update from the evidence below"
                    aria-label={`Draft an update for ${project.name} from evidence`}
                    onClick={() =>
                      setCompose({
                        project,
                        body: projectEvidenceDraft(evidence, data, project.id),
                      })
                    }
                  >
                    <FilePen size={14} />
                    <span>Draft</span>
                  </button>
                  <button
                    className={`button sm ${needsUpdate(project) ? 'primary' : 'ghost'}`}
                    aria-label={`Write an update for ${project.name}`}
                    onClick={() => setCompose({ project, body: '' })}
                  >
                    <Plus size={14} />
                    Update
                  </button>
                </span>
              </div>
              <div className="review-project-body">
                {update ? (
                  <UpdateBody update={update} knownAuthorId={project.ownerId} />
                ) : (
                  <div className="review-no-update">
                    <HealthBadge />
                  </div>
                )}
                <ReviewEvidence
                  project={project}
                  evidence={evidence}
                  omittedRestricted={
                    projectDraftEvidence(evidence, data, project.id).omittedRestricted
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

type EvidenceGroup = 'completed' | 'overdue' | 'upcoming' | 'blockers' | 'slips';

/**
 * A quiet stat line ("Since 1 Dec  Completed 3  Overdue 1 …"). Each count is a disclosure
 * button; open groups list their work under the line in a fixed order, so the line itself
 * never moves. Zero counts are faint and inert.
 */
function ReviewEvidence({
  project,
  evidence,
  omittedRestricted,
}: {
  project: Project;
  evidence: ProjectReviewEvidence;
  omittedRestricted: boolean;
}) {
  const { openItem } = useApp();
  const uid = useId();
  const [open, setOpen] = useState<EvidenceGroup[]>([]);
  const toggle = (group: EvidenceGroup) =>
    setOpen((current) =>
      current.includes(group) ? current.filter((g) => g !== group) : [...current, group],
    );
  const itemList = (items: ProjectReviewEvidence['completed'], date: 'dueDate' | 'completedAt') => (
    <>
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
      {items.length > 10 && (
        <button className="text-button" onClick={() => navigate('project', project.id)}>
          View project work, {items.length - 10} more
        </button>
      )}
    </>
  );
  const groups: {
    id: EvidenceGroup;
    label: string;
    count: number;
    tone?: 'danger' | 'warning';
    body: () => ReactNode;
  }[] = [
    {
      id: 'completed',
      label: 'Completed',
      count: evidence.completed.length,
      body: () => itemList(evidence.completed, 'completedAt'),
    },
    {
      id: 'overdue',
      label: 'Overdue',
      count: evidence.overdue.length,
      tone: 'danger',
      body: () => itemList(evidence.overdue, 'dueDate'),
    },
    {
      id: 'upcoming',
      label: 'Next 7 days',
      count: evidence.upcoming.length,
      body: () => itemList(evidence.upcoming, 'dueDate'),
    },
    {
      id: 'blockers',
      label: 'Dependencies',
      count: evidence.blockers.length,
      body: () => (
        <>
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
          {evidence.blockers.length > 10 && (
            <button
              className="text-button"
              onClick={() => navigate('project', project.id, 'gantt')}
            >
              View timeline, {evidence.blockers.length - 10} more
            </button>
          )}
        </>
      ),
    },
    {
      id: 'slips',
      label: 'Milestone slips',
      count: evidence.slippedMilestones.length,
      tone: 'warning',
      body: () => (
        <>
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
          {evidence.slippedMilestones.length > 10 && (
            <button
              className="text-button"
              onClick={() => navigate('project', project.id, 'overview')}
            >
              View milestones, {evidence.slippedMilestones.length - 10} more
            </button>
          )}
        </>
      ),
    },
  ];
  return (
    <section className="review-evidence" aria-label={`Delivery evidence for ${project.name}`}>
      <div className="review-evidence-line">
        <span
          className="review-evidence-since"
          title={evidence.includesSubprojects ? 'Includes subprojects' : undefined}
        >
          Since {shortDate(evidence.since)}
        </span>
        {groups.map((group) => (
          <button
            key={group.id}
            type="button"
            className={`review-evidence-stat ${group.count ? (group.tone ?? '') : 'is-zero'}`}
            aria-expanded={open.includes(group.id)}
            aria-controls={`${uid}-${group.id}`}
            disabled={!group.count}
            onClick={() => toggle(group.id)}
          >
            {group.label}
            <strong>{group.count}</strong>
          </button>
        ))}
      </div>
      {groups.map((group) => (
        <Disclosure key={group.id} open={open.includes(group.id)}>
          <div className="review-evidence-group" id={`${uid}-${group.id}`}>
            <h4>{group.label}</h4>
            {group.body()}
          </div>
        </Disclosure>
      ))}
      {omittedRestricted && (
        <p className="muted review-evidence-privacy">
          Restricted work is visible here to you but omitted from the shared update draft.
        </p>
      )}
    </section>
  );
}
