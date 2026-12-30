import { useRepositories } from '../lib/repositories';
import { providerNames } from '../../shared/git';
import { assigneeOptions } from '../lib/assignees';
import { ImageMarkdownTextarea } from './ImageMarkdownTextarea';
import { Select } from './Select';
import { DateField } from './DateField';
import { formatShortcut } from '../lib/shortcuts';
import { useShortcuts, activateItemControl } from '../lib/keyboard';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ChevronRight, UserRound } from 'lucide-react';
import type { ItemType, Priority, Status, Visibility, WorkItem } from '../../shared/types';
import { ApiError, api } from '../lib/api';
import {
  clearDraft,
  draftKey,
  isRetryIntent,
  readDraft,
  retryIntent,
  saveDraft,
} from '../lib/drafts';
import { useApp } from '../lib/context';
import { defaultItemVisibility, itemAccessMembers, sharedLabel } from '../lib/project-access';
import { priorities, statuses, types } from '../lib/model';
import { Modal, useAutoGrow } from './ui';
import './item.css';

interface CreationDraft {
  title: string;
  description: string;
  project: string;
  itemStatus: Status;
  priority: Priority;
  type: ItemType;
  assigneeId: string;
  startDate: string;
  dueDate: string;
  followUpDate: string;
  visibility: Visibility;
  /** Set once someone picks a visibility; otherwise it follows the project. */
  visibilityChosen?: boolean;
}
const isCreationDraft = (value: unknown): value is CreationDraft => {
  if (!value || typeof value !== 'object') return false;
  const draft = value as Record<string, unknown>;
  return (
    ['title', 'description', 'project', 'assigneeId', 'startDate', 'dueDate', 'followUpDate'].every(
      (key) => typeof draft[key] === 'string',
    ) &&
    statuses.some((entry) => entry.id === draft.itemStatus) &&
    priorities.some((entry) => entry.id === draft.priority) &&
    types.some((entry) => entry.id === draft.type) &&
    ['workspace', 'private'].includes(String(draft.visibility))
  );
};

