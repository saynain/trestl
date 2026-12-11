import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { flushSync } from 'react-dom';
import { DUR_2, EASE_OUT, reducedMotion } from '../lib/motion';
import {
  CalendarDays,
  CircleCheck,
  GitBranch,
  Link2,
  LockKeyhole,
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Diamond,
  Maximize2,
  Plus,
  Search,
  X,
} from 'lucide-react';
import type { Project, WorkItem } from '../../shared/types';
import { useApp } from '../lib/context';
import { blockingRelations, scheduleConflicts } from '../../shared/dependencies';
import { patch } from '../lib/api';
import {
  descendants,
  groupedStatuses,
  isDone,
  itemSearchText,
  shortDate,
  today,
} from '../lib/model';
import { dateAt, dayNumber, scheduleRange, shiftSchedule } from '../lib/gantt';
import { Avatar, EmptyState, Modal, StatusIcon } from './ui';
import { DateField } from './DateField';
import './gantt.css';
import GanttMilestones from './GanttMilestones';
import { criticalPath } from '../lib/critical-path';

type Schedule = { startDate: string | null; dueDate: string | null };
type Drag = {
  item: WorkItem;
  x: number;
  scroll: number;
  edge: 'move' | 'start' | 'end';
  days: number;
  shown?: boolean;
};
/** Grid geometry. Keep in sync with gantt.css (--gantt-row, --gantt-group). */
const ROW = 32;
const GROUP = 32;
const BAR_INSET = 2;
const MOBILE = 760;
/** The left pane width comes from CSS (--gantt-label), which changes with the panel width. */
const labelWidth = (el: HTMLElement) =>
  parseFloat(getComputedStyle(el).getPropertyValue('--gantt-label')) || 320;

