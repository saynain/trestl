import './projects.css';
import { MilestoneItems, MilestoneProgress } from './MilestoneItems';
import ActivityHeatmap from './ActivityHeatmap';
import { ProjectUpdates } from './ProjectUpdates';
import { Select } from './Select';
import { useState, type FormEvent } from 'react';
import {
  Archive,
  ArrowUpRight,
  Box,
  ExternalLink,
  Flag,
  GitBranch,
  Link2,
  LockKeyhole,
  Plus,
  Trash2,
  BookOpen,
  Pencil,
  ArrowRight,
} from 'lucide-react';
import type { Project, ResourceLink, WorkItem } from '../../shared/types';
import { useApp } from '../lib/context';
import { projectAncestors } from '../lib/navigation';
import { projectPickerSections } from '../lib/project-picker';
import { descendants, isDone, isOverdue, navigate, shortDate, statuses, today } from '../lib/model';
import { patch, post, remove } from '../lib/api';
import { Avatar, EmptyState, Modal, ProjectIcon, StatusIcon } from './ui';
import ConfluenceSearch from './ConfluenceSearch';
import GitIssueSearch from './GitIssueSearch';
import { MarkdownBody } from './MarkdownBody';
import { DateField } from './DateField';
const projectStatusLabel = (status: Project['status']) =>
  status.charAt(0).toUpperCase() + status.slice(1);

/** Every project in tree order (children under their parent), reusing the picker's ordering. */
function projectTree(projects: Project[], includeArchived: boolean) {
  // The picker leaves archived projects out; present them as active only to get their place
  // in the tree, then map back to the real records.
  const byId = new Map(projects.map((project) => [project.id, project]));
  const all = projectPickerSections(
    {
      projects: projects.map((project) =>
        project.status === 'archived' ? { ...project, status: 'active' as const } : project,
      ),
    },
    [],
    [],
  ).find((section) => section.id === 'all');
  const shown = (all?.entries ?? [])
    .map((entry) => byId.get(entry.project.id)!)
    .filter((project) => includeArchived || project.status !== 'archived');
  const visible = new Set(shown.map((project) => project.id));
  return shown.map((project) => {
    const ancestors = projectAncestors(projects, project);
    const hidden = ancestors.filter((ancestor) => !visible.has(ancestor.id));
    return {
      project,
      depth: ancestors.length - hidden.length,
      // Only spell out the path when the parent is not shown directly above.
      path: hidden.length ? ancestors.map((ancestor) => ancestor.name).join(' / ') : '',
    };
  });
}

export function ProjectProgress({ done, total }: { done: number; total: number }) {
  // Nothing to measure: a quiet dash instead of an empty bar and "0/0".
  if (!total)
    return (
      <span className="project-progress is-empty" title="No work items yet">
        –
      </span>
    );
  return (
    <span className="project-progress" title={`${done} of ${total} work items done`}>
      <span className="progress-track">
        <span style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
      </span>
      <small>
        {done}/{total}
      </small>
    </span>
  );
}