export default function ItemForm({
  onClose,
  projectId,
  status,
  parentId,
}: {
  onClose: () => void;
  projectId?: string | null;
  status?: Status;
  parentId?: string;
}) {
  const { data, applyItems, toast, openItem } = useApp();
  const storageKey = draftKey(
    data.user,
    `create:${projectId || ''}:${parentId || ''}:${status || ''}`,
  );
  const recovered = useRef(readDraft(storageKey, isCreationDraft)).current;
  const retryKey = `${storageKey}.retry`;
  const pending = useRef(readDraft(retryKey, isRetryIntent));
  const formRef = useRef<HTMLFormElement>(null);
  const parent = data.items.find((i) => i.id === parentId);
  const [title, setTitle] = useState(recovered?.title || '');
  const [description, setDescription] = useState(recovered?.description || '');
  const [project, setProject] = useState(
    recovered?.project ?? (projectId || parent?.projectId || ''),
  );
  const [itemStatus, setStatus] = useState<Status>(recovered?.itemStatus || status || 'todo');
  const [priority, setPriority] = useState<Priority>(recovered?.priority || 'none');
  const [type, setType] = useState<ItemType>(recovered?.type || 'task');
  const [assigneeId, setAssignee] = useState(
    recovered?.assigneeId ?? (project || parentId ? '' : data.user.id),
  );
  const [startDate, setStartDate] = useState(recovered?.startDate || '');
  const [dueDate, setDueDate] = useState(recovered?.dueDate || '');
  const [followUpDate, setFollowUpDate] = useState(recovered?.followUpDate || '');
  // Follows the project until someone chooses. Drafts from before the choice was recorded only
  // keep the stricter setting.
  const [chosenVisibility, setChosenVisibility] = useState<Visibility | null>(
    recovered && (recovered.visibilityChosen ?? recovered.visibility === 'private')
      ? recovered.visibility
      : null,
  );
  const visibility = chosenVisibility ?? defaultItemVisibility(project || null, parent);
  const people = itemAccessMembers(
    {
      projectId: project || null,
      parentId: parentId || null,
      visibility,
      creatorId: data.user.id,
    },
    data,
  );
  const assigneeAllowed = !assigneeId || people.some((user) => user.id === assigneeId);
  useEffect(() => {
    if (!assigneeAllowed) setAssignee('');
  }, [assigneeAllowed]);
  const { rows, loading: repoLoading, error: repoError } = useRepositories(project);
  const [choice, setChoice] = useState<string | undefined>(recovered ? '' : undefined);
  const destinations =
    visibility === 'private' || parent?.visibility === 'private'
      ? []
      : rows.filter((r) => r.canWrite);
  const destination =
    choice === undefined
      ? destinations.find((r) => r.policy?.defaultDestination && ['task', 'bug'].includes(type))
      : destinations.find((r) => r.id === choice);
  const [saving, setSaving] = useState(false);
  const [imageUploading, setImageUploading] = useState(false);
  const [error, setError] = useState('');
  const [recoveredDraft, setRecoveredDraft] = useState(!!recovered);
  function discardDraft() {
    clearDraft(storageKey);
    clearDraft(retryKey);
    pending.current = null;
    onClose();
  }
  useEffect(() => {
    if (title || description)
      saveDraft(storageKey, {
        title,
        description,
        project,
        itemStatus,
        priority,
        type,
        assigneeId,
        startDate,
        dueDate,
        followUpDate,
        visibility,
        visibilityChosen: chosenVisibility !== null,
      });
    else clearDraft(storageKey);
  }, [
    storageKey,
    title,
    description,
    project,
    itemStatus,
    priority,
    type,
    assigneeId,
    startDate,
    dueDate,
    followUpDate,
    visibility,
    chosenVisibility,
  ]);
  async function submit(e?: FormEvent, keepOpen = false) {
    e?.preventDefault();
    if (
      !title.trim() ||
      saving ||
      repoLoading ||
      imageUploading ||
      !formRef.current?.reportValidity()
    )
      return;
    const formData = new FormData(formRef.current);
    const submittedStartDate = String(formData.get('startDate') || '');
    const submittedDueDate = String(formData.get('dueDate') || '');
    const submittedFollowUpDate = String(formData.get('followUpDate') || '');
    setSaving(true);
    setError('');
    try {
      const body = {
        ...(destination ? { repositoryId: destination.id } : {}),
        title: title.trim(),
        description,
        projectId: project || null,
        parentId: parentId || null,
        status: itemStatus,
        priority,
        type,
        assigneeId: assigneeId || null,
        startDate: submittedStartDate || null,
        dueDate: submittedDueDate || null,
        followUpDate: submittedFollowUpDate || null,
        visibility,
      };
      pending.current = retryIntent(body, pending.current);
      saveDraft(retryKey, pending.current);
      const item = await api<WorkItem>('/items', {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'Idempotency-Key': pending.current.key },
      });
      applyItems([item]);
      clearDraft(storageKey);
      clearDraft(retryKey);
      pending.current = null;
      setRecoveredDraft(false);
      if (keepOpen) {
        setTitle('');
        setDescription('');
        formRef.current?.querySelector<HTMLInputElement>('.item-title-input')?.focus();
      } else {
        onClose();
        openItem(item.id);
      }
      toast(`${item.identifier} created`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        clearDraft(retryKey);
        pending.current = null;
      }
      setError(err instanceof Error ? err.message : 'Could not create work item');
    } finally {
      setSaving(false);
    }
  }
  useAutoGrow(formRef, 'textarea.item-description-input', description);
  useShortcuts(
    'composer',
    {
      composeStatus: () => activateItemControl(dialog(), 'status'),
      composePriority: () => activateItemControl(dialog(), 'priority'),
      composeAssignee: () => activateItemControl(dialog(), 'assignee'),
      composeProject: () => activateItemControl(dialog(), 'project'),
      submit: () => {
        void submit();
      },
      createMore: () => {
        void submit(undefined, true);
      },
    },
    { root: formRef, enabled: !saving && !imageUploading },
  );
  // Project and type sit in the dialog header, outside the form, so shortcuts search the dialog.
  const dialog = () => formRef.current?.closest<HTMLElement>('[role="dialog"]') ?? null;
  const context = (
    <div className="item-form-context">
      <Select
        aria-label="Project"
        className="chip"
        disabled={saving}
        shortcut="shift+p"
        shortcutHint="ctrl+shift+j"
        value={project}
        onChange={(e) => {
          setProject(e.target.value);
          // "Project members" in one project can mean everyone elsewhere, so ask for it again.
          if (chosenVisibility === 'workspace') setChosenVisibility(null);
          setChoice('');
        }}
      >
        <option value="">Personal inbox</option>
        {data.projects
          .filter((p) => p.status !== 'archived')
          .map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
      </Select>
      <ChevronRight className="item-form-separator" size={12} aria-hidden="true" />
      <Select
        aria-label="Work item type"
        className="chip"
        disabled={saving}
        value={type}
        onChange={(e) => setType(e.target.value as ItemType)}
      >
        {types.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </Select>
      {parent && (
        <span className="item-form-parent" title={parent.title}>
          Subtask of <span className="item-key">{parent.identifier}</span>
        </span>
      )}
      {recoveredDraft && (
        <span className="item-form-recovered" role="status">
          Recovered your unfinished draft.
        </span>
      )}
    </div>
  );
  return (
    <Modal
      title={parent ? `Add subtask to ${parent.identifier}` : 'New work item'}
      onClose={onClose}
      className="item-composer-dialog"
      header={context}
    >
      <form ref={formRef} className="item-form" onSubmit={submit}>
        <fieldset disabled={saving} className="item-form-body">
          <input
            className="item-title-input"
            autoFocus
            aria-label="Work item title"
            placeholder="Title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={240}
            required
          />
          <ImageMarkdownTextarea
            projectId={project || null}
            className="item-description-input"
            aria-label="Description"
            placeholder="Add a description…"
            value={description}
            setValue={setDescription}
            onBusyChange={setImageUploading}
            rows={4}
            leading={
              <div className="item-form-properties" role="group" aria-label="Properties">
                <Select
                  aria-label="Status"
                  className="pill"
                  shortcut="s"
                  shortcutHint="ctrl+shift+s"
                  value={itemStatus}
                  onChange={(e) => setStatus(e.target.value as Status)}
                >
                  {statuses.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
                <Select
                  aria-label="Priority"
                  className="pill"
                  shortcut="p"
                  shortcutHint="ctrl+shift+p"
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as Priority)}
                >
                  {priorities.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
                <Select
                  aria-label="Assignee"
                  className="pill"
                  shortcut="a"
                  shortcutHint="ctrl+shift+a"
                  placeholder="Assignee"
                  icon={<UserRound size={14} />}
                  value={assigneeId}
                  onChange={(e) => setAssignee(e.target.value)}
                >
                  <option value="">Unassigned</option>
                  {assigneeOptions(data.users, null, people).map((u) => (
                    <option key={u.id} value={u.id} disabled={u.disabled}>
                      {u.label}
                    </option>
                  ))}
                </Select>
                <DateField
                  variant="pill"
                  name="startDate"
                  aria-label="Start date"
                  placeholder="Start date"
                  value={startDate}
                  rangeStart={startDate}
                  rangeEnd={dueDate}
                  onChange={setStartDate}
                />
                <DateField
                  variant="pill"
                  name="dueDate"
                  aria-label="Due date"
                  placeholder="Due date"
                  value={dueDate}
                  rangeStart={startDate}
                  rangeEnd={dueDate}
                  onChange={setDueDate}
                />
                <DateField
                  variant="pill"
                  name="followUpDate"
                  aria-label="Follow up on"
                  placeholder="Follow up"
                  value={followUpDate}
                  onChange={setFollowUpDate}
                />
                {/* The project default (shared) is a quiet icon; only a private item spells it out. */}
                <Select
                  aria-label="Visibility"
                  className={`pill ${visibility === 'workspace' ? 'icon-only' : ''}`}
                  value={visibility}
                  onChange={(e) => {
                    setChosenVisibility(e.target.value as Visibility);
                    setChoice('');
                  }}
                >
                  <option value="workspace">{sharedLabel(project || null, data.projects)}</option>
                  <option value="private">Private · only you</option>
                </Select>
              </div>
            }
          />
          {destinations.length > 0 && (
            <div className="git-destination">
              <label className="field">
                Destination
                <Select
                  aria-label="Issue destination"
                  className="select"
                  value={destination?.id ?? ''}
                  onChange={(e) => setChoice(e.target.value)}
                >
                  <option value="">Trestl only</option>
                  {destinations.map((r) => (
                    <option value={r.id} key={r.id}>
                      {providerNames[r.provider]} · {r.repository} · {r.host}
                    </option>
                  ))}
                </Select>
              </label>
              {destination && (
                <p className="muted">
                  The title and description will be shared with everyone who can see{' '}
                  {destination.repository}.
                </p>
              )}
            </div>
          )}
          {repoError && (
            <div className="form-error">
              Could not load repositories. This item will stay in Trestl.
            </div>
          )}
          {error && (
            <div role="alert" className="form-error">
              {error}
            </div>
          )}
        </fieldset>
        <footer className="modal-footer item-form-footer">
          <span className="modal-footer-note item-form-hint">
            <kbd>{formatShortcut('mod+enter')}</kbd> to create
          </span>
          <button
            type="button"
            className="button ghost lg"
            disabled={saving}
            onClick={discardDraft}
          >
            {title || description ? 'Discard draft' : 'Cancel'}
          </button>
          <button
            type="submit"
            title="Create work item; add Shift to the keyboard shortcut to keep composing"
            className="button primary lg"
            disabled={!title.trim() || saving || repoLoading || imageUploading}
          >
            {saving
              ? 'Creating…'
              : destination
                ? 'Create ' + providerNames[destination.provider] + ' issue'
                : 'Create item'}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
