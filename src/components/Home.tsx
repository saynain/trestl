import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Check, CircleCheck, Hourglass, Lightbulb, Plus, Sun } from 'lucide-react';
import type { WorkItem } from '../../shared/types';
import { api, patch, ApiError } from '../lib/api';
import { useApp } from '../lib/context';
import { useShortcuts } from '../lib/keyboard';
import {
  navigate,
  priorities,
  shortDate,
  statuses,
  today,
  types,
  upcomingItems,
} from '../lib/model';
import {
  homeItems,
  homeSection,
  homeTodayKey,
  readHomeToday,
  saveHomeToday,
  tomorrow,
  type HomeSection,
} from '../lib/home';
import { EmptyState, PriorityIcon, StatusIcon } from './ui';
import { DateField } from './DateField';
import { animateHeight, DUR_3, EASE_OUT, reducedMotion } from '../lib/motion';
import ActivityHeatmap from './ActivityHeatmap';
import { UpcomingItems } from './UpcomingItems';
import './home.css';

const sections = [
  {
    id: 'attention',
    label: 'Needs attention',
    description: 'Overdue deadlines, work due today, and follow-ups ready for review.',
    empty: 'Nothing needs your attention',
    hint: 'Overdue work, work due today and follow-ups that are ready appear here.',
  },
  {
    id: 'today',
    label: 'Today',
    description:
      'Your chosen focus for today. Adding here does not change deadlines or notify others.',
    empty: 'No focus chosen for today',
    hint: 'Use the sun on any item to add it to Today. The selection starts fresh each day.',
  },
  {
    id: 'continuing',
    label: 'Continuing',
    description: 'Work in progress or review without an overdue or immediate date.',
    empty: 'Nothing in progress',
    hint: 'Work you start appears here. Deadlines and dated reviews take precedence.',
  },
  {
    id: 'next',
    label: 'Next up',
    description: 'Upcoming dates and tasks you can pick up next.',
    empty: 'Nothing up next',
    hint: 'Capture a task or schedule a follow-up. It can stay in your personal inbox.',
  },
  {
    id: 'someday',
    label: 'Someday',
    description: 'Ideas and backlog items without a date. Keep them here until you’re ready.',
    empty: 'No someday ideas',
    hint: 'Capture as Someday to keep something you might do later.',
  },
  {
    id: 'all',
    label: 'All my work',
    description:
      'Assigned to you, plus unassigned items in your personal inbox. This workspace only.',
    empty: 'No open work',
    hint: 'Capture something you want to do, remember or follow up on. No project needed.',
  },
] as const;

type CaptureKind = 'task' | 'followup' | 'someday';
const captureKinds = [
  { id: 'task', label: 'Task', icon: CircleCheck },
  { id: 'followup', label: 'Follow-up', icon: Hourglass },
  { id: 'someday', label: 'Someday', icon: Lightbulb },
] as const;