export function AllProjects() {
  const { data, createProject, editProject } = useApp();
  const [showArchived, setShowArchived] = useState(false);
  const rows = projectTree(data.projects, showArchived);
  const archived = data.projects.filter((p) => p.status === 'archived').length;
  return (
    <div className="projects-content">
      <div className="projects-toolbar">
        <span className="projects-count">
          {rows.length} {rows.length === 1 ? 'project' : 'projects'}
        </span>
        {(archived > 0 || showArchived) && (
          <button
            className="button ghost"
            aria-pressed={showArchived}
            title={`${archived} archived`}
            onClick={() => setShowArchived((value) => !value)}
          >
            <Archive size={15} />
            Include archived
          </button>
        )}
      </div>
      {rows.length > 0 && (
        <div className="projects-table" role="table" aria-label="Projects">
          <div className="projects-table-head" role="row">
            <span role="columnheader">Project</span>
            <span role="columnheader">Status</span>
            <span role="columnheader">Progress</span>
            <span role="columnheader">Target</span>
            <span role="columnheader">Owner</span>
            <span aria-hidden="true" />
          </div>
          {rows.map(({ project, depth, path }) => {
            const ids = descendants(data.projects, project.id);
            const items = data.items.filter((i) => i.projectId && ids.has(i.projectId));
            const done = items.filter(isDone).length;
            const owner = data.users.find((u) => u.id === project.ownerId);
            return (
              <div
                className={`project-table-entry${project.status === 'archived' ? ' archived' : ''}`}
                role="row"
                key={project.id}
              >
                <button
                  className="project-table-row"
                  onClick={() => navigate('project', project.id, 'overview')}
                >
                  <span
                    className="project-table-name"
                    role="cell"
                    style={{ paddingLeft: depth * 20 }}
                  >
                    <span
                      className="project-tile"
                      style={{
                        background: `color-mix(in srgb, ${project.color} 14%, transparent)`,
                      }}
                    >
                      <ProjectIcon project={project} size={14} />
                    </span>
                    <strong>{project.name}</strong>
                    {project.visibility === 'private' && (
                      <LockKeyhole size={12} className="project-lock" aria-label="Private" />
                    )}
                    <code>{project.key}</code>
                    {path && <small>{path}</small>}
                  </span>
                  <span className="project-status" role="cell">
                    <span className={`status-dot ${project.status}`} aria-hidden="true" />
                    {projectStatusLabel(project.status)}
                  </span>
                  <span role="cell">
                    <ProjectProgress done={done} total={items.length} />
                  </span>
                  <span className="project-target" role="cell">
                    {shortDate(project.dueDate) ||
                      (project.lifecycle === 'ongoing' ? 'Ongoing' : '—')}
                  </span>
                  <span
                    role="cell"
                    className="project-owner"
                    title={owner ? `Owner: ${owner.name}` : 'No owner'}
                  >
                    <Avatar user={owner} size={20} />
                  </span>
                </button>
                <button
                  className="icon-button sm project-table-edit"
                  aria-label={`Edit ${project.name}`}
                  title="Edit project"
                  onClick={() => editProject(project)}
                >
                  <Pencil size={14} />
                </button>
              </div>
            );
          })}
        </div>
      )}
      {rows.length === 0 && (
        <EmptyState
          title="No projects yet"
          description="Create a project for an initiative or an ongoing responsibility."
          action={
            <button className="button" onClick={() => createProject()}>
              <Plus size={15} />
              New project
            </button>
          }
        />
      )}
    </div>
  );
}
export function Overview({
  project,
  items,
  milestoneId,
}: {
  project: Project;
  items: WorkItem[];
  milestoneId?: string;
}) {
  const { data, refresh, toast, createProject, editProject, openItem } = useApp();
  const [milestoneOpen, setMilestoneOpen] = useState(false);
  const [selectedMilestone, setSelectedMilestone] = useState<string | null>(milestoneId ?? null);
  const [milestoneTitle, setMilestoneTitle] = useState('');
  const [milestoneDue, setMilestoneDue] = useState('');
  const [busy, setBusy] = useState(false);
  const active = items.filter((i) => !isDone(i));
  const done = items.filter((i) => i.status === 'done');
  const overdue = items.filter(isOverdue);
  const children = data.projects.filter((p) => p.parentId === project.id);
  const ids = descendants(data.projects, project.id);
  const milestones = data.milestones.filter((m) => ids.has(m.projectId));
  async function milestone(e: FormEvent) {
    e.preventDefault();
    const form = new FormData(e.currentTarget as HTMLFormElement);
    setBusy(true);
    try {
      await post('/milestones', {
        projectId: project.id,
        title: milestoneTitle,
        dueDate: String(form.get('dueDate') || '') || null,
      });
      await refresh();
      setMilestoneOpen(false);
      setMilestoneTitle('');
      setMilestoneDue('');
      toast('Milestone added');
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  const owner = data.users.find((u) => u.id === project.ownerId);
  const upcoming = active
    .filter((i) => i.dueDate)
    .sort((a, b) => a.dueDate!.localeCompare(b.dueDate!))
    .slice(0, 6);
  const related = (data.projectRelations ?? [])
    .filter((r) => r.projectId === project.id)
    .flatMap((relation) => {
      const item = data.items.find((i) => i.id === relation.itemId);
      return item ? [{ relation, item }] : [];
    });
  const openMilestone = milestones.find((m) => m.id === selectedMilestone);
  return (
    <div className="overview-content">
      {openMilestone && (
        <Modal
          title={openMilestone.title}
          onClose={() => {
            setSelectedMilestone(null);
            if (milestoneId) navigate('project', project.id, 'overview');
          }}
        >
          <MilestoneItems milestone={openMilestone} />
        </Modal>
      )}
      <header className="overview-header">
        <div className="overview-title">
          <span
            className="overview-header-icon"
            style={{ background: `color-mix(in srgb, ${project.color} 14%, transparent)` }}
          >
            <ProjectIcon project={project} size={20} />
          </span>
          <h1>{project.name}</h1>
          <button
            className="icon-button overview-edit"
            aria-label="Edit project"
            title="Edit project"
            onClick={() => editProject(project)}
          >
            <Pencil size={15} />
          </button>
        </div>
        {project.description ? (
          <MarkdownBody className="project-description">{project.description}</MarkdownBody>
        ) : (
          <button className="overview-add-description" onClick={() => editProject(project)}>
            Add a description
          </button>
        )}
        <dl className="overview-properties">
          <div>
            <dt>Status</dt>
            <dd>
              <span className={`status-dot ${project.status}`} aria-hidden="true" />
              {projectStatusLabel(project.status)}
            </dd>
          </div>
          <div>
            <dt>Lifecycle</dt>
            <dd>{project.lifecycle === 'ongoing' ? 'Ongoing' : 'Time-bound'}</dd>
          </div>
          {(project.dueDate || project.lifecycle !== 'ongoing') && (
            <div>
              <dt>Target date</dt>
              <dd
                className={project.dueDate ? '' : 'empty'}
                title={
                  project.lifecycle === 'fixed' && project.startDate
                    ? `${shortDate(project.startDate)} → ${shortDate(project.dueDate) || 'no target'}`
                    : undefined
                }
              >
                {shortDate(project.dueDate) || 'None'}
              </dd>
            </div>
          )}
          <div>
            <dt>Owner</dt>
            <dd className={owner ? '' : 'empty'}>
              {owner && <Avatar user={owner} size={20} />}
              {owner?.name || 'Unassigned'}
            </dd>
          </div>
          <div>
            <dt>Progress</dt>
            <dd>
              <ProjectProgress done={done.length} total={items.length} />
            </dd>
          </div>
          <div>
            <dt>Visibility</dt>
            <dd>
              {project.visibility === 'private' ? <LockKeyhole size={14} /> : <Box size={14} />}
              {project.visibility === 'private' ? 'Private' : 'Workspace'}
            </dd>
          </div>
        </dl>
      </header>
      <div className="overview-main">
        <ProjectUpdates key={project.id} project={project} />
        <section className="overview-section" aria-labelledby="overview-work-heading">
          <div className="section-heading">
            <h2 id="overview-work-heading">Work</h2>
            <button className="button ghost sm" onClick={() => navigate('project', project.id)}>
              View work
              <ArrowRight size={14} />
            </button>
          </div>
          {items.length === 0 && (
            <div className="overview-empty">
              <p>No work items yet.</p>
            </div>
          )}
          {items.length > 0 && (
            <div className="work-summary">
              <div>
                <strong className={active.length ? '' : 'zero'}>{active.length}</strong>
                <span>Active</span>
              </div>
              <div>
                <strong className={overdue.length ? 'overdue' : 'zero'}>{overdue.length}</strong>
                <span>Overdue</span>
              </div>
              <div>
                <strong className={done.length ? '' : 'zero'}>{done.length}</strong>
                <span>Completed</span>
              </div>
            </div>
          )}
          {items.length > 0 && (
            <>
              <div className="status-distribution">
                {statuses
                  .filter((s) => s.id !== 'canceled')
                  .map((s) => {
                    const count = items.filter((i) => i.status === s.id).length;
                    return (
                      count > 0 && (
                        <span
                          key={s.id}
                          className={`status-segment ${s.id}`}
                          style={{ flex: count }}
                          title={`${count} ${s.name.toLowerCase()}`}
                        />
                      )
                    );
                  })}
              </div>
              <div className="distribution-legend">
                {statuses.map((s) => {
                  const count = items.filter((i) => i.status === s.id).length;
                  return (
                    count > 0 && (
                      <span key={s.id}>
                        <StatusIcon status={s.id} />
                        {s.name}
                        <b>{count}</b>
                      </span>
                    )
                  );
                })}
              </div>
            </>
          )}
        </section>
        <section className="overview-section" aria-labelledby="overview-milestones-heading">
          <div className="section-heading">
            <h2 id="overview-milestones-heading">
              Milestones
              {milestones.length > 0 && <span className="count-badge">{milestones.length}</span>}
            </h2>
            {milestones.length > 0 && (
              <button className="button ghost sm" onClick={() => setMilestoneOpen(true)}>
                <Plus size={14} />
                Add milestone
              </button>
            )}
          </div>
          {milestones.length > 0 ? (
            <ul className="overview-rows">
              {milestones.map((m) => (
                <li className="milestone-row" key={m.id}>
                  <button
                    className="milestone-toggle"
                    title={m.completed ? 'Mark incomplete' : 'Complete milestone'}
                    aria-label={`${m.completed ? 'Mark incomplete' : 'Complete'}: ${m.title}`}
                    aria-pressed={m.completed}
                    onClick={async () => {
                      try {
                        await patch(`/milestones/${m.id}`, { completed: !m.completed });
                        await refresh();
                      } catch (e) {
                        toast((e as Error).message, 'error');
                      }
                    }}
                  >
                    <Flag size={14} fill={m.completed ? 'currentColor' : 'none'} />
                  </button>
                  <button
                    className={`milestone-title-button ${m.completed ? 'completed-title' : ''}`}
                    onClick={() => setSelectedMilestone(m.id)}
                  >
                    {m.title}
                  </button>
                  <MilestoneProgress milestone={m} />
                  <time
                    className={`overview-date${
                      !m.completed && m.dueDate && m.dueDate < today() ? ' overdue' : ''
                    }${m.dueDate ? '' : ' empty'}`}
                  >
                    {shortDate(m.dueDate) || 'No date'}
                  </time>
                  <button
                    className="icon-button sm row-action"
                    aria-label={`Delete milestone ${m.title}`}
                    title="Delete milestone"
                    onClick={async () => {
                      try {
                        await remove(`/milestones/${m.id}`);
                        await refresh();
                      } catch (e) {
                        toast((e as Error).message, 'error');
                      }
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="overview-empty">
              <p>No milestones yet.</p>
              <button className="button ghost sm" onClick={() => setMilestoneOpen(true)}>
                <Plus size={14} />
                Add milestone
              </button>
            </div>
          )}
        </section>
        <div className="overview-activity">
          <ActivityHeatmap key={project.id} projectId={project.id} />
        </div>
      </div>
      <aside className="overview-aside">
        {related.length > 0 && (
          <section aria-labelledby="overview-related-heading">
            <h3 id="overview-related-heading">
              Related work items <span className="count-badge">{related.length}</span>
            </h3>
            <ul className="overview-rows">
              {related.map(({ relation, item }) => (
                <li key={relation.id}>
                  <button className="upcoming-item" onClick={() => openItem(item.id)}>
                    <StatusIcon status={item.status} />
                    <span className="upcoming-title">{item.title}</span>
                    <code>{item.identifier}</code>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        <section aria-labelledby="overview-upcoming-heading">
          <h3 id="overview-upcoming-heading">Coming up</h3>
          {upcoming.length > 0 ? (
            <ul className="overview-rows">
              {upcoming.map((item) => (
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
          ) : (
            <p className="overview-aside-empty">No due dates ahead.</p>
          )}
        </section>
        <section aria-labelledby="overview-subprojects-heading">
          <h3 id="overview-subprojects-heading">
            Subprojects
            {children.length > 0 && <span className="count-badge">{children.length}</span>}
            <button
              className="icon-button sm"
              aria-label="Add subproject"
              title="Add subproject"
              onClick={() => createProject(project.id)}
            >
              <Plus size={14} />
            </button>
          </h3>
          {children.length > 0 ? (
            <ul className="overview-rows">
              {children.map((child) => {
                const childIds = descendants(data.projects, child.id);
                const childItems = data.items.filter(
                  (i) => i.projectId && childIds.has(i.projectId),
                );
                return (
                  <li key={child.id}>
                    <button
                      className="subproject-row"
                      title={`${childItems.filter((i) => !isDone(i)).length} active items`}
                      onClick={() => navigate('project', child.id, 'overview')}
                    >
                      <span
                        className="project-tile small"
                        style={{
                          background: `color-mix(in srgb, ${child.color} 14%, transparent)`,
                        }}
                      >
                        <ProjectIcon project={child} size={12} />
                      </span>
                      <span className="upcoming-title">{child.name}</span>
                      <ProjectProgress
                        done={childItems.filter(isDone).length}
                        total={childItems.length}
                      />
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="overview-aside-empty">None yet.</p>
          )}
        </section>
      </aside>
      {milestoneOpen && (
        <Modal title="Add milestone" onClose={() => setMilestoneOpen(false)}>
          <form className="simple-form" onSubmit={milestone}>
            <label className="field">
              Milestone name
              <input
                className="input"
                autoFocus
                required
                value={milestoneTitle}
                onChange={(e) => setMilestoneTitle(e.target.value)}
                placeholder="e.g. Ready for production"
              />
            </label>
            <label className="field">
              Target date
              <DateField
                variant="field"
                name="dueDate"
                value={milestoneDue}
                onChange={setMilestoneDue}
                placeholder="No target date"
                aria-label="Target date"
              />
            </label>
            <div className="form-actions">
              <button type="button" className="button lg" onClick={() => setMilestoneOpen(false)}>
                Cancel
              </button>
              <button disabled={busy} className="button primary lg">
                Add milestone
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
export function Resources({ project }: { project: Project }) {
  const { data, refresh, toast } = useApp();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const [kind, setKind] = useState<ResourceLink['kind']>('confluence');
  const [confluenceOpen, setConfluenceOpen] = useState(false);
  const [gitIssueOpen, setGitIssueOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const links = data.links.filter((l) => l.projectId === project.id && !l.itemId);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await post('/links', { title, url, kind, projectId: project.id, itemId: null });
      await refresh();
      setOpen(false);
      setTitle('');
      setUrl('');
      toast('Resource linked');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const kindLabel = (kind: ResourceLink['kind']) =>
    kind === 'confluence' ? 'Confluence' : kind === 'repository' ? 'Repository' : 'Link';
  const hostname = (value: string) => {
    try {
      return new URL(value).hostname;
    } catch {
      return value;
    }
  };
  return (
    <div className="resources-content">
      <div className="resources-toolbar">
        <h2 title="Keep documentation in Confluence and code in your repositories. Bring the links together here.">
          Resources {links.length > 0 && <span className="count-badge">{links.length}</span>}
        </h2>
        <div className="resource-actions">
          <button
            className="button ghost"
            aria-label="Find Git issue"
            title="Find Git issue"
            onClick={() => setGitIssueOpen(true)}
          >
            <GitBranch size={15} />
            <span>Find Git issue</span>
          </button>
          <button
            className="button ghost"
            aria-label="Find in Confluence"
            title="Find in Confluence"
            onClick={() => setConfluenceOpen(true)}
          >
            <BookOpen size={15} />
            <span>Find in Confluence</span>
          </button>
          <button className="button primary" onClick={() => setOpen(true)}>
            <Plus size={15} />
            Link resource
          </button>
        </div>
      </div>
      {links.length > 0 ? (
        <ul className="resource-list">
          {links.map((link) => (
            <li className="resource-row" key={link.id}>
              <span className={`resource-icon ${link.kind}`} aria-hidden="true">
                {link.kind === 'confluence' ? (
                  <BookOpen size={16} />
                ) : link.kind === 'repository' ? (
                  <GitBranch size={16} />
                ) : (
                  <Link2 size={16} />
                )}
              </span>
              <a href={link.url} target="_blank" rel="noreferrer" title={link.url}>
                <strong>{link.title}</strong>
                <small>{hostname(link.url)}</small>
              </a>
              <span className="resource-kind">{kindLabel(link.kind)}</span>
              <a
                className="icon-button sm row-action"
                href={link.url}
                target="_blank"
                rel="noreferrer"
                aria-label={`Open ${link.title}`}
                title="Open in a new tab"
              >
                <ExternalLink size={14} />
              </a>
              <button
                className="icon-button sm row-action"
                aria-label={`Remove ${link.title}`}
                title="Remove link"
                onClick={async () => {
                  try {
                    await remove(`/links/${link.id}`);
                    await refresh();
                    toast('Resource removed');
                  } catch (e) {
                    toast((e as Error).message, 'error');
                  }
                }}
              >
                <Trash2 size={14} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          title="No resources linked"
          description="Link a Confluence page, repository, runbook or anything else the team needs."
        />
      )}
      <p className="resource-sync-note">
        <GitBranch size={14} aria-hidden="true" />
        <span>Import repository issues into this project with a saved Git connection.</span>
        <button
          className="text-button"
          onClick={() => navigate('settings', undefined, 'integrations')}
        >
          Manage integrations
          <ArrowUpRight size={13} />
        </button>
      </p>
      {gitIssueOpen && (
        <GitIssueSearch projectId={project.id} onClose={() => setGitIssueOpen(false)} />
      )}
      {confluenceOpen && (
        <ConfluenceSearch projectId={project.id} onClose={() => setConfluenceOpen(false)} />
      )}
      {open && (
        <Modal title="Link a resource" onClose={() => setOpen(false)}>
          <form onSubmit={submit} className="simple-form">
            <label className="field">
              Type
              <Select
                className="select"
                value={kind}
                onChange={(e) => setKind(e.target.value as ResourceLink['kind'])}
              >
                <option value="confluence">Confluence page</option>
                <option value="repository">Repository</option>
                <option value="link">Other link</option>
              </Select>
            </label>
            <label className="field">
              Title
              <input
                className="input"
                required
                autoFocus
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Platform architecture"
              />
            </label>
            <label className="field">
              URL
              <input
                className="input"
                type="url"
                required
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://…"
              />
            </label>
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <div className="form-actions">
              <button className="button lg" type="button" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button disabled={busy} className="button primary lg">
                Link resource
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