export default function GanttView({ project, items }: { project: Project; items: WorkItem[] }) {
  const { data, refresh, toast, openItem, createItem } = useApp();
  const currentDay = dayNumber(today());
  const [origin, setOrigin] = useState(currentDay - (window.innerWidth <= MOBILE ? 1 : 7));
  const [zoom, setZoom] = useState<'weeks' | 'months'>('weeks');
  const [fitDays, setFitDays] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const [showDone, setShowDone] = useState(false);
  const [showDependencies, setShowDependencies] = useState(true);
  const [showCritical, setShowCritical] = useState(false);
  const [milestoneHeight, setMilestoneHeight] = useState(36);
  const [scheduleError, setScheduleError] = useState('');
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [editing, setEditing] = useState<WorkItem | null>(null);
  const [draft, setDraft] = useState<Schedule>({ startDate: null, dueDate: null });
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{
    id: string;
    dates: Schedule;
    edge: Drag['edge'];
  } | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const [available, setAvailable] = useState(900);
  const fixedWidth = useRef(0);
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    // While the timeline is wider than the viewport the width does not affect the grid, so
    // skip those renders (the panel resizes every frame while the sidebar slides).
    const observer = new ResizeObserver(() => {
      const next = el.clientWidth - labelWidth(el);
      setAvailable((previous) =>
        next <= fixedWidth.current && previous <= fixedWidth.current ? previous : next,
      );
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const visible = items.filter(
    (item) =>
      (showDone || !isDone(item)) && itemSearchText(item).includes(search.trim().toLowerCase()),
  );
  const scheduled = visible.filter((item) => scheduleRange(item));
  const unscheduled = visible.filter((item) => !scheduleRange(item));
  const projectIds = descendants(data.projects, project.id);
  const milestones = data.milestones.filter(
    (m) => projectIds.has(m.projectId) && (showDone || !m.completed),
  );
  const count = fitDays || (zoom === 'weeks' ? 42 : 112);
  const cell = fitDays ? Math.max(1, available) / count : zoom === 'weeks' ? 36 : 14;
  const width = Math.max(count * cell, available);
  fixedWidth.current = fitDays ? 0 : count * cell;
  const actualCount = Math.ceil(width / cell);
  // Keep headers bounded even when fitting years of work into one viewport.
  const dayStep = Math.max(1, Math.ceil(12 / cell));
  const days = Array.from(
    { length: Math.ceil(actualCount / dayStep) },
    (_, i) => origin + i * dayStep,
  );
  const monthGroups: { label: string; start: number; length: number }[] = [];
  for (let day = origin; day < origin + actualCount;) {
    const date = new Date(day * 86400000);
    const yearly = actualCount > 730;
    const next = new Date(date);
    next.setUTCDate(1);
    if (yearly) {
      next.setUTCMonth(0);
      next.setUTCFullYear(next.getUTCFullYear() + 1);
    } else next.setUTCMonth(next.getUTCMonth() + 1);
    const end = Math.min(Math.floor(next.getTime() / 86400000), origin + actualCount);
    monthGroups.push({
      label: date.toLocaleDateString('en-GB', {
        ...(yearly ? {} : { month: 'long' as const }),
        year: 'numeric',
        timeZone: 'UTC',
      }),
      start: day - origin,
      length: end - day,
    });
    day = end;
  }
  const workingItems = data.items.map((item) =>
    preview?.id === item.id ? { ...item, ...preview.dates } : item,
  );
  const links = blockingRelations(data.relations || [], workingItems);
  const critical = criticalPath(items, workingItems, data.relations || []);
  const hasCritical = showCritical && critical.criticalIds.size > 0;
  const projectLinks = links.filter((link) =>
    items.some((item) => item.id === link.blocker.id || item.id === link.dependent.id),
  );
  const blockedCount = new Set(
    projectLinks
      .filter(
        (link) => link.state !== 'resolved' && items.some((item) => item.id === link.dependent.id),
      )
      .map((link) => link.dependent.id),
  ).size;
  const conflictCount = projectLinks.filter((link) => link.state === 'conflict').length;
  const undatedCount = projectLinks.filter((link) => link.state === 'undated').length;
  const dependencySummary = projectLinks.length
    ? [
        `${projectLinks.length} ${projectLinks.length === 1 ? 'dependency' : 'dependencies'}`,
        `${blockedCount} blocked`,
        conflictCount > 0 &&
          `${conflictCount} schedule ${conflictCount === 1 ? 'conflict' : 'conflicts'}`,
        undatedCount > 0 && `${undatedCount} need dates`,
      ]
        .filter(Boolean)
        .join(', ') + '. Dependent work starts after its blocker finishes.'
    : 'No dependencies in this project.';
  const draftConflicts = editing
    ? scheduleConflicts({ ...editing, ...draft }, data.items, data.relations || [])
    : [];
  const draftLinks = editing
    ? blockingRelations(
        data.relations || [],
        data.items.map((item) => (item.id === editing.id ? { ...item, ...draft } : item)),
      )
    : [];
  function dependencyBadge(item: WorkItem) {
    const connected = links.filter(
      (link) => link.blocker.id === item.id || link.dependent.id === item.id,
    );
    if (!connected.length) return null;
    const blockers = connected.filter(
      (link) => link.dependent.id === item.id && link.state !== 'resolved',
    );
    const conflict = connected.some((link) => link.state === 'conflict');
    const label = blockers.length
      ? `Blocked by ${blockers.length} unfinished ${blockers.length === 1 ? 'task' : 'tasks'}`
      : `${connected.length} dependencies`;
    return (
      <button
        className={`gantt-dependency-badge ${conflict ? 'conflict' : blockers.length ? 'waiting' : ''}`}
        aria-label={`${item.title}: ${label}${conflict ? ', schedule conflict' : ''}`}
        title={connected
          .map(
            (link) =>
              `${link.dependent.id === item.id ? 'Blocked by' : 'Blocks'} ${link.dependent.id === item.id ? link.blocker.identifier : link.dependent.identifier}: ${link.state}`,
          )
          .join('\n')}
        onClick={() => edit(item)}
      >
        {conflict ? (
          <AlertTriangle size={12} />
        ) : blockers.length ? (
          <LockKeyhole size={12} />
        ) : (
          <Link2 size={12} />
        )}
        <span>{blockers.length || connected.length}</span>
      </button>
    );
  }
  function edit(item: WorkItem) {
    setScheduleError('');
    setDraft({ startDate: item.startDate || null, dueDate: item.dueDate });
    setEditing(item);
  }
  async function save(item: WorkItem, dates: Schedule) {
    setScheduleError('');
    const conflicts = scheduleConflicts({ ...item, ...dates }, data.items, data.relations || []);
    if (conflicts.length) {
      setEditing(item);
      setDraft(dates);
      setPreview(null);
      setScheduleError(
        'These dates overlap linked work. Adjust the dates or review the dependency below.',
      );
      return;
    }
    setBusy(true);
    try {
      await patch(`/items/${item.id}`, { ...dates, expectedRevision: item.revision ?? 0 });
      await refresh();
      setEditing(null);
      toast('Schedule updated');
    } catch (error) {
      setScheduleError((error as Error).message);
      setEditing(item);
      setDraft(dates);
      toast((error as Error).message, 'error');
      await refresh().catch(() => {});
    } finally {
      setBusy(false);
      setPreview(null);
    }
  }
  function begin(event: PointerEvent<HTMLButtonElement>, item: WorkItem) {
    if (busy || event.button !== 0) return;
    const edge = (event.target as HTMLElement).closest<HTMLElement>('[data-edge]')?.dataset.edge as
      Drag['edge'] | undefined;
    drag.current = {
      item,
      x: event.clientX,
      scroll: viewport.current?.scrollLeft || 0,
      edge: edge || 'move',
      days: 0,
    };
    suppressClick.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.style.transition = '';
    event.currentTarget.style.setProperty('--drag-dx', '0px');
  }
  function move(event: PointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    if (!active) return;
    const distance = event.clientX - active.x + (viewport.current?.scrollLeft || 0) - active.scroll;
    if (Math.abs(distance) > 5) suppressClick.current = true;
    const days = Math.round(distance / cell);
    if (!suppressClick.current) return;
    // The bar follows the pointer 1:1: whole days come from the preview dates, the rest
    // of the distance is an offset written straight to the bar.
    const bar = event.currentTarget;
    const offset = `${distance - days * cell}px`;
    if (days !== active.days || !active.shown) {
      active.days = days;
      active.shown = true;
      flushSync(() =>
        setPreview({
          id: active.item.id,
          dates: shiftSchedule(active.item, days, active.edge),
          edge: active.edge,
        }),
      );
    }
    bar.style.setProperty('--drag-dx', offset);
  }
  /** Release: the bar settles from the pointer onto the day it snapped to. */
  function settle(bar: HTMLElement) {
    if (!reducedMotion()) {
      bar.style.transition = ['transform', 'left', 'width']
        .map((property) => `${property} ${DUR_2}ms ${EASE_OUT}`)
        .join(', ');
      window.setTimeout(() => {
        bar.style.transition = '';
      }, DUR_2 + 50);
    }
    bar.style.setProperty('--drag-dx', '0px');
  }
  function finish(event: PointerEvent<HTMLButtonElement>) {
    settle(event.currentTarget);
    const active = drag.current;
    drag.current = null;
    if (active?.days && suppressClick.current)
      void save(active.item, shiftSchedule(active.item, active.days, active.edge));
    else setPreview(null);
  }
  function reset(nextOrigin: number) {
    setOrigin(nextOrigin);
    viewport.current?.scrollTo({ left: 0 });
  }
  function fit() {
    const dates = scheduled.flatMap((item) => {
      const range = scheduleRange(item)!;
      return [range.start, range.end];
    });
    milestones.forEach((m) => {
      if (m.dueDate) dates.push(dayNumber(m.dueDate));
    });
    if (!dates.length) {
      setFitDays(null);
      reset(currentDay - (window.innerWidth <= MOBILE ? 1 : 7));
      return;
    }
    const start = Math.min(...dates);
    const end = Math.max(...dates);
    setFitDays(Math.max(21, end - start + 9));
    reset(start - 4);
  }
  function toggleGroup(id: string) {
    setCollapsed((old) => {
      const next = new Set(old);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  const groups = groupedStatuses
    .map((status) => ({
      ...status,
      items: scheduled
        .filter((item) => item.status === status.id)
        .sort((a, b) => scheduleRange(a)!.start - scheduleRange(b)!.start),
    }))
    .filter((group) => group.items.length);
  const rowCenters = new Map<string, number>();
  let rowY = milestones.length ? milestoneHeight : 0;
  for (const group of groups) {
    rowY += GROUP;
    if (!collapsed.has(group.id))
      for (const item of group.items) {
        rowCenters.set(item.id, rowY + ROW / 2);
        rowY += ROW;
      }
  }
  // Snap to the pixel grid so 1px lines stay crisp.
  const crisp = (value: number) => Math.round(value) + 0.5;
  const dependencyPaths = links.flatMap((link) => {
    const fromCenter = rowCenters.get(link.blocker.id);
    const toCenter = rowCenters.get(link.dependent.id);
    const from = scheduleRange(link.blocker);
    const to = scheduleRange(link.dependent);
    if (
      fromCenter === undefined ||
      toCenter === undefined ||
      !from ||
      !to ||
      !link.blocker.dueDate ||
      from.end < origin ||
      from.end >= origin + actualCount ||
      to.start < origin ||
      to.start >= origin + actualCount
    )
      return [];
    const fromY = crisp(fromCenter);
    const toY = crisp(toCenter);
    const fromX = crisp(
      (from.end - origin + (link.blocker.startDate ? 1 : 0.5)) * cell -
        (link.blocker.startDate ? BAR_INSET : -6),
    );
    const ranged = !!(link.dependent.startDate && link.dependent.dueDate);
    const toX = crisp((to.start - origin + (ranged ? 0 : 0.5)) * cell + (ranged ? BAR_INSET : -6));
    const bend = crisp(fromX + 8);
    // When the dependent starts too close, route along the hairline above its row.
    const laneY = crisp(toCenter - ROW / 2);
    const path =
      toX - fromX > 20
        ? `M ${fromX} ${fromY} H ${Math.min(bend, crisp((fromX + toX) / 2))} V ${toY} H ${toX - 1}`
        : `M ${fromX} ${fromY} H ${bend} V ${laneY} H ${crisp(toX - 8)} V ${toY} H ${toX - 1}`;
    return [{ ...link, path }];
  });
  // Monday columns get a slightly stronger rule than ordinary days.
  const weekOffset = ((7 - ((origin + 3) % 7)) % 7) * cell;
  const style = {
    '--gantt-width': `${width}px`,
    '--gantt-day': `${cell}px`,
    '--gantt-week-offset': `${weekOffset}px`,
  } as CSSProperties;
  const completed = items.filter((item) => item.status === 'done').length;
  const todayInView = currentDay >= origin && currentDay < origin + actualCount;
  const showDayLetters = cell >= 26;
  return (
    <section
      className={`gantt-view ${hasCritical ? 'show-critical' : ''} ${zoom === 'months' || fitDays ? 'is-compact' : ''}`}
      aria-label="Project Gantt chart"
      style={style}
    >
      <div className="gantt-toolbar">
        <button
          className="button"
          onClick={() => {
            setFitDays(null);
            reset(currentDay - (window.innerWidth <= MOBILE ? 1 : 7));
          }}
        >
          Today
        </button>
        <div className="gantt-step">
          <button
            className="icon-button"
            aria-label="Previous period"
            title="Previous period"
            onClick={() => reset(origin - (zoom === 'weeks' ? 14 : 56))}
          >
            <ChevronLeft size={16} />
          </button>
          <button
            className="icon-button"
            aria-label="Next period"
            title="Next period"
            onClick={() => reset(origin + (zoom === 'weeks' ? 14 : 56))}
          >
            <ChevronRight size={16} />
          </button>
        </div>
        <strong className="gantt-range">
          {shortDate(dateAt(origin))} – {shortDate(dateAt(origin + actualCount - 1))},{' '}
          {dateAt(origin + actualCount - 1).slice(0, 4)}
        </strong>
        <label className="gantt-search">
          <Search size={14} />
          <input
            aria-label="Search timeline"
            placeholder="Find an item…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button
              className="icon-button sm"
              aria-label="Clear search"
              onClick={() => setSearch('')}
            >
              <X size={12} />
            </button>
          )}
        </label>
        <div className="gantt-tools">
          <button
            className="button ghost gantt-toggle"
            aria-pressed={showDone}
            aria-label="Completed"
            title="Show completed items and milestones"
            onClick={() => setShowDone((value) => !value)}
          >
            <CircleCheck size={15} />
            <span>Completed</span>
          </button>
          <button
            className="button ghost gantt-toggle"
            aria-pressed={showDependencies}
            aria-label="Dependencies"
            onClick={() => setShowDependencies((value) => !value)}
            title={`Show dependency arrows\n${dependencySummary}`}
          >
            <Link2 size={15} />
            <span>Dependencies</span>
            {conflictCount > 0 && (
              <em
                className="gantt-toggle-alert"
                aria-label={`${conflictCount} schedule ${conflictCount === 1 ? 'conflict' : 'conflicts'}`}
              >
                <AlertTriangle size={12} />
                {conflictCount}
              </em>
            )}
          </button>
          <button
            className="button ghost gantt-toggle"
            aria-pressed={showCritical}
            aria-label="Critical path"
            onClick={() => setShowCritical((value) => !value)}
            title="Highlight tasks with zero scheduling slack"
          >
            <GitBranch size={15} />
            <span>Critical path</span>
          </button>
          <button
            className="button ghost gantt-toggle"
            aria-label="Fit"
            onClick={fit}
            title="Fit all scheduled items"
          >
            <Maximize2 size={15} />
            <span>Fit</span>
          </button>
          <div className="segmented gantt-zoom" role="group" aria-label="Timeline scale">
            {(['weeks', 'months'] as const).map((value) => (
              <button
                key={value}
                aria-pressed={zoom === value && !fitDays}
                onClick={() => {
                  setFitDays(null);
                  setZoom(value);
                }}
              >
                {value === 'weeks' ? 'Weeks' : 'Months'}
              </button>
            ))}
          </div>
          <div
            className="gantt-progress"
            title={`${items.length ? Math.round((completed / items.length) * 100) : 0}% complete`}
          >
            <span>
              {completed} of {items.length} done
            </span>
            <span className="progress-track" aria-hidden="true">
              <span style={{ width: `${items.length ? (completed / items.length) * 100 : 0}%` }} />
            </span>
          </div>
        </div>
      </div>
      {showCritical && (
        <div className="gantt-critical-summary" role="status">
          <div>
            <GitBranch size={14} />
            <strong>
              {critical.status === 'cycle'
                ? 'Resolve circular dependencies to calculate the critical path'
                : critical.status === 'empty'
                  ? 'Add dates to unfinished work to calculate the critical path'
                  : `${critical.criticalIds.size} critical tasks`}
            </strong>
            {critical.status !== 'cycle' && critical.status !== 'empty' && (
              <span>{critical.duration}-day longest chain</span>
            )}
            {critical.status === 'partial' && (
              <span className="gantt-critical-partial">
                Partial: {critical.excluded.length}{' '}
                {critical.excluded.length === 1 ? 'task needs' : 'tasks need'} dates
              </span>
            )}
            {critical.externalCount > 0 && (
              <span>Includes {critical.externalCount} upstream tasks from other projects</span>
            )}
          </div>
          <details>
            <summary>How this is calculated</summary>
            <p>
              Tasks with zero float form the longest dependency chain. Float is the number of days a
              task can slip without extending that chain. Calculated across unfinished project work
              and visible upstream blockers, regardless of search or collapsed groups. Uses full
              planned calendar-day durations; a due-date-only task counts as one day. Resource
              limits, fixed start dates, and gaps between tasks are not modeled. Milestones are
              independent date markers and do not constrain this calculation.
            </p>
            {critical.excluded.length > 0 && (
              <p>
                Missing durations make this an incomplete estimate:{' '}
                {critical.excluded.map((item) => item.identifier).join(', ')}.
              </p>
            )}
            {conflictCount > 0 && (
              <p>
                Existing date conflicts are flagged separately. This highlight analyzes durations
                and dependencies; it does not repair the current schedule.
              </p>
            )}
          </details>
        </div>
      )}
      <div className="gantt-scroll" ref={viewport} tabIndex={0} aria-label="Scrollable timeline">
        <div className="gantt-grid">
          <div className="gantt-header gantt-pair">
            <div className="gantt-label gantt-column-title">
              <span>
                Work item <small>{visible.length}</small>
              </span>
              <span className="gantt-column-schedule">Schedule</span>
            </div>
            <div className="gantt-calendar">
              <div className="gantt-months">
                {monthGroups.map((group) => (
                  <span
                    key={`${group.label}-${group.start}`}
                    style={{ left: group.start * cell, width: group.length * cell }}
                  >
                    <b>{group.label}</b>
                  </span>
                ))}
              </div>
              <div className="gantt-days">
                {days.map((day) => {
                  const weekday = new Date(day * 86400000).getUTCDay();
                  return (
                    <span
                      key={day}
                      className={`${day === currentDay ? 'is-today' : ''} ${weekday === 0 || weekday === 6 ? 'is-weekend' : ''}`}
                      style={{ left: (day - origin) * cell, width: cell * dayStep }}
                    >
                      {showDayLetters ? (
                        <>
                          <small>
                            {new Date(day * 86400000).toLocaleDateString('en', {
                              weekday: 'narrow',
                              timeZone: 'UTC',
                            })}
                          </small>
                          {dateAt(day).slice(8).replace(/^0/, '')}
                        </>
                      ) : dayStep > 1 || weekday === 1 ? (
                        // Label Mondays, where the week rules fall.
                        dateAt(day).slice(8).replace(/^0/, '')
                      ) : (
                        ''
                      )}
                    </span>
                  );
                })}
              </div>
            </div>
          </div>
          <div className="gantt-body">
            <div className="gantt-grid-background" aria-hidden="true">
              {cell >= 20 &&
                days
                  .filter((day) => [0, 6].includes(new Date(day * 86400000).getUTCDay()))
                  .map((day) => (
                    <i key={day} style={{ left: (day - origin) * cell, width: cell }} />
                  ))}
            </div>
            {todayInView && (
              <div
                className="gantt-today-line"
                aria-hidden="true"
                style={{
                  left: `calc(var(--gantt-label) + ${(currentDay - origin + 0.5) * cell}px)`,
                }}
              />
            )}
            {(showDependencies || hasCritical) && dependencyPaths.length > 0 && (
              <svg
                className="gantt-dependency-lines"
                width={width}
                height={rowY}
                aria-label="Task dependencies"
              >
                <defs>
                  <marker
                    id="gantt-arrow"
                    viewBox="0 0 6 6"
                    refX="5"
                    refY="3"
                    markerWidth="6"
                    markerHeight="6"
                    markerUnits="userSpaceOnUse"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 0 L 6 3 L 0 6 z" fill="context-stroke" />
                  </marker>
                </defs>
                {dependencyPaths
                  .filter(
                    (link) => showDependencies || critical.criticalRelations.has(link.relation.id),
                  )
                  .map((link) => (
                    <path
                      key={link.relation.id}
                      d={link.path}
                      className={`${link.state} ${hasCritical && critical.criticalRelations.has(link.relation.id) ? 'is-critical' : ''}`}
                      markerEnd="url(#gantt-arrow)"
                      role="button"
                      tabIndex={0}
                      aria-label={`${link.blocker.identifier} blocks ${link.dependent.identifier}${link.state === 'conflict' ? ': schedule conflict' : ''}`}
                      onClick={() => edit(link.dependent)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          edit(link.dependent);
                        }
                      }}
                    >
                      <title>
                        {link.blocker.identifier} → {link.dependent.identifier}: {link.state}
                      </title>
                    </path>
                  ))}
              </svg>
            )}
            {milestones.length > 0 && (
              <GanttMilestones
                milestones={milestones}
                origin={origin}
                cell={cell}
                count={actualCount}
                viewport={viewport}
                onHeight={setMilestoneHeight}
              />
            )}
            {groups.map((group) => (
              <div key={group.id} className="gantt-group">
                <div className="gantt-pair gantt-group-heading">
                  <button
                    className="gantt-label"
                    aria-expanded={!collapsed.has(group.id)}
                    onClick={() => toggleGroup(group.id)}
                  >
                    {collapsed.has(group.id) ? (
                      <ChevronRight size={14} className="gantt-disclosure" />
                    ) : (
                      <ChevronDown size={14} className="gantt-disclosure" />
                    )}
                    <StatusIcon status={group.id} />
                    <strong>{group.name}</strong>
                    <small>{group.items.length}</small>
                  </button>
                  <div className="gantt-track" />
                </div>
                {!collapsed.has(group.id) &&
                  group.items.map((item) => {
                    const dragging = preview?.id === item.id;
                    const dates = dragging ? preview.dates : item;
                    const range = scheduleRange(dates)!;
                    const left = Math.max(0, (range.start - origin) * cell + BAR_INSET);
                    const right = Math.min(width, (range.end - origin + 1) * cell - BAR_INSET);
                    const inView = range.end >= origin && range.start < origin + actualCount;
                    const point = !dates.startDate || !dates.dueDate;
                    const isCritical = hasCritical && critical.criticalIds.has(item.id);
                    const conflict = links.some(
                      (link) =>
                        link.state === 'conflict' &&
                        (link.blocker.id === item.id || link.dependent.id === item.id),
                    );
                    return (
                      <div
                        className={`gantt-pair gantt-item-row ${dragging ? `is-dragging is-${preview.edge === 'move' ? 'moving' : 'resizing'}` : ''} ${editing?.id === item.id ? 'is-selected' : ''} ${isCritical ? 'is-critical' : ''}`}
                        key={item.id}
                        data-item-id={item.id}
                      >
                        <div className="gantt-label">
                          <button className="gantt-item-name" onClick={() => openItem(item.id)}>
                            <StatusIcon status={item.status} />
                            <span className="gantt-key">{item.identifier}</span>
                            <strong>{item.title}</strong>
                            {isCritical && (
                              <GitBranch
                                size={12}
                                className="gantt-critical-icon"
                                aria-label="Critical task"
                              />
                            )}
                          </button>
                          {dependencyBadge(item)}
                          <Avatar
                            user={data.users.find((user) => user.id === item.assigneeId)}
                            size={20}
                          />
                          <button
                            className="gantt-date-button"
                            onClick={() => edit(item)}
                            title="Edit schedule"
                          >
                            {shortDate(item.dueDate || item.startDate || null)}
                          </button>
                        </div>
                        <div className="gantt-track">
                          {inView ? (
                            <button
                              disabled={busy}
                              data-status={item.status}
                              className={`gantt-bar ${point ? 'is-point' : ''} ${isDone(item) ? 'is-complete' : ''} ${conflict ? 'has-conflict' : ''} ${right - left < 56 ? 'is-narrow' : ''}`}
                              style={
                                point
                                  ? { left: (range.start - origin + 0.5) * cell }
                                  : dragging && preview.edge !== 'move'
                                    ? {
                                        // Resizing follows the pointer on the dragged edge.
                                        left:
                                          preview.edge === 'start'
                                            ? `calc(${left}px + var(--drag-dx, 0px))`
                                            : left,
                                        width: `calc(${Math.max(12, right - left)}px ${preview.edge === 'start' ? '-' : '+'} var(--drag-dx, 0px))`,
                                      }
                                    : { left, width: Math.max(12, right - left) }
                              }
                              aria-label={`Schedule ${item.title}: ${dates.startDate ? shortDate(dates.startDate) : 'No start date'} to ${dates.dueDate ? shortDate(dates.dueDate) : 'No due date'}`}
                              title={`${item.title}${showCritical && critical.float.has(item.id) ? ` · ${critical.float.get(item.id)}d float${critical.criticalIds.has(item.id) ? ' · Critical path' : ''}` : ''}\n${dates.startDate || 'No start'} → ${dates.dueDate || 'No due date'}\nDrag to move. Drag edges to resize. Click to edit dates.`}
                              onPointerDown={(event) => begin(event, item)}
                              onPointerMove={move}
                              onPointerUp={finish}
                              onPointerCancel={(event) => {
                                settle(event.currentTarget);
                                drag.current = null;
                                setPreview(null);
                                suppressClick.current = true;
                              }}
                              onClick={() => {
                                if (!suppressClick.current) edit(item);
                                suppressClick.current = false;
                              }}
                            >
                              <span className="gantt-handle start" data-edge="start" />
                              {point ? (
                                <>
                                  <i className="gantt-point" aria-hidden="true" />
                                  <span className="gantt-point-label">{item.title}</span>
                                </>
                              ) : (
                                <>
                                  {item.status === 'done' && <Check size={12} />}
                                  <span className="gantt-bar-title">{item.title}</span>
                                  {right - left > 80 && (
                                    <small>
                                      {showCritical && critical.float.has(item.id)
                                        ? `${critical.float.get(item.id)}d float`
                                        : `${range.end - range.start + 1}d`}
                                    </small>
                                  )}
                                </>
                              )}
                              <span className="gantt-handle end" data-edge="end" />
                              {dragging && (
                                <span className="gantt-drag-readout" aria-hidden="true">
                                  {dates.startDate && dates.dueDate
                                    ? `${shortDate(dates.startDate)} – ${shortDate(dates.dueDate)}`
                                    : shortDate(dates.dueDate || dates.startDate || null)}
                                </span>
                              )}
                            </button>
                          ) : (
                            <button
                              className={`gantt-offscreen ${range.end < origin ? 'before' : 'after'}`}
                              title="Scroll to this item"
                              onClick={() => reset(range.start - 4)}
                            >
                              {range.end < origin ? <ChevronLeft size={12} /> : null}
                              {shortDate(dateAt(range.start))}
                              {range.end >= origin ? <ChevronRight size={12} /> : null}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
              </div>
            ))}
            {unscheduled.length > 0 && (
              <div className="gantt-group">
                <div className="gantt-pair gantt-group-heading">
                  <button
                    className="gantt-label"
                    aria-expanded={!collapsed.has('unscheduled')}
                    onClick={() => toggleGroup('unscheduled')}
                  >
                    {collapsed.has('unscheduled') ? (
                      <ChevronRight size={14} className="gantt-disclosure" />
                    ) : (
                      <ChevronDown size={14} className="gantt-disclosure" />
                    )}
                    <CalendarDays size={14} className="gantt-group-icon" />
                    <strong>Unscheduled</strong>
                    <small>{unscheduled.length}</small>
                  </button>
                  <div className="gantt-track" />
                </div>
                {!collapsed.has('unscheduled') &&
                  unscheduled.map((item) => (
                    <div
                      key={item.id}
                      className={`gantt-pair gantt-item-row ${editing?.id === item.id ? 'is-selected' : ''}`}
                      data-item-id={item.id}
                    >
                      <div className="gantt-label">
                        <button className="gantt-item-name" onClick={() => openItem(item.id)}>
                          <StatusIcon status={item.status} />
                          <span className="gantt-key">{item.identifier}</span>
                          <strong>{item.title}</strong>
                        </button>
                        {dependencyBadge(item)}
                        <Avatar
                          user={data.users.find((user) => user.id === item.assigneeId)}
                          size={20}
                        />
                        <button className="gantt-date-button is-empty" onClick={() => edit(item)}>
                          Set dates
                        </button>
                      </div>
                      <div className="gantt-track">
                        <button className="gantt-schedule-button" onClick={() => edit(item)}>
                          <Plus size={14} />
                          Schedule item
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            )}
            {!visible.length && (
              <div className="gantt-empty">
                <EmptyState
                  title={search ? 'No matching work items' : 'Nothing on the timeline yet'}
                  description={
                    search
                      ? 'Try another search or include completed items.'
                      : 'Add a work item, then give it a start and due date to build your timeline.'
                  }
                />
              </div>
            )}
            <div className="gantt-pair gantt-add-row">
              <div className="gantt-label">
                <button onClick={() => createItem(project.id)}>
                  <Plus size={14} />
                  Add work item
                </button>
              </div>
              <div className="gantt-track" />
            </div>
          </div>
        </div>
      </div>
      {editing && (
        <Modal
          title="Schedule work item"
          onClose={() => {
            if (!busy) setEditing(null);
          }}
        >
          <form
            className="gantt-schedule-form"
            onSubmit={(event) => {
              event.preventDefault();
              void save(editing, draft);
            }}
          >
            <div className="gantt-form-body">
              <div className="gantt-schedule-item">
                <StatusIcon status={editing.status} />
                <span className="gantt-key">{editing.identifier}</span>
                <strong>{editing.title}</strong>
              </div>
              <div
                className="gantt-date-fields"
                title="Use both dates for a duration, or one date for a single point on the timeline."
              >
                <div className="field">
                  <span>Start date</span>
                  <DateField
                    variant="field"
                    aria-label="Start date"
                    placeholder="No start date"
                    value={draft.startDate || ''}
                    max={draft.dueDate || undefined}
                    rangeStart={draft.startDate || undefined}
                    rangeEnd={draft.dueDate || undefined}
                    onChange={(value) => setDraft({ ...draft, startDate: value || null })}
                  />
                </div>
                <div className="field">
                  <span>Due date</span>
                  <DateField
                    variant="field"
                    aria-label="Due date"
                    placeholder="No due date"
                    value={draft.dueDate || ''}
                    min={draft.startDate || undefined}
                    rangeStart={draft.startDate || undefined}
                    rangeEnd={draft.dueDate || undefined}
                    onChange={(value) => setDraft({ ...draft, dueDate: value || null })}
                  />
                </div>
              </div>
              {(scheduleError || draftConflicts.length > 0) && (
                <div className="gantt-schedule-warning" role="alert">
                  <AlertTriangle size={15} />
                  <span>
                    {scheduleError || 'This schedule overlaps linked work.'}
                    {draftConflicts.map((link) => (
                      <span key={link.relation.id}>
                        {link.dependent.identifier} must start after {link.blocker.identifier}{' '}
                        finishes on {shortDate(link.blocker.dueDate)}.
                      </span>
                    ))}
                  </span>
                </div>
              )}
              <div className="gantt-dependency-details">
                <div className="gantt-dependency-heading">
                  <strong>Dependencies</strong>
                  <button
                    type="button"
                    className="button ghost sm"
                    onClick={() => {
                      setEditing(null);
                      openItem(editing.id);
                    }}
                  >
                    Manage relationships
                  </button>
                </div>
                {draftLinks
                  .filter(
                    (link) => link.blocker.id === editing.id || link.dependent.id === editing.id,
                  )
                  .map((link) => {
                    const incoming = link.dependent.id === editing.id;
                    const other = incoming ? link.blocker : link.dependent;
                    return (
                      <button
                        type="button"
                        key={link.relation.id}
                        className="gantt-dependency-detail"
                        onClick={() => {
                          setEditing(null);
                          openItem(other.id);
                        }}
                      >
                        <StatusIcon status={other.status} />
                        <span className="gantt-dependency-title">
                          <strong>{other.title}</strong>
                          <small>
                            {incoming ? 'Blocked by' : 'Blocks'} {other.identifier}
                            {other.projectId !== editing.projectId ? ' in another project' : ''}
                          </small>
                        </span>
                        <span className={`gantt-dependency-state ${link.state}`}>
                          {link.state === 'resolved'
                            ? 'Resolved'
                            : link.state === 'conflict'
                              ? 'Date conflict'
                              : link.state === 'undated'
                                ? 'Needs dates'
                                : 'Waiting'}
                          <small>
                            {incoming
                              ? `Due ${shortDate(other.dueDate) || 'not set'}`
                              : `Starts ${shortDate(other.startDate || other.dueDate) || 'not set'}`}
                          </small>
                        </span>
                      </button>
                    );
                  })}
                {!draftLinks.some(
                  (link) => link.blocker.id === editing.id || link.dependent.id === editing.id,
                ) && (
                  <p className="gantt-form-hint">
                    No blocking relationships. Add them in the task’s Relationships section.
                  </p>
                )}
              </div>
            </div>
            <div className="modal-footer gantt-schedule-actions">
              <button
                type="button"
                className="button ghost lg"
                disabled={busy}
                onClick={() => setDraft({ startDate: null, dueDate: null })}
              >
                Clear dates
              </button>
              <button
                type="button"
                className="button lg"
                disabled={busy}
                onClick={() => setEditing(null)}
              >
                Cancel
              </button>
              <button className="button primary lg" disabled={busy || draftConflicts.length > 0}>
                {busy ? 'Saving…' : 'Save schedule'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}
