import { MentionTextarea } from './MentionTextarea';
import { Select } from './Select';
import { DateField } from './DateField';
import { useRef, useState, type FormEvent } from 'react';
import { ArrowRight, Lock, FolderTree } from 'lucide-react';
import type { Project, Visibility } from '../../shared/types';
import { patch, post } from '../lib/api';
import { useApp } from '../lib/context';
import { descendants, navigate } from '../lib/model';
import { parseIdentifier } from '../../shared/identifiers';
import { Avatar, Modal, useAutoGrow } from './ui';
import './item.css';
import './project-access.css';
const colors = ['#34775a', '#537ba6', '#9470b0', '#bb8550', '#b46e79', '#5b9193', '#657280'];
export default function ProjectForm({
  onClose,
  parentId,
  project,
}: {
  onClose: () => void;
  parentId?: string;
  project?: Project;
}) {
  const { data, refresh, toast } = useApp();
  const [name, setName] = useState(project?.name || '');
  const [key, setKey] = useState(project?.key || '');
  // Last key this form loaded or saved. A retry after a failed refresh can then restore an earlier
  // key, while an untouched key is never sent over someone else's change.
  const savedKey = useRef(project?.key);
  const [keyEdited, setKeyEdited] = useState(!!project);
  const [description, setDescription] = useState(project?.description || '');
  const [parent, setParent] = useState(project?.parentId || parentId || '');
  const [color, setColor] = useState(project?.color || colors[0]);
  const [lifecycle, setLifecycle] = useState<Project['lifecycle']>(project?.lifecycle || 'ongoing');
  const [status, setStatus] = useState<Project['status']>(project?.status || 'active');
  const [startDate, setStartDate] = useState(project?.startDate || '');
  const [dueDate, setDueDate] = useState(project?.dueDate || '');
  const [visibility, setVisibility] = useState<Visibility>(project?.visibility || 'workspace');
  const [memberIds, setMemberIds] = useState<string[]>(project?.memberIds ?? []);
  const [memberSearch, setMemberSearch] = useState('');
  const ownerId = project?.ownerId ?? data.user.id;
  const owner = data.users.find((user) => user.id === ownerId);
  const canManageAccess = ownerId === data.user.id;
  const canChangeKey = canManageAccess || data.user.role === 'admin';
  const members = data.users.filter((user) => user.id !== ownerId);
  const matchingMembers = members.filter((user) =>
    `${user.name} ${user.email}`.toLowerCase().includes(memberSearch.trim().toLowerCase()),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const formRef = useRef<HTMLFormElement>(null);
  useAutoGrow(formRef, 'textarea.project-description-input', description);
  const excluded = project ? descendants(data.projects, project.id) : new Set<string>();
  const [renamed, setRenamed] = useState<{ id: string; from: string; to: string }[] | null>(null);
  const newKey = key.trim();
  const keyChanges = !!project && !!newKey && newKey !== savedKey.current;
  const formerKeys = (project?.formerKeys ?? []).filter((former) => former !== newKey);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (saving || !name.trim()) return;
    const submitted = submittedDates();
    if (submitted.startDate && submitted.dueDate && submitted.dueDate < submitted.startDate) {
      setError('The end date must be on or after the start date.');
      return;
    }
    const examples = keyChanges
      ? data.items
          .filter((item) => item.projectId === project.id)
          .flatMap((item) => {
            const number = parseIdentifier(item.identifier)?.number;
            return number ? [{ id: item.id, from: item.identifier, number: Number(number) }] : [];
          })
          .sort((a, b) => a.number - b.number)
          .slice(0, 3)
          .map(({ id, from }) => ({ id, from, to: from.replace(/^.+(?=-)/, newKey) }))
      : [];
    // Also without examples: the project can have private items only other people see.
    if (keyChanges) setRenamed(examples);
    else void save();
  }
  function submittedDates() {
    const formData = new FormData(formRef.current!);
    return {
      startDate: String(formData.get('startDate') || ''),
      dueDate: String(formData.get('dueDate') || ''),
    };
  }
  async function save() {
    setRenamed(null);
    if (saving) return;
    const submitted = submittedDates();
    setSaving(true);
    setError('');
    try {
      const payload = {
        name: name.trim(),
        ...(key.trim() && key.trim() !== savedKey.current ? { key: key.trim().toUpperCase() } : {}),
        description,
        parentId: parent || null,
        color,
        icon: project?.icon || 'folder',
        lifecycle,
        status,
        startDate: submitted.startDate || null,
        dueDate: submitted.dueDate || null,
        visibility,
        ...(canManageAccess ? { memberIds } : {}),
      };
      const result = project
        ? await patch<Project>(`/projects/${project.id}`, payload)
        : await post<Project>('/projects', payload);
      if (project && payload.key) savedKey.current = payload.key;
      await refresh();
      onClose();
      if (!project) navigate('project', result.id);
      toast(project ? 'Project updated' : 'Project created');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save project');
    } finally {
      setSaving(false);
    }
  }
  const form = (
    <Modal
      title={project ? 'Edit project' : parentId ? 'New subproject' : 'New project'}
      onClose={onClose}
      className="project-form-dialog"
    >
      <form ref={formRef} className="project-form" onSubmit={submit}>
        <div className="project-form-body">
          <div className="project-form-identity">
            <div
              className="project-form-symbol"
              style={{ background: `${color}24`, color }}
              aria-hidden="true"
            >
              <FolderTree size={18} />
            </div>
            <input
              autoFocus
              required
              className="project-name-input"
              aria-label="Project name"
              placeholder="Project name"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (!keyEdited) {
                  const words = e.target.value
                    .toUpperCase()
                    .replace(/[^A-Z0-9 ]/g, '')
                    .trim()
                    .split(/\s+/);
                  const generated =
                    words.length > 1
                      ? words.map((w) => w[0]).join('')
                      : words[0]?.slice(0, 4) || '';
                  setKey(generated.slice(0, 10));
                }
              }}
              maxLength={160}
            />
          </div>
          <MentionTextarea
            kinds={['canvas']}
            projectId={project?.id ?? parentId}
            className="project-description-input"
            rows={3}
            aria-label="Description"
            aria-describedby="project-description-hint"
            placeholder="What is this project about?"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
          <span id="project-description-hint" className="sr-only">
            Markdown supported
          </span>
          <div className="project-form-rows">
            <div className="project-form-row">
              <span className="project-form-label" id="project-color-label">
                Color
              </span>
              <div className="project-colors" role="group" aria-labelledby="project-color-label">
                {colors.map((c) => (
                  <button
                    key={c}
                    type="button"
                    title={c}
                    aria-label={`Use ${c}`}
                    aria-pressed={c === color}
                    className={c === color ? 'selected' : ''}
                    style={{ background: c }}
                    onClick={() => setColor(c)}
                  />
                ))}
              </div>
            </div>
            <label className="project-form-row">
              <span className="project-form-label">Identifier</span>
              <input
                className="input project-key-input"
                aria-label="Identifier prefix"
                placeholder="e.g. K8S"
                required
                pattern="[A-Z][A-Z0-9]{1,9}"
                title={
                  canChangeKey
                    ? '2–10 letters or digits, starting with a letter'
                    : 'Only the owner or an admin can change the identifier'
                }
                value={key}
                disabled={!canChangeKey}
                onChange={(e) => {
                  setKeyEdited(true);
                  setKey(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''));
                }}
                maxLength={10}
                aria-describedby={formerKeys.length ? 'project-former-keys' : undefined}
              />
            </label>
            {formerKeys.length > 0 && (
              <p id="project-former-keys" className="privacy-hint">
                Previously {formerKeys.join(', ')}. Old work item identifiers still work.
              </p>
            )}
            <label className="project-form-row">
              <span className="project-form-label">Parent</span>
              <Select
                aria-label="Parent project"
                value={parent}
                onChange={(e) => setParent(e.target.value)}
              >
                <option value="">No parent</option>
                {data.projects
                  .filter((p) => !excluded.has(p.id) && p.status !== 'archived')
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </Select>
            </label>
            <fieldset className="project-form-row lifecycle-options">
              <legend className="project-form-label">Lifecycle</legend>
              <div className="segmented">
                <label
                  className={lifecycle === 'ongoing' ? 'active' : ''}
                  title="Teams, platforms, and responsibilities"
                >
                  <input
                    type="radio"
                    name="lifecycle"
                    value="ongoing"
                    checked={lifecycle === 'ongoing'}
                    onChange={() => setLifecycle('ongoing')}
                  />
                  Ongoing
                </label>
                <label
                  className={lifecycle === 'fixed' ? 'active' : ''}
                  title="Initiatives with a beginning and an end"
                >
                  <input
                    type="radio"
                    name="lifecycle"
                    value="fixed"
                    checked={lifecycle === 'fixed'}
                    onChange={() => setLifecycle('fixed')}
                  />
                  Time-bound
                </label>
              </div>
            </fieldset>
            <div className="project-form-row">
              <span className="project-form-label">Dates</span>
              <div className="project-form-dates">
                <DateField
                  name="startDate"
                  aria-label="Start date"
                  placeholder="Start date"
                  value={startDate}
                  rangeStart={startDate}
                  rangeEnd={dueDate}
                  onChange={setStartDate}
                />
                <ArrowRight className="project-form-arrow" size={13} aria-hidden="true" />
                <DateField
                  name="dueDate"
                  aria-label={lifecycle === 'ongoing' ? 'Target date' : 'End date'}
                  placeholder={lifecycle === 'ongoing' ? 'Target date' : 'End date'}
                  value={dueDate}
                  min={startDate || undefined}
                  rangeStart={startDate}
                  rangeEnd={dueDate}
                  onChange={setDueDate}
                />
              </div>
            </div>
            <label className="project-form-row">
              <span className="project-form-label">Status</span>
              <Select
                aria-label="Status"
                value={status}
                onChange={(e) => setStatus(e.target.value as Project['status'])}
              >
                <option value="active">Active</option>
                <option value="planned">Planned</option>
                <option value="completed">Completed</option>
                <option value="archived">Archived</option>
              </Select>
            </label>
            <label className="project-form-row">
              <span className="project-form-label">Visibility</span>
              <Select
                aria-label="Visibility"
                value={visibility}
                disabled={!canManageAccess}
                onChange={(e) => setVisibility(e.target.value as Visibility)}
              >
                <option value="workspace">Workspace</option>
                <option value="private">Private</option>
              </Select>
            </label>
          </div>
          <fieldset className="project-form-members">
            <legend>Members</legend>
            {canManageAccess && members.length > 0 && (
              <input
                className="input project-members-search"
                type="search"
                aria-label="Search workspace members"
                placeholder="Search workspace members…"
                value={memberSearch}
                onChange={(event) => setMemberSearch(event.target.value)}
              />
            )}
            <div className="project-members">
              <div className="project-member">
                <span className="project-member-check" aria-hidden="true" />
                <Avatar user={owner} size={20} />
                <span className="project-member-name">{owner?.name ?? 'Project owner'}</span>
                <span className="project-member-role">Owner</span>
              </div>
              {(canManageAccess
                ? matchingMembers
                : members.filter((user) => memberIds.includes(user.id))
              ).map((user) => (
                <label key={user.id} className="project-member">
                  <input
                    type="checkbox"
                    aria-label={`Include ${user.name} as a project member`}
                    checked={memberIds.includes(user.id)}
                    disabled={!canManageAccess}
                    onChange={(event) =>
                      setMemberIds((current) =>
                        event.target.checked
                          ? [...current, user.id]
                          : current.filter((id) => id !== user.id),
                      )
                    }
                  />
                  <Avatar user={user} size={20} />
                  <span className="project-member-name">{user.name}</span>
                  <span className="project-member-email">{user.email}</span>
                </label>
              ))}
              {canManageAccess && matchingMembers.length === 0 && (
                <p className="project-members-empty">
                  {members.length
                    ? 'No members match your search.'
                    : 'No other workspace members yet.'}
                </p>
              )}
            </div>
            <p className="privacy-hint" aria-live="polite">
              {visibility === 'private' && <Lock size={12} />}
              {visibility === 'private'
                ? 'Only the owner and selected members can access this project.'
                : 'Everyone in the workspace can access this project. Members identify the project team.'}
            </p>
            {!canManageAccess && (
              <p className="privacy-hint">
                Only the owner can change visibility and project members.
              </p>
            )}
            {parent && (
              <p className="privacy-hint">
                People also need access to the parent project. Private items remain private to their
                creators.
              </p>
            )}
          </fieldset>
          {error && (
            <div className="form-error" role="alert">
              {error}
            </div>
          )}
        </div>
        <footer className="modal-footer item-form-footer">
          <span className="modal-footer-note item-form-hint">
            Repositories can be connected later.
          </span>
          <button type="button" className="button ghost lg" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary lg" disabled={saving || !name.trim()}>
            {saving ? 'Saving…' : project ? 'Save changes' : 'Create project'}
          </button>
        </footer>
      </form>
    </Modal>
  );
  return (
    <>
      {form}
      {renamed && (
        <Modal
          title={`Change the identifier to ${newKey}?`}
          className="project-access-dialog"
          onClose={() => setRenamed(null)}
        >
          <div className="project-access-summary">
            {renamed.length > 0 ? (
              <>
                <p>All work items in this project get the new identifier and keep their numbers:</p>
                <ul className="project-key-examples">
                  {renamed.map((item) => (
                    <li key={item.id}>
                      <code>{item.from}</code>
                      <ArrowRight size={13} aria-label="becomes" />
                      <code>{item.to}</code>
                    </li>
                  ))}
                </ul>
                <p>
                  Old identifiers still lead to the same work items, and no other project can use{' '}
                  {savedKey.current}.
                </p>
              </>
            ) : (
              <p>
                You can’t see any work items in this project. If other people have private ones
                here, they get the new identifier and keep their numbers. Old identifiers still lead
                to the same work items.
              </p>
            )}
          </div>
          <div className="modal-footer">
            <button type="button" className="button ghost lg" onClick={() => setRenamed(null)}>
              Cancel
            </button>
            <button type="button" className="button primary lg" onClick={() => void save()}>
              Change identifier
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
