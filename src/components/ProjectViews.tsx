import { ProjectRepositories } from './ProjectRepositories';
import './projects.css';
import { MilestoneItems, MilestoneProgress } from './MilestoneItems';
import ActivityHeatmap from './ActivityHeatmap';
import { ProjectLandscape } from './ProjectLandscape';
import { OverviewOutcomes } from './OverviewOutcomes';
import { HealthBadge, ProjectUpdates } from './ProjectUpdates';
import { latestProjectUpdates } from '../lib/project-updates';
import './overview.css';
import { toggleDetails } from '../lib/motion';
import { Select } from './Select';
import { useState, type CSSProperties, type FormEvent } from 'react';
import {
  Archive,
  ChevronRight,
  ArrowUpRight,
  ExternalLink,
  Flag,
  GitBranch,
  Link2,
  LockKeyhole,
  Plus,
  Trash2,
  BookOpen,
  Pencil,
  CalendarDays,
  Check,
  Infinity as InfinityIcon,
  Users,
} from 'lucide-react';
import type { Milestone, Project, ResourceLink, WorkItem } from '../../shared/types';
import { useApp } from '../lib/context';
import { projectAncestors } from '../lib/navigation';
import { projectPickerSections } from '../lib/project-picker';
import { descendants, isDone, navigate, shortDate, today } from '../lib/model';
import { patch, post, remove } from '../lib/api';
import { Avatar, EmptyState, Modal, ProjectIcon, StatusIcon } from './ui';
import ConfluenceSearch from './ConfluenceSearch';
import GitIssueSearch from './GitIssueSearch';
import { OverviewText } from './OverviewText';
import { DateField } from './DateField';
import { OverviewWork } from './OverviewWork';
import { orderMilestones, overviewDate, overviewWork } from '../lib/project-overview';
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

