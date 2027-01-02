import { useRepositories } from '../lib/repositories';
import { providerNames } from '../../shared/git';
import { PublishIssue, SyncChanges } from './ItemRepository';
import { AgentHint } from './AgentStrip';
import { CanvasBacklinks } from './CanvasBacklinks';
import { ParentSelect, ParentPicker, HierarchyMenu } from './ParentPicker';
import { ImageMarkdownTextarea } from './ImageMarkdownTextarea';
import { DateField } from './DateField';
import { workItemOptions } from '../lib/work-item-options';
import { assigneeOptions } from '../lib/assignees';
import { itemAccessMembers, sharedLabel } from '../lib/project-access';
import { ItemAccess, useAccessConfirm } from './ItemAccess';
import { useShortcuts, activateItemControl, isTyping } from '../lib/keyboard';
import { formatShortcut, itemActions, type ItemAction } from '../lib/shortcuts';
import { Select } from './Select';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Bug,
  CheckSquare,
  ChevronRight,
  CircleAlert,
  CircleDot,
  Download,
  Inbox,
  Lightbulb,
  Tag as TagIcon,
  UserRound,
  CalendarDays,
  ArrowRightLeft,
  GitFork,
  Link2,
  Lock,
  Pencil,
  Plus,
  Repeat2,
  Trash2,
  X,
} from 'lucide-react';
import { MarkdownBody } from './MarkdownBody';
import type {
  Bootstrap,
  ItemDetail as Detail,
  ItemType,
  Priority,
  Project,
  Status,
  Visibility,
  Via as ViaRecord,
  WorkItem,
} from '../../shared/types';
import { viaText, viaTitle } from '../../shared/via';
import { ApiError, api, patch, post, remove } from '../lib/api';
import { useApp } from '../lib/context';
import {
  clearDraft,
  draftKey,
  draftTextChanges,
  isRetryIntent,
  hasDraftChanges,
  type DraftText,
  readDraft,
  retryIntent,
  saveDraft,
} from '../lib/drafts';
import {
  navigate,
  priorities,
  statuses,
  types,
  shortDate,
  shortDateTime,
  fullDateTime,
  today,
} from '../lib/model';
import { Avatar, GitHubIcon, Modal, ProjectIcon, StatusIcon, Tag, useAutoGrow } from './ui';
import './item.css';
interface EditDraft {
  title: string;
  description: string;
  revision: number;
  base?: DraftText;
}
const isEditDraft = (value: unknown): value is EditDraft => {
  if (!value || typeof value !== 'object') return false;
  const draft = value as Record<string, unknown>;
  return (
    typeof draft.title === 'string' &&
    typeof draft.description === 'string' &&
    typeof draft.revision === 'number' &&
    Number.isInteger(draft.revision) &&
    draft.revision >= 0 &&
    (draft.base === undefined ||
      (!!draft.base &&
        typeof draft.base === 'object' &&
        typeof (draft.base as DraftText).title === 'string' &&
        typeof (draft.base as DraftText).description === 'string'))
  );
};
const isCommentDraft = (value: unknown): value is { body: string } =>
  !!value && typeof value === 'object' && typeof (value as { body?: unknown }).body === 'string';

const typeIcons = { task: CheckSquare, bug: Bug, idea: Lightbulb, followup: Repeat2 };

/** A quiet label/value row in the properties rail. */
function Property({ name, children }: { name: string; children: ReactNode }) {
  return (
    <label className="item-property" data-property={name}>
      <span className="item-property-label">{name}</span>
      {children}
    </label>
  );
}
/** Grows a textarea with its content (the title editor wraps like the heading it replaces). */
const autoGrow = (element: HTMLTextAreaElement | null) => {
  if (!element) return;
  element.style.height = 'auto';
  element.style.height = `${element.scrollHeight}px`;
};
const message = (error: unknown) =>
  error instanceof Error ? error.message : 'Something went wrong. Please try again.';
const dueClass = (item: WorkItem) =>
  !item.dueDate || item.status === 'done' || item.status === 'canceled'
    ? ''
    : item.dueDate < today()
      ? 'overdue'
      : item.dueDate === today()
        ? 'due-today'
        : '';

/**
 * The sheet or page header content: where the item lives, its key and type, then the item
 * actions. The page wraps it in `.item-sheet-header`; the sheet passes it as the Modal header.
 */
function ItemHeader({
  item,
  project,
  leading,
  saving,
  children,
}: {
  item?: WorkItem;
  project?: Project;
  leading?: ReactNode;
  saving: boolean;
  children?: ReactNode;
}) {
  const TypeIcon = item ? typeIcons[item.type] : null;
  return (
    <>
      {leading}
      {item ? (
        <nav className="item-crumbs" aria-label="Work item location">
          {project ? (
            <a
              className="item-crumb"
              href={`#/project/${project.id}`}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                navigate('project', project.id);
              }}
            >
              <ProjectIcon project={project} size={16} />
              <span>{project.name}</span>
            </a>
          ) : (
            <span className="item-crumb">
              <Inbox size={15} aria-hidden="true" />
              <span>Personal inbox</span>
            </span>
          )}
          <ChevronRight className="item-crumb-separator" size={12} aria-hidden="true" />
          <span className="item-key">{item.identifier}</span>
          <AgentHint id={item.id} />
          {TypeIcon && (
            <span className="item-chip">
              <TypeIcon size={13} aria-hidden="true" />
              {types.find((t) => t.id === item.type)?.name}
            </span>
          )}
          {item.visibility === 'private' && (
            <span className="item-chip" title="Only you can see this work item">
              <Lock size={12} aria-hidden="true" />
              Private
            </span>
          )}
        </nav>
      ) : (
        <span className="item-crumbs item-crumbs-empty">Work item</span>
      )}
      <div className="item-header-actions">
        {saving && (
          <span className="item-saving" role="status">
            Saving…
          </span>
        )}
        {children}
      </div>
    </>
  );
}

/** A work item as its own page in the main area; Back or Escape returns to where it was opened. */
function ItemPage({
  title,
  onClose,
  className = '',
  children,
}: {
  title: string;
  onClose: () => void;
  className?: string;
  children: ReactNode;
}) {
  const root = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
    const handler = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isTyping(event.target)) return;
      if (document.querySelector('[role="dialog"], .popover:not([data-exit]), .profile-popover'))
        return;
      close.current();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, []);
  return (
    <section ref={root} tabIndex={-1} className={`item-page ${className}`} aria-label={title}>
      {children}
    </section>
  );
}