function QuickCapture({ scope }: { scope: string }) {
  const { data, refresh, toast, toastAction, openItem, applyItems, removeItems } = useApp();
  const draftKey = `trestl.capture.v1.${scope}`;
  const [draft, setDraft] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(draftKey) || 'null');
      return {
        title: typeof saved?.title === 'string' ? saved.title.slice(0, 240) : '',
        kind: (captureKinds.some((kind) => kind.id === saved?.kind)
          ? saved.kind
          : 'task') as CaptureKind,
        date: typeof saved?.date === 'string' ? saved.date : '',
      };
    } catch {
      return { title: '', kind: 'task' as CaptureKind, date: '' };
    }
  });
  const { title, kind, date } = draft;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [added, setAdded] = useState<WorkItem | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const attemptKey = `${draftKey}.attempt`;
  const [initialAttempt] = useState<{ body: string; key: string; createdAt: number } | null>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(attemptKey) || 'null');
      return typeof saved?.body === 'string' &&
        typeof saved?.key === 'string' &&
        typeof saved.createdAt === 'number' &&
        Date.now() - saved.createdAt < 30 * 60000
        ? saved
        : null;
    } catch {
      return null;
    }
  });
  const pending = useRef(initialAttempt);
  useEffect(() => {
    try {
      if (title || date || kind !== 'task') localStorage.setItem(draftKey, JSON.stringify(draft));
      else localStorage.removeItem(draftKey);
    } catch {
      // Capture remains available if browser storage is disabled.
    }
  }, [draft, draftKey, title, date, kind]);
  async function undoCapture(item: WorkItem) {
    try {
      await api<void>(`/items/${item.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ expectedRevision: item.revision ?? 0 }),
      });
      removeItems([item.id]);
      setAdded((current) => (current?.id === item.id ? null : current));
      toast('Capture removed');
    } catch (e) {
      toast((e as Error).message, 'error');
      if (e instanceof ApiError && e.status === 409) await refresh().catch(() => {});
    }
  }
  async function capture(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !title.trim()) return;
    setSaving(true);
    setError('');
    const submittedDate = String(new FormData(event.currentTarget).get('captureDate') || '');
    if (kind === 'followup' && !submittedDate) {
      setError('Choose a review date for the follow-up.');
      setSaving(false);
      return;
    }
    const body = JSON.stringify({
      title: title.trim(),
      projectId: null,
      assigneeId: data.user.id,
      visibility: 'private',
      type: kind === 'someday' ? 'idea' : kind,
      status: kind === 'someday' ? 'backlog' : 'todo',
      dueDate: kind === 'task' ? submittedDate || null : null,
      followUpDate: kind !== 'task' ? submittedDate || null : null,
    });
    if (pending.current?.body !== body || Date.now() - pending.current.createdAt >= 30 * 60000)
      pending.current = { body, key: crypto.randomUUID(), createdAt: Date.now() };
    try {
      localStorage.setItem(attemptKey, JSON.stringify(pending.current));
    } catch {
      // The in-memory attempt still prevents duplicate retries during this visit.
    }
    try {
      const item = await api<WorkItem>('/items', {
        method: 'POST',
        body,
        headers: { 'Idempotency-Key': pending.current.key },
      });
      pending.current = null;
      try {
        localStorage.removeItem(draftKey);
        localStorage.removeItem(attemptKey);
      } catch {
        // Browser storage may be disabled.
      }
      applyItems([item]);
      setAdded(item);
      setDraft({ title: '', kind: 'task', date: '' });
      navigate('home', undefined, homeSection(item));
      toastAction('Added to your personal inbox', {
        label: 'Open',
        onClick: () => openItem(item.id),
      });
      input.current?.focus();
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        pending.current = null;
        try {
          localStorage.removeItem(attemptKey);
        } catch {}
      }
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  const privacy = `Private, assigned to you, in your personal inbox${
    kind === 'task' ? '' : '. The review date is a reminder, not a delivery deadline'
  }.`;
  return (
    <div className="home-capture-block">
      <form
        className={`home-capture${title ? ' has-text' : ''}`}
        onSubmit={capture}
        aria-label="Add to personal inbox"
        title={privacy}
        data-update-safe={!title && !date && kind === 'task' && !saving ? 'true' : undefined}
      >
        <Plus className="home-capture-icon" size={16} aria-hidden="true" />
        <input
          ref={input}
          className="home-capture-title"
          aria-label="Capture a task, follow-up or idea"
          aria-describedby={hintId}
          placeholder="Capture a task, follow-up or idea"
          value={title}
          onChange={(e) => setDraft({ ...draft, title: e.target.value })}
          maxLength={240}
          required
          disabled={saving}
        />
        <span id={hintId} className="sr-only">
          {privacy}
        </span>
        <div className="home-capture-options">
          <div className="segmented ghost home-capture-kinds" role="group" aria-label="Capture as">
            {captureKinds.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                aria-pressed={kind === id}
                aria-label={label}
                title={label}
                disabled={saving}
                onClick={() => setDraft({ ...draft, kind: id })}
              >
                <Icon size={14} aria-hidden="true" />
                <span>{label}</span>
              </button>
            ))}
          </div>
          <CaptureDate
            value={date}
            kind={kind}
            disabled={saving}
            onChange={(value) => setDraft({ ...draft, date: value })}
          />
          <button className="button primary sm home-capture-add" disabled={!title.trim() || saving}>
            {saving ? 'Adding…' : 'Add'}
          </button>
        </div>
      </form>
      {added && (
        <div className="home-capture-receipt" role="status">
          <Check size={14} aria-hidden="true" />
          <span>
            Added <strong>{added.title}</strong>
          </span>
          <button className="button ghost sm" type="button" onClick={() => openItem(added.id)}>
            Open
          </button>
          <button className="button ghost sm" type="button" onClick={() => void undoCapture(added)}>
            Undo
          </button>
        </div>
      )}
      {error && (
        <div className="form-error home-capture-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

/** The capture date: a due date for tasks, a review date for follow-ups and ideas. */
function CaptureDate({
  value,
  kind,
  disabled,
  onChange,
}: {
  value: string;
  kind: CaptureKind;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const label = kind === 'task' ? 'Due date' : 'Review date';
  return (
    <DateField
      className="home-capture-date"
      variant="ghost"
      icon
      name="captureDate"
      value={value}
      onChange={onChange}
      placeholder={kind === 'task' ? 'Due' : 'Review'}
      aria-label={label}
      title={kind === 'followup' ? `${label} (required for a follow-up)` : label}
      disabled={disabled}
    />
  );
}

/** The Home tab underline's last position, so it can slide across a tab switch. */
let tabHandoff: { transform: string; at: number } | null = null;

export default function Home({ tab }: { tab: string }) {
  const { data } = useApp();
  const scope = `${data.workspace?.id || data.user.workspaceId || 'default'}.${data.user.id}`;
  return <HomeWorkspace key={scope} scope={scope} tab={tab} />;
}

function HomeWorkspace({ tab, scope }: { tab: string; scope: string }) {
  const { data, refresh, toast, toastAction, openItem, applyItems } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLElement>(null);
  const section = sections.find((s) => s.id === tab) || sections[0];
  const date = today();
  const todayKey = homeTodayKey(
    data.workspace?.id || data.user.workspaceId || 'default',
    data.user.id,
    date,
  );
  const [todaySelection, setTodaySelection] = useState<{ key: string; ids: string[] }>(() => ({
    key: todayKey,
    ids: readHomeToday(todayKey),
  }));
  const todayIds = todaySelection.key === todayKey ? todaySelection.ids : readHomeToday(todayKey);
  const selectedToday = new Set(todayIds);
  const items = homeItems(data.items, data.user.id);
  const buckets: Record<HomeSection, WorkItem[]> = {
    attention: [],
    continuing: [],
    next: [],
    someday: [],
  };
  for (const item of items) buckets[homeSection(item, date)].push(item);
  const todayItems = items.filter((item) => selectedToday.has(item.id));
  const visible =
    section.id === 'all' ? items : section.id === 'today' ? todayItems : buckets[section.id];
  // Completed rows stay on screen (checked, struck through) until they fold away.
  const [completing, setCompleting] = useState<Map<string, { item: WorkItem; index: number }>>(
    () => new Map(),
  );
  const rows = [...visible];
  for (const [id, entry] of completing)
    if (!rows.some((item) => item.id === id))
      rows.splice(Math.min(entry.index, rows.length), 0, entry.item);
  const folded = useRef(new Set<string>());
  function forgetCompleting(id: string) {
    setCompleting((current) => {
      if (!current.has(id)) return current;
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  }
  function complete(item: WorkItem) {
    if (busy || completing.has(item.id)) return;
    setCompleting((current) =>
      new Map(current).set(item.id, { item, index: rows.findIndex((row) => row.id === item.id) }),
    );
    const hadFocus = !!document.activeElement?.closest(
      `.home-work-row[data-item-id="${CSS.escape(item.id)}"]`,
    );
    const saved = update(item, { status: 'done' }, 'Work item completed');
    window.setTimeout(() => {
      void saved.then((ok) => {
        const row = root.current?.querySelector<HTMLElement>(
          `.home-work-row[data-item-id="${CSS.escape(item.id)}"]`,
        );
        if (!ok || !row) return forgetCompleting(item.id);
        // Keep keyboard focus in the list when the focused row leaves.
        const active = document.activeElement;
        if (hadFocus && (!active || active === document.body || row.contains(active))) {
          const neighbour = (row.nextElementSibling || row.previousElementSibling) as HTMLElement;
          neighbour?.querySelector<HTMLElement>('.home-item-main')?.focus();
        }
        folded.current.add(item.id);
        row.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: DUR_3,
          easing: EASE_OUT,
          fill: 'forwards',
        });
        void animateHeight(row, 0, { duration: DUR_3 }).then(() => forgetCompleting(item.id));
      });
    }, 400);
  }
  // An undone completion unfolds back into its place.
  useLayoutEffect(() => {
    if (!folded.current.size) return;
    for (const item of visible) {
      if (!folded.current.has(item.id) || completing.has(item.id)) continue;
      folded.current.delete(item.id);
      const row = root.current?.querySelector<HTMLElement>(
        `.home-work-row[data-item-id="${CSS.escape(item.id)}"]`,
      );
      if (!row || reducedMotion()) continue;
      row.animate([{ opacity: 0 }, { opacity: 1 }], { duration: DUR_3, easing: EASE_OUT });
      void animateHeight(row, 'auto', { from: 0, duration: DUR_3 });
    }
  });
  // Section tabs: one underline that slides to the active tab.
  const indicator = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const nav = tabs.current;
    const bar = indicator.current;
    if (!nav || !bar) return;
    const place = () => {
      const active = nav.querySelector<HTMLElement>('[aria-current="page"]');
      if (!active) return;
      bar.style.transform = `translateX(${active.offsetLeft}px) scaleX(${active.offsetWidth})`;
    };
    // Switching tabs remounts the page. If the previous tab's underline was on screen a
    // moment ago, start from there so it slides; otherwise place it without motion.
    const handoff = tabHandoff;
    if (handoff && performance.now() - handoff.at < 300) {
      bar.style.transform = handoff.transform;
      bar.getBoundingClientRect();
      bar.classList.add('is-ready');
    }
    place();
    const frame = window.requestAnimationFrame(() => bar.classList.add('is-ready'));
    const observer = new ResizeObserver(place);
    nav.querySelectorAll('button').forEach((button) => observer.observe(button));
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      tabHandoff = { transform: bar.style.transform, at: performance.now() };
    };
  }, [section.id]);
  const projects = new Map(data.projects.map((project) => [project.id, project.name]));
  useEffect(() => {
    tabs.current
      ?.querySelector<HTMLElement>('[aria-current="page"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [section.id]);
  function toggleToday(item: WorkItem) {
    const ids = selectedToday.has(item.id)
      ? todayIds.filter((id) => id !== item.id)
      : [...todayIds, item.id];
    setTodaySelection({ key: todayKey, ids });
    saveHomeToday(todayKey, ids);
    toast(selectedToday.has(item.id) ? 'Removed from Today' : 'Added to Today');
  }
  function focusItem(direction: number) {
    if (!visible.length) return false;
    const active =
      document.activeElement?.closest<HTMLElement>('[data-item-id]')?.dataset.itemId || focused;
    const index = visible.findIndex((item) => item.id === active);
    const next =
      visible[
        Math.max(
          0,
          Math.min(
            visible.length - 1,
            index < 0 ? (direction > 0 ? 0 : visible.length - 1) : index + direction,
          ),
        )
      ];
    setFocused(next.id);
    root.current
      ?.querySelector<HTMLButtonElement>(`[data-item-id="${next.id}"] .home-item-main`)
      ?.focus();
    return true;
  }
  useShortcuts(
    'list',
    {
      next: () => focusItem(1),
      previous: () => focusItem(-1),
      open: () => {
        const active = document.activeElement;
        if (
          active instanceof HTMLElement &&
          active.closest('button') &&
          !active.classList.contains('home-item-main')
        )
          return false;
        const id =
          document.activeElement?.closest<HTMLElement>('[data-item-id]')?.dataset.itemId || focused;
        if (!id || !visible.some((item) => item.id === id)) return false;
        openItem(id);
        return true;
      },
    },
    { root },
  );
  async function update(item: WorkItem, changes: Partial<WorkItem>, message: string) {
    if (busy) return false;
    setBusy(item.id);
    try {
      const { item: saved } = await patch<{ item: WorkItem }>(`/items/${item.id}`, {
        ...changes,
        expectedRevision: item.revision ?? 0,
      });
      applyItems([saved]);
      if (item.recurrence && changes.status !== undefined && changes.status !== item.status)
        void refresh().catch(() => {});
      const undoChanges = Object.fromEntries(
        Object.keys(changes).map((key) => [key, item[key as keyof WorkItem]]),
      );
      toastAction(message, {
        label: 'Undo',
        onClick: () => {
          void patch<{ item: WorkItem }>(`/items/${saved.id}`, {
            ...undoChanges,
            ...(item.recurrence && saved.status === 'done' && item.status !== 'done'
              ? { undoCompletion: true }
              : {}),
            expectedRevision: saved.revision ?? 0,
          })
            .then(({ item: restored }) => {
              applyItems([restored]);
              if (item.recurrence && changes.status !== undefined) void refresh().catch(() => {});
              toast('Change undone');
            })
            .catch(async (e: unknown) => {
              toast((e as Error).message, 'error');
              if (e instanceof ApiError && e.status === 409) await refresh().catch(() => {});
            });
        },
      });
      return true;
    } catch (e) {
      toast((e as Error).message, 'error');
      if (e instanceof ApiError && e.status === 409) await refresh().catch(() => {});
      return false;
    } finally {
      setBusy(null);
    }
  }
  const counts: Record<(typeof sections)[number]['id'], number> = {
    ...Object.fromEntries(Object.entries(buckets).map(([id, list]) => [id, list.length])),
    today: todayItems.length,
    all: items.length,
  } as Record<(typeof sections)[number]['id'], number>;
  const summary =
    [
      counts.attention && `${counts.attention} need attention`,
      counts.continuing && `${counts.continuing} continuing`,
    ]
      .filter(Boolean)
      .join(', ') || (items.length ? `${items.length} open` : 'Nothing open');
  const heading = new Date(`${date}T12:00:00`).toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  const emptyAction =
    section.id === 'today' && items.length ? (
      <button className="button" onClick={() => navigate('home', undefined, 'all')}>
        Show all my work
      </button>
    ) : section.id === 'attention' || section.id === 'today' ? null : (
      <button
        className="button"
        onClick={() =>
          root.current?.querySelector<HTMLInputElement>('.home-capture-title')?.focus()
        }
      >
        <Plus size={15} />
        Capture
      </button>
    );
  const upcoming = items.filter((item) => item.dueDate);
  return (
    <div className="home-page" ref={root}>
      <div className="home-layout page-column">
        <div className="home-main">
          <header className="home-heading">
            <h1>{heading}</h1>
            <p>{summary}</p>
          </header>
          <QuickCapture scope={scope} />
          <nav ref={tabs} className="home-tabs" aria-label="Personal work">
            {sections.map((s) => (
              <button
                key={s.id}
                className={section.id === s.id ? 'active' : ''}
                aria-current={section.id === s.id ? 'page' : undefined}
                title={s.description}
                onClick={() => navigate('home', undefined, s.id)}
              >
                {s.label}
                <span
                  className={
                    s.id === 'attention' && counts.attention
                      ? 'attention'
                      : counts[s.id]
                        ? ''
                        : 'is-zero'
                  }
                >
                  {counts[s.id]}
                </span>
              </button>
            ))}
            <span ref={indicator} className="home-tabs-indicator" aria-hidden="true" />
          </nav>
          {rows.length ? (
            <ul
              className="home-work-list"
              aria-label={section.label}
              title="J / K to move between items, Enter to open"
            >
              {rows.map((item) => {
                const due = item.dueDate;
                const followUp = item.followUpDate;
                const priority = priorities.find((p) => p.id === item.priority);
                const pinned = selectedToday.has(item.id);
                return (
                  <li
                    key={item.id}
                    className={`home-work-row${focused === item.id ? ' focused' : ''}${completing.has(item.id) ? ' is-completing' : ''}`}
                    data-item-id={item.id}
                    onFocus={() => setFocused(item.id)}
                  >
                    <button
                      className="home-complete"
                      aria-label={`Complete ${item.title}`}
                      title="Complete"
                      disabled={!!busy || completing.has(item.id)}
                      onClick={() => complete(item)}
                    >
                      <StatusIcon status={item.status} />
                      <Check className="home-complete-check" size={14} strokeWidth={2.5} />
                    </button>
                    <button
                      className="home-item-main"
                      title={`${types.find((type) => type.id === item.type)?.name} · ${
                        statuses.find((status) => status.id === item.status)?.name
                      }`}
                      onClick={() => openItem(item.id)}
                    >
                      <strong>{item.title}</strong>
                      <span>
                        {item.projectId
                          ? projects.get(item.projectId) || 'Project'
                          : 'Personal inbox'}
                      </span>
                    </button>
                    <span className="home-row-actions">
                      {followUp && followUp <= date ? (
                        <button
                          className="button ghost sm"
                          disabled={!!busy}
                          title="Move the review to tomorrow. The due date stays the same."
                          aria-label={`Follow up tomorrow: ${item.title}`}
                          onClick={() =>
                            void update(
                              item,
                              { followUpDate: tomorrow(date) },
                              'Follow-up moved to tomorrow',
                            )
                          }
                        >
                          Tomorrow
                        </button>
                      ) : homeSection(item, date) === 'someday' ? (
                        <button
                          className="button ghost sm"
                          disabled={!!busy}
                          aria-label={`Move to Next up: ${item.title}`}
                          onClick={() => void update(item, { status: 'todo' }, 'Ready in Next up')}
                        >
                          Move to Next up
                        </button>
                      ) : null}
                    </span>
                    <span className="home-item-priority" title={priority?.name}>
                      <PriorityIcon priority={item.priority} />
                      <span className="sr-only">{priority?.name}</span>
                    </span>
                    <span className="home-item-dates">
                      {followUp && (
                        <span
                          className={`home-review${followUp <= date ? ' ready' : ''}`}
                          title={`Review ${followUp === date ? 'today' : shortDate(followUp)}`}
                        >
                          <Hourglass size={12} aria-hidden="true" />
                          <span className="sr-only">Review </span>
                          {followUp === date ? 'Today' : shortDate(followUp)}
                        </span>
                      )}
                      {due && (
                        <span
                          className={due < date ? 'overdue' : due === date ? 'due-today' : ''}
                          title={`Due ${due === date ? 'today' : shortDate(due)}`}
                        >
                          <span className="sr-only">Due </span>
                          {due === date ? 'Today' : shortDate(due)}
                        </span>
                      )}
                    </span>
                    <button
                      className={`icon-button sm home-today-toggle${pinned ? ' pinned' : ''}`}
                      aria-pressed={pinned}
                      aria-label={`${pinned ? 'Remove from' : 'Add to'} Today: ${item.title}`}
                      title={pinned ? 'Remove from Today' : 'Add to Today'}
                      onClick={() => toggleToday(item)}
                    >
                      <Sun size={15} />
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <EmptyState title={section.empty} description={section.hint} action={emptyAction} />
          )}
        </div>
        <HomeRail upcoming={upcoming} />
      </div>
    </div>
  );
}

/**
 * The secondary rail beside Home's list on a wide panel (home.css shows it from 1240px): your own
 * recent activity and the next of your dated items. It never changes the main column's layout.
 */
function HomeRail({ upcoming }: { upcoming: WorkItem[] }) {
  const { data } = useApp();
  return (
    <aside className="home-rail" aria-label="Your activity and upcoming work">
      <section className="home-rail-section">
        <ActivityHeatmap
          key={`${data.user.workspaceId}:${data.user.id}`}
          userId={data.user.id}
          compact
          title="Your activity"
          action={
            <a className="home-rail-link" href="#/people" title="Your full activity in People">
              View all
            </a>
          }
        />
      </section>
      <section className="home-rail-section" aria-labelledby="home-upcoming-heading">
        <h2 className="home-rail-title" id="home-upcoming-heading">
          Coming up
          {upcoming.length > 0 && (
            <span title={`${upcoming.length} open items with a due date`}>{upcoming.length}</span>
          )}
        </h2>
        <UpcomingItems items={upcomingItems(upcoming, 5)} empty="No due dates ahead." />
      </section>
    </aside>
  );
}