function ProjectProgress({ done, total }: { done: number; total: number }) {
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
    <div className="projects-content page-column is-wide">
      <div className="column-toolbar">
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
  const { data, createItem, createProject, editProject, openItem } = useApp();
  const owner = data.users.find((u) => u.id === project.ownerId);
  const members = data.users.filter(
    (u) => u.id !== project.ownerId && project.memberIds?.includes(u.id),
  );
  const parent = data.projects.find((p) => p.id === project.parentId);
  const children = data.projects.filter((p) => p.parentId === project.id);
  const latest = latestProjectUpdates(data.projectUpdates ?? []);
  const related = (data.projectRelations ?? [])
    .filter((r) => r.projectId === project.id)
    .flatMap((relation) => {
      const item = data.items.find((i) => i.id === relation.itemId);
      return item ? [item] : [];
    });
  const resources = data.links.filter((link) => link.projectId === project.id && !link.itemId);
  const work = overviewWork(items, data);
  const ongoing = project.lifecycle === 'ongoing';
  const empty = !items.length && !project.roadmap?.features.length && !latest.has(project.id);
  return (
    <div
      className="overview-content page-column is-mid"
      style={{ '--project-ink': project.color } as CSSProperties}
    >
      <header className="project-cover">
        <ProjectLandscape projectKey={project.key} />
        <div className="project-intro">
          <div className="project-kicker">
            <ProjectIcon project={project} size={18} />
            <code>{project.key}</code>
            <span className="project-status">
              <span className={`status-dot ${project.status}`} aria-hidden="true" />
              {projectStatusLabel(project.status)}
            </span>
          </div>
          <h1>{project.name}</h1>
          {project.description ? (
            <OverviewText kind="description">{project.description}</OverviewText>
          ) : (
            <button className="text-button" onClick={() => editProject(project)}>
              Add a description
            </button>
          )}
        </div>
      </header>
      <div className="project-facts">
        <div className="project-info">
          <span title="Project owner">
            <Avatar user={owner} size={22} />
            <span className="sr-only">Owner </span>
            {owner?.name || 'Unassigned'}
          </span>
          {parent && (
            <button
              onClick={() => navigate('project', parent.id, 'overview')}
              title="Parent project"
            >
              <ProjectIcon project={parent} size={15} />
              {parent.name}
            </button>
          )}
          <span>
            {ongoing ? <InfinityIcon size={16} /> : <CalendarDays size={15} />}
            {ongoing ? 'Ongoing' : !project.startDate && !project.dueDate ? 'Time-bound' : ''}
            {project.startDate && (
              <time dateTime={project.startDate}>
                {ongoing ? 'since ' : !project.dueDate ? 'From ' : ''}
                {overviewDate(project.startDate)}
              </time>
            )}
            {project.dueDate && (
              <time dateTime={project.dueDate}>
                {project.startDate ? '– ' : 'Target '}
                {overviewDate(project.dueDate)}
              </time>
            )}
          </span>
          <span>
            {project.visibility === 'private' ? (
              <>
                <LockKeyhole size={14} />
                Private
              </>
            ) : (
              <>
                <Users size={15} />
                Workspace
              </>
            )}
          </span>
        </div>
        <div className="overview-actions">
          <button
            className="button ghost"
            title="Edit project"
            aria-label="Edit project"
            onClick={() => editProject(project)}
          >
            <Pencil size={14} />
            <span>Edit project</span>
          </button>
          {!empty && (
            <button className="button primary" onClick={() => createItem(project.id)}>
              <Plus size={15} /> New item
            </button>
          )}
        </div>
      </div>
      <div className="overview-columns">
        <div className="overview-main">
          {empty && (
            <section className="overview-kickoff">
              <h2>Get started</h2>
              <p>Add the first work item or set priorities on the roadmap.</p>
              <div className="overview-actions">
                <button className="button primary" onClick={() => createItem(project.id)}>
                  <Plus /> New item
                </button>
                <button
                  className="button"
                  onClick={() => navigate('project', project.id, 'roadmap')}
                >
                  Open roadmap <ArrowUpRight />
                </button>
              </div>
            </section>
          )}
          <ProjectUpdates project={project} />
          <OverviewOutcomes project={project} work={work} />
          <OverviewMilestones project={project} milestoneId={milestoneId} />
        </div>
        <aside className="overview-aside">
          {!empty && <OverviewWork project={project} work={work} />}
          <section aria-label="Subprojects">
            <div className="section-heading">
              <h2>Subprojects</h2>
              {children.length > 0 && (
                <button
                  className="icon-button sm"
                  aria-label="Add subproject"
                  title="Add subproject"
                  onClick={() => createProject(project.id)}
                >
                  <Plus size={15} />
                </button>
              )}
            </div>
            {children.length > 0 ? (
              <ul className="overview-rows">
                {children.map((child) => {
                  const update = latest.get(child.id);
                  return (
                    <li key={child.id}>
                      <button
                        className="subproject-row"
                        onClick={() => navigate('project', child.id, 'overview')}
                      >
                        <span
                          className="project-tile"
                          style={{
                            background: `color-mix(in srgb, ${child.color} 14%, transparent)`,
                          }}
                        >
                          <ProjectIcon project={child} size={15} />
                        </span>
                        <span className="upcoming-title" title={child.name}>
                          {child.name}
                        </span>
                        {update && child.status === 'active' ? (
                          <span
                            title={'Last update ' + overviewDate(update.createdAt.slice(0, 10))}
                          >
                            <HealthBadge health={update.health} />
                          </span>
                        ) : (
                          <span className="project-status">
                            <span className={`status-dot ${child.status}`} />
                            {projectStatusLabel(child.status)}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <button
                className="button ghost sm overview-inline-action"
                onClick={() => createProject(project.id)}
              >
                <Plus /> Add subproject
              </button>
            )}
          </section>
          {members.length > 0 && (
            <section>
              <div className="section-heading">
                <h2>Team</h2>
              </div>
              <ul className="overview-rows project-team">
                {[...(owner ? [owner] : []), ...members].map((member) => (
                  <li key={member.id}>
                    <Avatar user={member} size={22} />
                    {member.name}
                    {member.id === project.ownerId && <small>Owner</small>}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {related.length > 0 && (
            <section>
              <div className="section-heading">
                <h2>Related work</h2>
              </div>
              <ul className="overview-rows">
                {related.map((item) => (
                  <li key={item.id}>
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
          {resources.length > 0 && (
            <section>
              <div className="section-heading">
                <h2>Resources</h2>
                <button
                  className="button ghost sm"
                  onClick={() => navigate('project', project.id, 'resources')}
                >
                  View all <ArrowUpRight />
                </button>
              </div>
              {resources.slice(0, 4).map((link) => (
                <a
                  className="upcoming-item"
                  key={link.id}
                  href={link.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  {link.kind === 'repository' ? (
                    <GitBranch size={15} />
                  ) : link.kind === 'confluence' ? (
                    <BookOpen size={15} />
                  ) : (
                    <Link2 size={15} />
                  )}
                  <span className="upcoming-title">{link.title}</span>
                  <ExternalLink size={13} />
                </a>
              ))}
            </section>
          )}
        </aside>
      </div>
      <details className="overview-activity">
        <summary onClick={toggleDetails}>
          <ChevronRight size={15} /> Project activity
        </summary>
        <div className="details-body">
          <ActivityHeatmap projectId={project.id} />
        </div>
      </details>
    </div>
  );
}

function OverviewMilestones({ project, milestoneId }: { project: Project; milestoneId?: string }) {
  const { data, refresh, toast } = useApp();
  const [deleting, setDeleting] = useState<Milestone | null>(null);
  const [milestoneOpen, setMilestoneOpen] = useState(false);
  const [selectedMilestone, setSelectedMilestone] = useState<string | null>(milestoneId ?? null);
  const [milestoneTitle, setMilestoneTitle] = useState('');
  const [milestoneDue, setMilestoneDue] = useState('');
  const [busy, setBusy] = useState(false);
  const ids = descendants(data.projects, project.id);
  const milestones = data.milestones.filter((m) => ids.has(m.projectId)).sort(orderMilestones);
  const date = today();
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
  async function deleteMilestone() {
    if (!deleting || busy) return;
    setBusy(true);
    try {
      await remove(`/milestones/${deleting.id}`);
      setDeleting(null);
      await refresh();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  const openMilestone = milestones.find((m) => m.id === selectedMilestone);
  return (
    <section
      className="overview-section overview-milestones"
      aria-labelledby="overview-milestones-heading"
    >
      <div className="section-heading">
        <h2 id="overview-milestones-heading">Milestones</h2>
        {milestones.length > 0 && (
          <button className="button ghost sm" onClick={() => setMilestoneOpen(true)}>
            <Plus size={14} /> Add milestone
          </button>
        )}
      </div>
      {!milestones.length && (
        <button
          className="button ghost sm overview-inline-action"
          onClick={() => setMilestoneOpen(true)}
        >
          <Plus /> Add milestone
        </button>
      )}
      {milestones.length > 0 && (
        <ul className="overview-rows">
          {milestones.map((m) => {
            const child =
              m.projectId !== project.id && data.projects.find((p) => p.id === m.projectId);
            const overdue = !m.completed && m.dueDate && m.dueDate < date;
            return (
              <li className={`milestone-row${overdue ? ' late' : ''}`} key={m.id}>
                <button
                  className="milestone-toggle"
                  title={m.completed ? 'Mark incomplete' : 'Complete milestone'}
                  aria-label={`${m.completed ? 'Mark incomplete' : 'Complete'}: ${m.title}`}
                  aria-pressed={m.completed}
                  onClick={async () => {
                    try {
                      await patch(`/milestones/${m.id}`, {
                        completed: !m.completed,
                        expectedRevision: m.revision ?? 0,
                      });
                      await refresh();
                    } catch (e) {
                      toast((e as Error).message, 'error');
                      await refresh().catch(() => {});
                    }
                  }}
                >
                  {m.completed ? <Check size={15} /> : <Flag size={14} />}
                </button>
                <button
                  className={`milestone-title-button ${m.completed ? 'completed-title' : ''}`}
                  onClick={() => setSelectedMilestone(m.id)}
                >
                  <span>{m.title}</span>
                  {child && <small>{child.name}</small>}
                </button>
                <MilestoneProgress milestone={m} />
                <span
                  className={`overview-date${overdue ? ' overdue' : ''}${m.dueDate ? '' : ' empty'}`}
                >
                  {overdue && 'Overdue · '}
                  {m.dueDate ? overviewDate(m.dueDate, date) : 'No date'}
                </span>
                <button
                  className="icon-button sm row-action"
                  aria-label={`Delete milestone ${m.title}`}
                  title="Delete milestone"
                  onClick={() => setDeleting(m)}
                >
                  <Trash2 size={14} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {deleting && (
        <Modal title="Delete milestone?" onClose={() => setDeleting(null)}>
          <div className="simple-form">
            <p>
              This removes <strong>{deleting.title}</strong>. Linked work items will stay in their
              project.
            </p>
            <div className="form-actions">
              <button className="button" onClick={() => setDeleting(null)}>
                Cancel
              </button>
              <button className="button danger" disabled={busy} onClick={deleteMilestone}>
                Delete milestone
              </button>
            </div>
          </div>
        </Modal>
      )}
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
    </section>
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
    <div className="resources-content page-column">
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
          title="No resource links yet"
          description="Link a Confluence page, repository, runbook or anything else the team needs."
        />
      )}
      <ProjectRepositories key={project.id} projectId={project.id} />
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