function activityText(body: string, data: Bootstrap) {
  const fields: Record<string, string> = {
    status: 'status',
    priority: 'priority',
    assigneeId: 'assignee',
    projectId: 'project',
    milestoneId: 'milestone',
    parentId: 'parent item',
    type: 'type',
    startDate: 'start date',
    dueDate: 'due date',
    followUpDate: 'follow-up date',
    recurrence: 'recurrence',
    visibility: 'visibility',
    labels: 'tags',
    title: 'title',
    description: 'description',
    position: 'position',
    externalUrl: 'source link',
  };
  return body
    .split(' · ')
    .map((part) => {
      const separator = part.indexOf(': ');
      if (separator < 0) return part;
      const key = part.slice(0, separator),
        value = part.slice(separator + 2),
        field = fields[key];
      if (!field) return part;
      if (key === 'description') return 'updated the description';
      if (key === 'position') return 'reordered the work item';
      if (value === 'cleared' || !value) return `removed the ${field}`;
      const readable =
        key === 'status'
          ? statuses.find((entry) => entry.id === value)?.name
          : key === 'priority'
            ? priorities.find((entry) => entry.id === value)?.name
            : key === 'type'
              ? types.find((entry) => entry.id === value)?.name
              : key === 'assigneeId'
                ? data.users.find((entry) => entry.id === value)?.name || 'a member'
                : key === 'projectId'
                  ? data.projects.find((entry) => entry.id === value)?.name || 'a project'
                  : key === 'milestoneId'
                    ? data.milestones.find((entry) => entry.id === value)?.title || 'a milestone'
                    : key === 'parentId'
                      ? data.items.find((entry) => entry.id === value)?.identifier || 'a work item'
                      : key === 'startDate' || key === 'dueDate' || key === 'followUpDate'
                        ? shortDate(value)
                        : key === 'visibility'
                          ? value === 'private'
                            ? 'Private'
                            : 'Shared'
                          : key === 'recurrence'
                            ? value.charAt(0).toUpperCase() + value.slice(1)
                            : value;
      return `changed ${field} to ${readable || value}`;
    })
    .join(', ');
}

/** "via Claude Code" after the author of a change made through an app or token, then a space. */
function Via({ via }: { via?: ViaRecord }) {
  if (!via) return null;
  return (
    <>
      <span className="item-via" title={viaTitle(via)}>
        {viaText(via)}
      </span>{' '}
    </>
  );
}

function ActivityIcon({ body }: { body: string }) {
  const field = body.split(': ')[0];
  const Icon =
    field === 'status'
      ? CircleDot
      : field === 'assigneeId'
        ? UserRound
        : field === 'labels'
          ? TagIcon
          : ['startDate', 'dueDate', 'followUpDate'].includes(field)
            ? CalendarDays
            : ['projectId', 'parentId', 'position'].includes(field)
              ? ArrowRightLeft
              : Pencil;
  return <Icon size={14} aria-hidden="true" />;
}

export default function ItemDetail({
  id,
  activityId,
  presentation = 'modal',
  onClose,
  initialAction,
  onActionHandled,
}: {
  id: string;
  activityId?: string;
  presentation?: 'modal' | 'page';
  onClose: () => void;
  initialAction?: ItemAction;
  onActionHandled?: () => void;
}) {
  const { data, refresh, applyItems, toast, openItem, createItem, uiPreferences } = useApp();
  const editKey = draftKey(data.user, `edit:${id}`);
  const commentKey = draftKey(data.user, `comment:${id}`);
  const commentRetryKey = `${commentKey}.retry`;
  const pendingComment = useRef(readDraft(commentRetryKey, isRetryIntent));
  const editBase = useRef<DraftText>({ title: '', description: '' });
  const [editRevision, setEditRevision] = useState(0);
  const currentId = useRef(id);
  currentId.current = id;
  const [latestLoaded, setLatestLoaded] = useState(false);
  const [conflict, setConflict] = useState<Partial<WorkItem> | null>(null);
  const actionRoot = useRef<HTMLDivElement>(null);
  const [editField, setEditField] = useState<'title' | 'description'>('title');
  const [detail, setDetail] = useState<Detail | null>(null);
  const hasTarget =
    !!activityId && detail?.item.id === id && detail.activity.some((a) => a.id === activityId);
  useEffect(() => {
    if (hasTarget)
      document.getElementById(`activity-${activityId}`)?.scrollIntoView({ block: 'center' });
  }, [hasTarget, id, activityId]);
  const [error, setError] = useState('');
  const [saving, setSavingState] = useState(false);
  // Blocks a second save before React re-renders with `saving` (the properties rail stays
  // enabled while saving so the focused control keeps focus).
  const savingNow = useRef(false);
  const setSaving = (value: boolean) => {
    savingNow.current = value;
    setSavingState(value);
  };
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [descriptionUploading, setDescriptionUploading] = useState(false);
  const [externalReply, setExternalReply] = useState(false);
  const [comment, setComment] = useState('');
  const [commentUploading, setCommentUploading] = useState(false);
  const [commentPreview, setCommentPreview] = useState(false);
  const [tagDraft, setTagDraft] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [mobilePropertiesExpanded, setMobilePropertiesExpanded] = useState(false);
  const [showLink, setShowLink] = useState(false);
  const [linkTitle, setLinkTitle] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkKind, setLinkKind] = useState('link');
  const [showParent, setShowParent] = useState(false);
  const [showRelation, setShowRelation] = useState(false);
  const [relationTarget, setRelationTarget] = useState('');
  const [relationKind, setRelationKind] = useState('blocks');
  const loadVersion = useRef(0);
  const restoreEdit = useRef(true);
  const reload = useCallback(async () => {
    const version = ++loadVersion.current;
    try {
      const next = await api<Detail>(`/items/${id}`);
      if (currentId.current !== id || version !== loadVersion.current) return next;
      setDetail((current) =>
        current?.item.id === id && (current.item.revision ?? 0) > (next.item.revision ?? 0)
          ? current
          : next,
      );
      // The first successful response can be a live refresh that overtook the initial request.
      if (restoreEdit.current) {
        restoreEdit.current = false;
        setError('');
        const draft = readDraft(editKey, isEditDraft);
        const base = draft?.base || next.item;
        if (draft && hasDraftChanges(draft, base)) {
          editBase.current = { title: base.title, description: base.description };
          setTitle(draft.title);
          setDescription(draft.description);
          setEditRevision(draft.revision);
          setEditing(true);
        } else clearDraft(editKey);
      }
      return next;
    } catch (error) {
      if (
        currentId.current === id &&
        version === loadVersion.current &&
        (restoreEdit.current ||
          (error instanceof ApiError && [401, 403, 404].includes(error.status)))
      ) {
        setDetail(null);
        setError(message(error));
      }
      throw error;
    }
  }, [id, editKey]);
  useEffect(() => {
    restoreEdit.current = true;
    setDetail(null);
    setError('');
    setEditing(false);
    setExternalReply(false);
    setComment(readDraft(commentKey, isCommentDraft)?.body || '');
    pendingComment.current = readDraft(commentRetryKey, isRetryIntent);
    setConflict(null);
    setLatestLoaded(false);
    setCommentPreview(false);
    setTagDraft('');
    setConfirmDelete(false);
    setShowRelation(false);
    setShowParent(false);
    setShowLink(false);
    // The editor and comment drafts are reset only on navigation, never by SSE.
    const update = () => void reload().catch(() => {});
    update();
    window.addEventListener('trestl:agent-change', update);
    return () => {
      loadVersion.current++;
      window.removeEventListener('trestl:agent-change', update);
    };
  }, [id, editKey, commentKey, commentRetryKey, reload]);
  useEffect(() => {
    if (editing && detail?.item.id === id) persistEditDraft();
  }, [editKey, id, editing, title, description, editRevision, detail?.item.id]);
  useEffect(() => {
    // Do not write a previous item's state during a modal navigation render.
    if (detail?.item.id !== id) return;
    if (comment) saveDraft(commentKey, { body: comment });
    else clearDraft(commentKey);
  }, [commentKey, id, comment, detail?.item.id]);
  const { confirmMove, accessDialog } = useAccessConfirm();
  async function update(changes: Partial<WorkItem>, expectedRevision = detail?.item.revision ?? 0) {
    if (savingNow.current) return false;
    setSaving(true);
    setError('');
    try {
      const { item } = await patch<{ item: WorkItem }>(`/items/${id}`, {
        ...changes,
        expectedRevision,
      });
      setDetail((current) =>
        current?.item.id === id
          ? { ...current, item: { formerIdentifiers: current.item.formerIdentifiers, ...item } }
          : current,
      );
      applyItems([item]);
      // A property-only save from the editor's same base also advances that base safely.
      if (
        editing &&
        editRevision === (detail?.item.revision ?? 0) &&
        changes.title === undefined &&
        changes.description === undefined
      )
        setEditRevision(item.revision ?? 0);
      setConflict(null);
      // The write is complete. A failed activity refresh must not look like a failed save.
      void reload().catch(() =>
        toast('Saved. Activity could not refresh; reopen to retry.', 'error'),
      );
      if (
        changes.status !== undefined &&
        changes.status !== detail?.item.status &&
        detail?.item.recurrence
      )
        void refresh().catch(() => toast('Saved. Recurring work could not refresh.', 'error'));
      return true;
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.status === 409 &&
        err.message.startsWith('Work item changed.')
      ) {
        setConflict(changes);
        setLatestLoaded(false);
        setError(
          'This work item changed elsewhere. Your changes are preserved. Reload the latest version to compare, or explicitly reapply your changes.',
        );
      } else setError(message(err));
      return false;
    } finally {
      setSaving(false);
    }
  }
  /** A move to another project or parent, after asking about any change in who can open it. */
  async function move(changes: Partial<WorkItem>) {
    const confirmed = detail && (await confirmMove(detail.item, changes));
    return confirmed ? update(confirmed) : false;
  }
  async function mutate(action: () => Promise<unknown>, after?: () => void) {
    if (savingNow.current) return;
    setSaving(true);
    setError('');
    try {
      await action();
      after?.();
      const results = await Promise.allSettled([reload(), refresh()]);
      if (results.some((result) => result.status === 'rejected'))
        toast('Saved. Some activity could not refresh; reopen to retry.', 'error');
    } catch (err) {
      setError(message(err));
    } finally {
      setSaving(false);
    }
  }
  async function sendComment(e?: FormEvent) {
    e?.preventDefault();
    if (comment.trim() && !commentUploading)
      await mutate(
        () => {
          const body = { body: comment.trim(), ...(externalReply ? { action: 'reply' } : {}) };
          pendingComment.current = retryIntent(body, pendingComment.current);
          saveDraft(commentRetryKey, pendingComment.current);
          if (externalReply) {
            if (!writable) throw new Error('This issue is no longer writable.');
            return post('/items/' + id + '/git', {
              ...body,
              expectedRevision: item?.revision ?? 0,
              requestId: pendingComment.current.key,
            });
          }
          return api(`/items/${id}/comments`, {
            method: 'POST',
            body: JSON.stringify(body),
            headers: { 'Idempotency-Key': pendingComment.current.key },
          }).catch((err) => {
            if (err instanceof ApiError && err.status === 404) {
              pendingComment.current = null;
              clearDraft(commentRetryKey);
            }
            throw err;
          });
        },
        () => {
          clearDraft(commentKey);
          clearDraft(commentRetryKey);
          pendingComment.current = null;
          setExternalReply(false);
          setComment('');
          setCommentPreview(false);
        },
      );
  }
  async function deleteItem() {
    setSaving(true);
    setError('');
    try {
      await remove(`/items/${id}`);
      clearDraft(editKey);
      clearDraft(commentKey);
      clearDraft(commentRetryKey);
      void refresh().catch(() => toast('Deleted. The list could not refresh.', 'error'));
      toast('Work item deleted');
      onClose();
    } catch (err) {
      setError(message(err));
      setSaving(false);
    }
  }
  const item = detail?.item;
  async function saveTags(removeTag?: string) {
    if (!item || saving) return;
    const draft = tagDraft;
    const next = [...item.labels];
    for (const tag of draft
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean)) {
      if (!next.some((existing) => existing.toLowerCase() === tag.toLowerCase())) next.push(tag);
    }
    const labels = next.filter((tag) => tag !== removeTag);
    const unchanged =
      labels.length === item.labels.length &&
      labels.every((tag, index) => tag === item.labels[index]);
    if (unchanged || (await update({ labels }))) {
      setTagDraft((current) => (current === draft ? '' : current));
    }
  }
  const source = item?.source;
  const { rows: repositories } = useRepositories(item?.projectId);
  const binding = repositories.find((r) => source?.connected && r.id === source.integrationId);
  const writable = !!binding?.canWrite;
  const readOnly = !!source && !writable;
  const providerName = source ? providerNames[source.provider] : '';
  function gitAction(args: Record<string, string>) {
    void mutate(
      () =>
        post('/items/' + id + '/git', {
          ...args,
          expectedRevision: item?.revision ?? 0,
          requestId: crypto.randomUUID(),
        }),
      () => setExternalReply(false),
    );
  }
  const SourceIcon = source?.provider === 'github' ? GitHubIcon : GitFork;
  const project = data.projects.find((p) => p.id === item?.projectId);
  const previousIdentifiers = item?.formerIdentifiers ?? [];
  const parent = data.items.find((i) => i.id === item?.parentId);
  const subtasks = data.items.filter((i) => i.parentId === id);
  const creator = data.users.find((u) => u.id === item?.creatorId);
  function beginEditing(field: 'title' | 'description' = 'title') {
    if (!item || saving) return;
    if (editing) {
      setEditField(field);
      return;
    }
    const recovered = readDraft(editKey, isEditDraft);
    const base = recovered?.base || item;
    const draft = recovered && hasDraftChanges(recovered, base) ? recovered : null;
    if (!draft) clearDraft(editKey);
    editBase.current = draft
      ? { title: base.title, description: base.description }
      : { title: item.title, description: item.description };
    setTitle(draft?.title ?? item.title);
    setDescription(draft?.description ?? item.description);
    setEditRevision(draft?.revision ?? item.revision ?? 0);
    setEditField(field);
    setEditing(true);
  }
  function persistEditDraft() {
    if (hasDraftChanges({ title, description }, editBase.current))
      saveDraft(editKey, { title, description, revision: editRevision, base: editBase.current });
    else clearDraft(editKey);
  }
  function stopEditing(preserve: boolean) {
    if (preserve) persistEditDraft();
    else {
      clearDraft(editKey);
      setConflict(null);
      setError('');
    }
    setEditing(false);
  }
  function finishEditing() {
    clearDraft(editKey);
    setConflict(null);
    setError('');
    setEditing(false);
  }
  async function saveTextEdit() {
    if (!title.trim() || descriptionUploading || saving) return;
    const changes = draftTextChanges({ title, description }, editBase.current);
    // A live status/assignment change can safely advance a text-only draft.
    // Preserve the original revision guard if an edited field itself changed.
    const compatible =
      item &&
      (changes.title === undefined || item.title === editBase.current.title) &&
      (changes.description === undefined || item.description === editBase.current.description);
    const revision = compatible ? (item.revision ?? editRevision) : editRevision;
    if (!Object.keys(changes).length || (await update(changes, revision))) finishEditing();
  }
  async function reapplyChanges() {
    if (!conflict || saving) return;
    const textConflict =
      editing && (conflict.title !== undefined || conflict.description !== undefined);
    const changes: Partial<WorkItem> = textConflict
      ? draftTextChanges({ title, description }, editBase.current)
      : conflict;
    if (textConflict && (!title.trim() || descriptionUploading)) return;
    try {
      const latest = await reload();
      applyItems([latest.item]);
      if (textConflict && !Object.keys(changes).length) {
        finishEditing();
        return;
      }
      const moves = changes.projectId !== undefined || changes.parentId !== undefined;
      const confirmed = moves ? await confirmMove(latest.item, changes) : changes;
      if (!confirmed) return;
      if (await update(confirmed, latest.item.revision ?? 0)) {
        if (textConflict) finishEditing();
      }
    } catch (err) {
      setError(message(err));
    }
  }
  async function loadLatest() {
    if (saving) return;
    try {
      const latest = await reload();
      applyItems([latest.item]);
      setEditRevision(latest.item.revision ?? 0);
      setLatestLoaded(true);
      // Keep the user's text visible for comparison; applying it remains explicit.
      setError(
        'Latest version loaded. Your draft is still available above; review it before saving.',
      );
    } catch (err) {
      setError(message(err));
    }
  }
  function act(action: ItemAction) {
    if (!item || saving) return false;
    if (action === 'title' || action === 'description') {
      if (readOnly) return false;
      beginEditing(action);
      return;
    }
    return activateItemControl(actionRoot.current, action);
  }
  function copy(identifier: boolean) {
    if (!item) return false;
    const url = new URL(location.href);
    url.hash = `/item/${id}`;
    void navigator.clipboard
      .writeText(identifier ? item.identifier : url.href)
      .then(() => toast(identifier ? 'Identifier copied' : 'Link copied'))
      .catch(() => toast('Could not access clipboard', 'error'));
  }
  useShortcuts(
    'item',
    {
      ...Object.fromEntries(itemActions.map((action) => [action, () => act(action)])),
      assignMe: () => {
        if (!item || saving) return false;
        if (item.assigneeId !== data.user.id) void update({ assigneeId: data.user.id });
      },
      subtask: () => {
        if (!item) return false;
        createItem(item.projectId, 'todo', id);
      },
      copyLink: () => copy(false),
      copyId: () => copy(true),
    },
    { root: actionRoot, enabled: !!item },
  );
  // Comment and description editors grow with their text where `field-sizing` is unsupported.
  useAutoGrow(
    actionRoot,
    'textarea.item-composer-input',
    `${item?.id}\n${editing}\n${commentPreview}\n${comment}\n${description}`,
  );
  useEffect(() => {
    if (editing)
      actionRoot.current
        ?.querySelector<HTMLElement>(
          editField === 'title' ? '.item-edit-title' : '.item-inline-editor textarea',
        )
        ?.focus();
  }, [editing, editField]);
  useEffect(() => {
    if (item && initialAction) {
      act(initialAction);
      onActionHandled?.();
    }
  }, [item?.id, initialAction]);

  const frameTitle = item
    ? `${project?.name || 'Personal inbox'}  /  ${item.identifier}`
    : 'Work item';
  const close = () => {
    if (editing) persistEditDraft();
    onClose();
  };
  const commentCount = detail?.activity.filter((a) => a.kind === 'comment').length ?? 0;
  const doneSubtasks = subtasks.filter((i) => i.status === 'done').length;
  const header = (
    <ItemHeader
      item={item}
      project={project}
      saving={saving}
      leading={
        presentation === 'page' ? (
          <button
            type="button"
            className="icon-button item-back"
            aria-label="Back"
            title="Back (Esc)"
            onClick={close}
          >
            <ArrowLeft size={16} />
          </button>
        ) : undefined
      }
    >
      {item && (
        <>
          <HierarchyMenu
            item={item}
            disabled={saving}
            onParent={() => setShowParent(true)}
            onClear={() => void move({ parentId: null })}
          />
          <button
            className="icon-button"
            aria-label="Copy work item link"
            title="Copy work item link"
            onClick={() => {
              const url = new URL(window.location.href);
              url.hash = `/item/${id}`;
              void navigator.clipboard
                .writeText(url.href)
                .then(() => toast('Link copied'))
                .catch(() => toast('Could not copy link', 'error'));
            }}
          >
            <Link2 size={16} />
          </button>
          {!readOnly && (
            <button
              className="icon-button"
              aria-label="Edit title and description"
              title="Edit title and description (T / D)"
              aria-pressed={editing}
              onClick={() => {
                beginEditing();
              }}
            >
              <Pencil size={15} />
            </button>
          )}
        </>
      )}
    </ItemHeader>
  );
  const body = (
    <>
      {!item ? (
        <div className="item-loading">
          {error ? (
            <div role="alert">
              <p>{error}</p>
              <button
                className="button"
                onClick={() => {
                  setError('');
                  void reload().catch((err) => setError(message(err)));
                }}
              >
                Try again
              </button>
            </div>
          ) : (
            <>
              <span className="item-loading-dot" />
              Loading work item…
            </>
          )}
        </div>
      ) : (
        <div ref={actionRoot} className="item-detail">
          <main className="item-conversation">
            <div className="item-main">
              {parent && (
                <button className="item-parent" onClick={() => openItem(parent.id)}>
                  <StatusIcon status={parent.status} />
                  <span className="item-key">{parent.identifier}</span>
                  <span className="item-parent-title">{parent.title}</span>
                </button>
              )}
              {source && (
                <section className="item-source-panel" aria-label="Linked issue source">
                  <div className="item-source-identity">
                    <SourceIcon size={16} aria-hidden="true" />
                    <div>
                      <span className="item-source-caption">
                        {writable ? 'Two-way sync with' : 'Linked to'} {providerName}
                      </span>
                      <a href={source.url} target="_blank" rel="noopener noreferrer">
                        {source.repository} #{source.number}
                      </a>
                    </div>
                    <a
                      className="button small ghost"
                      href={source.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Open in {providerName} <ArrowUpRight size={13} />
                    </a>
                  </div>
                  <div className="item-source-sync">
                    {!source.connected && (
                      <span className="item-source-disconnected">Disconnected.</span>
                    )}{' '}
                    {source.lastSyncedAt ? (
                      <>
                        {source.connected ? 'Last synced' : 'Showing the content last synced'}{' '}
                        <time
                          dateTime={source.lastSyncedAt}
                          title={fullDateTime(source.lastSyncedAt)}
                        >
                          {shortDateTime(source.lastSyncedAt)}
                        </time>
                        {!source.connected && '.'}
                      </>
                    ) : source.connected ? (
                      'Not synced yet'
                    ) : (
                      'Showing the last imported content.'
                    )}
                  </div>
                </section>
              )}
              {editing && !readOnly ? (
                <form
                  className="item-inline-editor"
                  onKeyDown={(event) => {
                    if (
                      event.key === 'Enter' &&
                      (event.metaKey || event.ctrlKey) &&
                      !event.altKey &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      event.stopPropagation();
                      if (!event.repeat && !saving && !descriptionUploading)
                        event.currentTarget.requestSubmit();
                    }
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      event.stopPropagation();
                      stopEditing(true);
                      actionRoot.current
                        ?.closest<HTMLElement>('[role="dialog"], .item-page')
                        ?.focus();
                    }
                  }}
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await saveTextEdit();
                  }}
                >
                  <fieldset disabled={saving} className="item-editor-fieldset">
                    <textarea
                      className="item-edit-title"
                      aria-label="Title"
                      value={title}
                      autoFocus
                      required
                      rows={1}
                      maxLength={240}
                      placeholder="Title"
                      ref={autoGrow}
                      onChange={(e) => {
                        setTitle(e.target.value.replace(/\n/g, ' '));
                        autoGrow(e.currentTarget);
                      }}
                      onKeyDown={(e) => {
                        // Enter saves, as it did when the title was a single-line input.
                        if (
                          e.key === 'Enter' &&
                          !e.metaKey &&
                          !e.ctrlKey &&
                          !e.shiftKey &&
                          !e.nativeEvent.isComposing
                        ) {
                          e.preventDefault();
                          if (!saving && !descriptionUploading)
                            e.currentTarget.form?.requestSubmit();
                        }
                      }}
                    />
                    <div className="item-composer">
                      <ImageMarkdownTextarea
                        excludeItemId={id}
                        projectId={item.projectId}
                        className="item-composer-input"
                        aria-label="Description"
                        placeholder="Add a description…"
                        value={description}
                        setValue={setDescription}
                        onBusyChange={setDescriptionUploading}
                        rows={8}
                      >
                        <button
                          type="button"
                          className="button ghost"
                          onClick={() => stopEditing(false)}
                        >
                          Cancel
                        </button>
                        <button
                          className="button primary"
                          type="submit"
                          disabled={saving || descriptionUploading || !title.trim()}
                          title="Save changes (Cmd+Enter / Ctrl+Enter)"
                          aria-keyshortcuts="Meta+Enter Control+Enter"
                        >
                          Save <kbd>{formatShortcut('mod+enter')}</kbd>
                        </button>
                      </ImageMarkdownTextarea>
                    </div>
                  </fieldset>
                </form>
              ) : (
                <>
                  <h1 className="item-detail-title">{item.title}</h1>
                  {item.description ? (
                    <MarkdownBody
                      className="item-description"
                      onChange={
                        readOnly ? undefined : (description) => void update({ description })
                      }
                      saving={saving}
                    >
                      {item.description}
                    </MarkdownBody>
                  ) : readOnly ? (
                    <p className="item-section-empty">No description in {providerName}.</p>
                  ) : (
                    <button
                      className="item-empty-description"
                      onClick={() => {
                        beginEditing('description');
                      }}
                    >
                      Add a description…
                    </button>
                  )}
                </>
              )}
              {item.projectId && repositories.length > 0 && (
                <SyncChanges key={item.id} item={item} reload={reload} act={gitAction} />
              )}
              {source && readOnly && (
                <div className="item-source-ownership">
                  <span>Title and description are managed in {providerName}.</span>
                  <a href={source.url} target="_blank" rel="noopener noreferrer">
                    Edit in {providerName} <ArrowUpRight size={12} />
                  </a>
                </div>
              )}
              {source?.state === 'closed' &&
                item.status !== 'done' &&
                item.status !== 'canceled' && (
                  <div className="item-source-notice" role="note">
                    <CircleAlert size={15} aria-hidden="true" />
                    <span>
                      Closed in {providerName}. Review the remaining local work before completing
                      this item.
                    </span>
                  </div>
                )}
              {error && (
                <div className="form-error item-error" role="alert">
                  <div className="item-error-text">
                    {error}
                    {conflict && !editing && (
                      <p>
                        Pending changes:{' '}
                        {Object.entries(conflict)
                          .map(
                            ([field, value]) =>
                              `${field}: ${Array.isArray(value) ? value.join(', ') : (value ?? 'cleared')}`,
                          )
                          .join(', ')}
                      </p>
                    )}
                    {conflict && latestLoaded && (
                      <section aria-label="Latest saved version">
                        <strong>Latest saved version</strong>
                        <p>{item.title}</p>
                        <MarkdownBody>{item.description || 'No description'}</MarkdownBody>
                      </section>
                    )}
                    {conflict && (
                      <div className="item-error-actions">
                        <button
                          className="button small"
                          disabled={saving}
                          onClick={() => void loadLatest()}
                        >
                          Reload latest
                        </button>
                        <button
                          className="button small"
                          disabled={saving}
                          onClick={() => void reapplyChanges()}
                        >
                          Reapply my changes
                        </button>
                        <button
                          className="button small ghost"
                          disabled={saving}
                          onClick={async () => {
                            try {
                              const latest = await reload();
                              applyItems([latest.item]);
                              finishEditing();
                              setConflict(null);
                              setError('');
                            } catch (err) {
                              setError(message(err));
                            }
                          }}
                        >
                          Discard my changes
                        </button>
                      </div>
                    )}
                  </div>
                  <button
                    className="icon-button sm"
                    aria-label="Dismiss error"
                    onClick={() => setError('')}
                  >
                    <X size={13} />
                  </button>
                </div>
              )}
              <section className="item-section" aria-label="Subtasks">
                <div className="item-section-heading">
                  <h3>
                    Subtasks
                    {subtasks.length > 0 && (
                      <span className="item-count">
                        {doneSubtasks}/{subtasks.length}
                      </span>
                    )}
                  </h3>
                  {subtasks.length > 0 && (
                    <button
                      className="icon-button sm"
                      aria-label="Add subtask"
                      title="Add subtask"
                      onClick={() => createItem(item.projectId, 'todo', id)}
                    >
                      <Plus size={15} />
                    </button>
                  )}
                </div>
                <div className="item-rows">
                  {subtasks.map((child) => {
                    const assignee = data.users.find((u) => u.id === child.assigneeId);
                    return (
                      <button
                        key={child.id}
                        className={`item-row ${child.status === 'done' || child.status === 'canceled' ? 'is-closed' : ''}`}
                        onClick={() => openItem(child.id)}
                      >
                        <StatusIcon status={child.status} />
                        <span className="item-key">{child.identifier}</span>
                        <span className="item-row-title">{child.title}</span>
                        {child.dueDate && (
                          <span className={`item-row-date ${dueClass(child)}`}>
                            {shortDate(child.dueDate)}
                          </span>
                        )}
                        {assignee && <Avatar user={assignee} size={20} />}
                      </button>
                    );
                  })}
                  <button
                    className="item-add-row"
                    onClick={() => createItem(item.projectId, 'todo', id)}
                  >
                    <Plus size={14} aria-hidden="true" />
                    Add subtask
                  </button>
                </div>
              </section>
              {(detail!.relations.length > 0 ||
                !!detail!.projectRelations?.length ||
                showRelation) && (
                <section className="item-section" aria-label="Relationships">
                  <div className="item-section-heading">
                    <h3>Relationships</h3>
                  </div>
                  <div className="item-rows">
                    {detail!.projectRelations?.map((relation) => {
                      const related = data.projects.find((p) => p.id === relation.projectId);
                      return (
                        <div className="item-row item-relation" key={relation.id}>
                          <span className="item-relation-kind">Project</span>
                          <a className="item-row-link" href={`#/project/${relation.projectId}`}>
                            {related && <ProjectIcon project={related} size={14} />}
                            <span className="item-row-title">
                              {related?.name || 'Unavailable project'}
                            </span>
                          </a>
                          <button
                            className="icon-button sm item-row-action"
                            aria-label="Remove project relationship"
                            title="Remove relationship"
                            disabled={saving}
                            onClick={() =>
                              void mutate(() =>
                                remove(`/items/${id}/project-relations/${relation.id}`),
                              )
                            }
                          >
                            <X size={13} />
                          </button>
                        </div>
                      );
                    })}
                    {detail!.relations.map((relation) => {
                      const outward = relation.itemId === id;
                      const target = data.items.find(
                        (i) => i.id === (outward ? relation.targetId : relation.itemId),
                      );
                      return (
                        <div className="item-row item-relation" key={relation.id}>
                          <span className="item-relation-kind">
                            {relation.kind === 'related'
                              ? 'Related to'
                              : outward
                                ? 'Blocks'
                                : 'Blocked by'}
                          </span>
                          {target ? (
                            <button className="item-row-link" onClick={() => openItem(target.id)}>
                              <StatusIcon status={target.status} />
                              <span className="item-key">{target.identifier}</span>
                              <span className="item-row-title">{target.title}</span>
                            </button>
                          ) : (
                            <span className="item-row-link muted">Unavailable item</span>
                          )}
                          <button
                            className="icon-button sm item-row-action"
                            aria-label="Remove relationship"
                            title="Remove relationship"
                            disabled={saving}
                            onClick={() =>
                              void mutate(() => remove(`/items/${id}/relations/${relation.id}`))
                            }
                          >
                            <X size={13} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                  {showRelation && (
                    <form
                      className="item-link-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (relationTarget)
                          void mutate(
                            () =>
                              post(`/items/${id}/relations`, {
                                targetId: relationTarget,
                                kind: relationKind,
                              }),
                            () => {
                              setShowRelation(false);
                              setRelationTarget('');
                            },
                          );
                      }}
                    >
                      <div className="item-link-fields">
                        <Select
                          className="select"
                          aria-label="Relationship type"
                          value={relationKind}
                          onChange={(e) => setRelationKind(e.target.value)}
                        >
                          <option value="blocks">Blocks</option>
                          <option value="blocked_by">Blocked by</option>
                          <option value="related">Related to</option>
                        </Select>
                        <Select
                          className="select"
                          aria-label="Related work item"
                          value={relationTarget}
                          required
                          onChange={(e) => setRelationTarget(e.target.value)}
                        >
                          <option value="">Select a work item…</option>
                          {workItemOptions(data.items, data.projects, {
                            projectId: item.projectId,
                            excludeItemId: id,
                          }).map((option) => (
                            <option key={option.id} value={option.id}>
                              {option.label} · {option.detail}
                            </option>
                          ))}
                        </Select>
                      </div>
                      <div className="item-link-actions">
                        <button
                          type="button"
                          className="button ghost"
                          onClick={() => setShowRelation(false)}
                        >
                          Cancel
                        </button>
                        <button className="button primary" disabled={saving || !relationTarget}>
                          Add relationship
                        </button>
                      </div>
                    </form>
                  )}
                </section>
              )}
              <CanvasBacklinks kind="item" id={item.id} />
              {(detail!.links.length > 0 || showLink || (item.externalUrl && !source)) && (
                <section className="item-section" aria-label="Resources">
                  <div className="item-section-heading">
                    <h3>Resources</h3>
                  </div>
                  <div className="item-rows">
                    {item.externalUrl && !source && (
                      <a
                        className="item-row"
                        href={item.externalUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <ArrowUpRight className="item-row-icon" size={14} />
                        <span className="item-row-title">Original issue</span>
                      </a>
                    )}
                    {detail!.links.map((link) => (
                      <div className="item-row item-resource-row" key={link.id}>
                        <a
                          className="item-row-link"
                          href={link.url}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          <Link2 className="item-row-icon" size={14} />
                          <span className="item-row-title">{link.title}</span>
                          <span className="item-row-meta">
                            {link.kind === 'confluence'
                              ? 'Confluence'
                              : link.kind === 'repository'
                                ? 'Repository'
                                : ''}
                          </span>
                          <ArrowUpRight className="item-row-icon" size={13} />
                        </a>
                        <button
                          className="icon-button sm item-row-action"
                          aria-label={`Remove ${link.title} link`}
                          title="Remove resource"
                          disabled={saving}
                          onClick={() => void mutate(() => remove(`/links/${link.id}`))}
                        >
                          <X size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                  {showLink && (
                    <form
                      className="item-link-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (linkUrl.trim() && linkTitle.trim())
                          void mutate(
                            () =>
                              post('/links', {
                                projectId: null,
                                itemId: id,
                                title: linkTitle.trim(),
                                url: linkUrl.trim(),
                                kind: linkKind,
                              }),
                            () => {
                              setShowLink(false);
                              setLinkTitle('');
                              setLinkUrl('');
                            },
                          );
                      }}
                    >
                      <div className="item-link-fields">
                        <input
                          className="input"
                          aria-label="Resource title"
                          placeholder="Resource title"
                          required
                          autoFocus
                          value={linkTitle}
                          onChange={(e) => setLinkTitle(e.target.value)}
                        />
                        <input
                          className="input"
                          aria-label="Resource URL"
                          type="url"
                          placeholder="https://…"
                          required
                          value={linkUrl}
                          onChange={(e) => setLinkUrl(e.target.value)}
                        />
                      </div>
                      <div className="item-link-actions">
                        <Select
                          className="pill"
                          aria-label="Resource type"
                          value={linkKind}
                          onChange={(e) => setLinkKind(e.target.value)}
                        >
                          <option value="link">Link</option>
                          <option value="confluence">Confluence</option>
                          <option value="repository">Repository</option>
                        </Select>
                        <span className="item-link-spacer" />
                        <button
                          type="button"
                          className="button ghost"
                          onClick={() => setShowLink(false)}
                        >
                          Cancel
                        </button>
                        <button className="button primary" disabled={saving}>
                          Add resource
                        </button>
                      </div>
                    </form>
                  )}
                </section>
              )}
              <section className="item-activity" aria-label="Activity">
                <div className="item-section-heading">
                  <h3>
                    Activity
                    {commentCount > 0 && (
                      <span className="item-count">
                        {commentCount} {commentCount === 1 ? 'comment' : 'comments'}
                      </span>
                    )}
                  </h3>
                </div>
                <ol className="item-timeline" aria-label="Activity timeline">
                  <li className="item-event">
                    <span className="item-event-icon">
                      <CircleDot size={14} aria-hidden="true" />
                    </span>
                    <span className="item-event-text">
                      <strong>
                        {item.importedFrom?.authorName || creator?.name || 'A member'}
                      </strong>{' '}
                      <Via via={item.createdVia} />
                      created this work item{item.importedFrom && ' (imported)'}
                    </span>
                    <time title={fullDateTime(item.createdAt)} dateTime={item.createdAt}>
                      {shortDate(item.createdAt)}
                    </time>
                  </li>
                  {detail!.activity.map((entry) => {
                    const user = data.users.find((u) => u.id === entry.userId);
                    const commentProvider = entry.source
                      ? providerNames[entry.source.provider]
                      : '';
                    const CommentSourceIcon =
                      entry.source?.provider === 'github' ? GitHubIcon : GitFork;
                    return entry.kind === 'event' ? (
                      <li
                        key={entry.id}
                        id={`activity-${entry.id}`}
                        className={`item-event ${entry.id === activityId ? 'notification-target' : ''}`}
                      >
                        <span className="item-event-icon">
                          <ActivityIcon body={entry.body} />
                        </span>
                        <span className="item-event-text">
                          <strong>
                            {entry.importedFrom?.authorName || user?.name || 'A member'}
                          </strong>{' '}
                          <Via via={entry.via} />
                          {activityText(entry.body, data)}
                          {entry.importedFrom && ' (imported)'}
                        </span>
                        <time title={fullDateTime(entry.createdAt)} dateTime={entry.createdAt}>
                          {shortDate(entry.createdAt)}
                        </time>
                      </li>
                    ) : (
                      <li
                        key={entry.id}
                        id={`activity-${entry.id}`}
                        className={`item-comment ${entry.id === activityId ? 'notification-target' : ''}`}
                      >
                        <span className="item-comment-avatar">
                          {entry.importedFrom ? (
                            <span className="item-source-avatar">
                              <Download size={13} aria-hidden="true" />
                            </span>
                          ) : entry.source ? (
                            <span className="item-source-avatar">
                              <CommentSourceIcon size={13} aria-hidden="true" />
                            </span>
                          ) : (
                            <Avatar user={user} size={24} />
                          )}
                        </span>
                        <article className="item-comment-content">
                          <header>
                            <strong>
                              {entry.importedFrom?.authorName ||
                                entry.source?.author ||
                                user?.name ||
                                'A member'}
                            </strong>
                            {entry.via && (
                              <span className="item-via" title={viaTitle(entry.via)}>
                                {viaText(entry.via)}
                              </span>
                            )}
                            {entry.importedFrom ? (
                              <span className="item-comment-origin">Imported</span>
                            ) : entry.source ? (
                              <span className="item-comment-origin">{commentProvider}</span>
                            ) : source ? (
                              <span className="item-comment-origin">Internal note</span>
                            ) : null}
                            <time title={fullDateTime(entry.createdAt)} dateTime={entry.createdAt}>
                              {shortDateTime(entry.createdAt)}
                            </time>
                          </header>
                          <MarkdownBody>{entry.body}</MarkdownBody>
                        </article>
                      </li>
                    );
                  })}
                </ol>
                <form
                  className="item-comment-form"
                  aria-label={
                    externalReply
                      ? 'Reply on ' + providerName
                      : source
                        ? 'Add an internal note'
                        : 'Add a comment'
                  }
                  onSubmit={sendComment}
                >
                  <span className="item-comment-avatar">
                    <Avatar user={data.user} size={24} />
                  </span>
                  <fieldset disabled={saving} className="item-editor-fieldset">
                    {writable && (
                      <Select
                        aria-label="Comment audience"
                        className="chip"
                        value={externalReply ? 'external' : 'internal'}
                        onChange={(e) => setExternalReply(e.target.value === 'external')}
                      >
                        <option value="internal">Internal note</option>
                        <option value="external">
                          Reply on {providerName} · {source?.repository} #{source?.number}
                        </option>
                      </Select>
                    )}
                    <div className={`item-composer ${commentPreview ? 'is-preview' : ''}`}>
                      <ImageMarkdownTextarea
                        excludeItemId={id}
                        projectId={item.projectId}
                        className="item-composer-input"
                        aria-label={
                          externalReply ? 'Repository reply' : source ? 'Internal note' : 'Comment'
                        }
                        placeholder={
                          externalReply
                            ? 'Write a repository reply…'
                            : source
                              ? 'Add an internal note…'
                              : 'Leave a comment or an update…'
                        }
                        rows={2}
                        data-shortcut="m"
                        value={comment}
                        setValue={setComment}
                        onBusyChange={setCommentUploading}
                        onKeyDown={(e) => {
                          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                            e.preventDefault();
                            void sendComment();
                          }
                        }}
                        preview={
                          commentPreview ? (
                            <div className="item-comment-preview" aria-label="Comment preview">
                              {comment.trim() ? (
                                <MarkdownBody>{comment}</MarkdownBody>
                              ) : (
                                <p className="muted">Nothing to preview yet.</p>
                              )}
                            </div>
                          ) : undefined
                        }
                        leading={
                          <div
                            className="item-comment-mode"
                            role="group"
                            aria-label="Comment editor mode"
                          >
                            <button
                              type="button"
                              aria-pressed={!commentPreview}
                              onClick={() => setCommentPreview(false)}
                            >
                              Write
                            </button>
                            <button
                              type="button"
                              aria-pressed={commentPreview}
                              onClick={() => setCommentPreview(true)}
                            >
                              Preview
                            </button>
                          </div>
                        }
                      >
                        <button
                          type="submit"
                          className="button primary"
                          title="Send (Cmd+Enter / Ctrl+Enter)"
                          aria-keyshortcuts="Meta+Enter Control+Enter"
                          disabled={saving || commentUploading || !comment.trim()}
                        >
                          {saving
                            ? 'Saving…'
                            : externalReply
                              ? 'Reply on ' + providerName
                              : source
                                ? 'Add internal note'
                                : 'Comment'}
                          {!saving && <kbd>{formatShortcut('mod+enter')}</kbd>}
                        </button>
                      </ImageMarkdownTextarea>
                    </div>
                    {source && (
                      <p className="item-comment-scope">
                        {externalReply
                          ? 'This reply will be visible to everyone with access to ' +
                            source.repository +
                            '.'
                          : 'Internal notes stay in Trestl.'}
                      </p>
                    )}
                  </fieldset>
                </form>
              </section>
            </div>
          </main>
          <aside
            className={`item-properties ${mobilePropertiesExpanded ? 'expanded' : ''}`}
            aria-label="Properties"
          >
            <PublishIssue
              key={item.id}
              item={item}
              repositories={repositories}
              act={gitAction}
              saving={saving}
            />
            {source && (
              <div className="item-repository-state">
                <h3 className="item-rail-label">Repository</h3>
                <span className={`item-source-state ${source.state}`}>
                  <SourceIcon size={13} aria-hidden="true" />{' '}
                  {source.state === 'closed' ? 'Closed' : 'Open'} in {providerName}
                </span>
                <p>
                  {binding?.policy?.syncState
                    ? 'Completing or reopening this item updates the issue.'
                    : 'Issue state and planning status are independent.'}
                </p>
              </div>
            )}
            {source && (
              <h3
                className="item-rail-label"
                title="Repository settings determine which fields synchronize."
              >
                Planning
              </h3>
            )}
            <fieldset id={`item-properties-${id}`} aria-busy={saving || undefined}>
              <div className="item-property-group">
                <Property name={source ? 'Planning status' : 'Status'}>
                  <Select
                    shortcut="s"
                    value={item.status}
                    onChange={(e) => void update({ status: e.target.value as Status })}
                  >
                    {statuses.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </Select>
                </Property>
                <Property name="Priority">
                  <Select
                    shortcut="p"
                    value={item.priority}
                    onChange={(e) => void update({ priority: e.target.value as Priority })}
                  >
                    {priorities.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                </Property>
                <Property name="Assignee">
                  <Select
                    shortcut="a"
                    value={item.assigneeId || ''}
                    placeholder="Unassigned"
                    icon={<UserRound size={15} />}
                    onChange={(e) => void update({ assigneeId: e.target.value || null })}
                  >
                    <option value="">Unassigned</option>
                    {assigneeOptions(
                      data.users,
                      item.assigneeId,
                      itemAccessMembers(item, data),
                    ).map((u) => (
                      <option key={u.id} value={u.id} disabled={u.disabled}>
                        {u.label}
                      </option>
                    ))}
                  </Select>
                </Property>
              </div>
              <div className="item-property-group">
                <Property name="Type">
                  <Select
                    value={item.type}
                    onChange={(e) => void update({ type: e.target.value as ItemType })}
                  >
                    {types.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </Select>
                </Property>
                <Property name="Project">
                  <Select
                    shortcut="shift+p"
                    value={item.projectId || ''}
                    onChange={(e) => void move({ projectId: e.target.value || null })}
                  >
                    <option value="">Personal inbox</option>
                    {data.projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                </Property>
                <Property name="Milestone">
                  <Select
                    aria-label="Milestone"
                    value={item.milestoneId || ''}
                    placeholder="No milestone"
                    disabled={!item.projectId}
                    onChange={(e) => void update({ milestoneId: e.target.value || null })}
                  >
                    <option value="">No milestone</option>
                    {data.milestones
                      .filter((m) => m.projectId === item.projectId)
                      .map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.title}
                        </option>
                      ))}
                  </Select>
                </Property>
                <Property name="Parent">
                  <ParentSelect
                    items={data.items}
                    movingIds={[id]}
                    value={item.parentId}
                    onChange={(parentId) => void move({ parentId })}
                  />
                </Property>
              </div>
              <div className="item-property-group">
                <Property name="Start date">
                  <DateField
                    aria-label="Start date"
                    placeholder="No start date"
                    icon={false}
                    value={item.startDate || ''}
                    rangeStart={item.startDate || undefined}
                    rangeEnd={item.dueDate || undefined}
                    onChange={(value) => void update({ startDate: value || null })}
                  />
                </Property>
                <Property name="Due date">
                  <DateField
                    aria-label="Due date"
                    placeholder="No due date"
                    icon={false}
                    className={dueClass(item)}
                    data-shortcut="shift+d"
                    value={item.dueDate || ''}
                    rangeStart={item.startDate || undefined}
                    rangeEnd={item.dueDate || undefined}
                    onChange={(value) => void update({ dueDate: value || null })}
                  />
                </Property>
                <Property name="Follow up">
                  <DateField
                    aria-label="Follow up"
                    placeholder="No follow-up"
                    icon={false}
                    value={item.followUpDate || ''}
                    onChange={(value) => void update({ followUpDate: value || null })}
                  />
                </Property>
                <Property name="Repeat">
                  <Select
                    value={item.recurrence || ''}
                    placeholder="Does not repeat"
                    onChange={(e) =>
                      void update({
                        recurrence: (e.target.value || null) as WorkItem['recurrence'],
                      })
                    }
                  >
                    <option value="">Does not repeat</option>
                    <option value="daily">Daily</option>
                    <option value="weekly">Weekly</option>
                    <option value="monthly">Monthly</option>
                  </Select>
                </Property>
                {item.recurrence && (
                  <p className="item-property-note">
                    Completing this item schedules the next occurrence.
                  </p>
                )}
              </div>
              <div className="item-property-group">
                <Property name="Visibility">
                  <Select
                    value={item.visibility}
                    onChange={(e) => void update({ visibility: e.target.value as Visibility })}
                  >
                    <option value="workspace">{sharedLabel(item.projectId, data.projects)}</option>
                    <option value="private">Private</option>
                  </Select>
                </Property>
                <ItemAccess item={item} />
                <div
                  className="item-property item-tags"
                  data-property="Tags"
                  onBlur={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget)) void saveTags();
                  }}
                >
                  <label className="item-property-label" htmlFor={`item-tags-${id}`}>
                    Tags
                  </label>
                  <div className="item-tag-list">
                    {item.labels.map((tag) => (
                      <Tag key={tag} name={tag} size="md" onRemove={() => void saveTags(tag)} />
                    ))}
                    <span className="tag-add">
                      <Plus size={14} aria-hidden="true" />
                      <input
                        id={`item-tags-${id}`}
                        className="item-tag-input"
                        data-shortcut="l"
                        placeholder="Add tag"
                        title="Add tags, separated by commas"
                        value={tagDraft}
                        onChange={(e) => setTagDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            e.currentTarget.blur();
                          }
                        }}
                      />
                    </span>
                  </div>
                </div>
              </div>
            </fieldset>
            <button
              className="mobile-property-toggle button ghost sm"
              aria-expanded={mobilePropertiesExpanded}
              aria-controls={`item-properties-${id}`}
              onClick={() => setMobilePropertiesExpanded((value) => !value)}
            >
              {mobilePropertiesExpanded ? 'Fewer properties' : 'More properties'}
            </button>
            <div className="item-rail-actions">
              <button className="item-rail-action" onClick={() => setShowRelation(true)}>
                <Plus size={14} />
                Add relationship
              </button>
              <button className="item-rail-action" onClick={() => setShowLink(true)}>
                <Link2 size={14} />
                Add resource
              </button>
            </div>
            <dl className="item-created-note">
              <div>
                <dt>Created</dt>
                <dd>{shortDate(item.createdAt)}</dd>
              </div>
              <div>
                <dt>Updated</dt>
                <dd>{shortDate(item.updatedAt)}</dd>
              </div>
              {previousIdentifiers.length > 0 && (
                <div>
                  <dt>Previously</dt>
                  <dd>{previousIdentifiers.join(', ')}</dd>
                </div>
              )}
              {item.importedFrom?.identifier && (
                <div>
                  <dt>Imported from</dt>
                  <dd>{item.importedFrom.identifier}</dd>
                </div>
              )}
            </dl>
            {confirmDelete ? (
              <div className="item-delete-confirm" role="alert">
                <strong>Delete {item.identifier}?</strong>
                <p>This removes the item and its discussion. This cannot be undone.</p>
                <div>
                  <button
                    className="button small ghost"
                    disabled={saving}
                    onClick={() => setConfirmDelete(false)}
                  >
                    Cancel
                  </button>
                  <button
                    className="button small danger solid"
                    disabled={saving}
                    onClick={() => void deleteItem()}
                  >
                    Delete
                  </button>
                </div>
              </div>
            ) : (
              <button
                className="item-rail-action item-delete-action"
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 size={14} />
                Delete work item
              </button>
            )}
          </aside>
        </div>
      )}
      {showParent && item && (
        <ParentPicker
          items={[item]}
          onClose={() => setShowParent(false)}
          onSave={(parentId) => move({ parentId })}
        />
      )}
      {accessDialog}
    </>
  );
  return presentation === 'page' ? (
    <ItemPage title={frameTitle} onClose={close} className="item-detail-page">
      <div className="item-sheet-header">{header}</div>
      {body}
    </ItemPage>
  ) : (
    <Modal
      title={frameTitle}
      onClose={close}
      wide
      className={`item-detail-modal ${uiPreferences.itemLayout === 'centered' ? 'item-detail-centered' : ''}`}
      header={header}
      headerClassName="item-sheet-header"
      initialFocus="panel"
      exitKind="item-sheet"
    >
      {body}
    </Modal>
  );
}
