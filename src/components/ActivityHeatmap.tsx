import { useEffect, useId, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import type { ActivityHeatmap as HeatmapData } from '../../shared/types';
import { CalendarDays } from 'lucide-react';
import { api } from '../lib/api';
import { useApp } from '../lib/context';
import {
  activityCalendar,
  activityDayLabel,
  activityYears,
  type HeatmapDay,
} from '../lib/activity-heatmap';
import { Select } from './Select';
import './activity-heatmap.css';

const NOTE =
  'Dates in UTC. Visible activity only: creations, comments, work item changes and project updates. Use arrow keys to move between days.';

/** Weeks shown by the compact presentation (Home's rail): about six months up to this week. */
const COMPACT_WEEKS = 26;

type Resource =
  | { key: string; status: 'loading' }
  | { key: string; status: 'ready'; data: HeatmapData }
  | { key: string; status: 'error'; message: string };

export default function ActivityHeatmap({
  projectId,
  userId,
  compact = false,
  title = 'Activity',
  action,
}: {
  projectId?: string;
  userId?: string;
  /**
   * The rail presentation: the most recent 26 weeks of the current year, no year picker, the
   * total for those weeks. Days, levels and keyboard behaviour are the same as the full view.
   */
  compact?: boolean;
  title?: string;
  /** Shown at the end of the header, such as a link to the full view. */
  action?: ReactNode;
}) {
  const { data } = useApp();
  const currentYear = new Date().getUTCFullYear();
  const [year, setYear] = useState(currentYear);
  const [retry, setRetry] = useState(0);
  const [resource, setResource] = useState<Resource>({ key: '', status: 'loading' });
  const [focused, setFocused] = useState<{ key: string; date: string } | null>(null);
  const [selected, setSelected] = useState<{ key: string; day: HeatmapDay } | null>(null);
  const headingId = useId();
  const noteId = useId();
  const key = JSON.stringify([data.user.workspaceId, data.user.id, projectId, userId, year]);
  const result = resource.key === key ? resource : undefined;
  const calendar = useMemo(
    () => activityCalendar(year, result?.status === 'ready' ? result.data.days : []),
    [year, result],
  );
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ year: String(year) });
    if (projectId) query.set('projectId', projectId);
    if (userId) query.set('userId', userId);
    setResource({ key, status: 'loading' });
    setSelected(null);
    void api<HeatmapData>(`/activity/heatmap?${query}`, { signal: controller.signal })
      .then((response) => {
        if (!controller.signal.aborted) setResource({ key, status: 'ready', data: response });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setResource({
            key,
            status: 'error',
            message: error instanceof Error ? error.message : 'Could not load activity.',
          });
      });
    return () => controller.abort();
  }, [key, year, projectId, userId, retry, data.items, data.projects, data.projectUpdates]);

  const years = useMemo(
    () =>
      activityYears(currentYear, [
        ...data.items.map((item) => item.createdAt),
        ...data.projects.map((project) => project.createdAt),
        ...(data.projectUpdates ?? []).map((update) => update.createdAt),
        `${year}-01-01T00:00:00Z`,
      ]),
    [currentYear, year, data.items, data.projects, data.projectUpdates],
  );
  const todayDate = new Date().toISOString().slice(0, 10);
  const firstFocusDate = year === currentYear ? todayDate : `${year}-01-01`;
  // The compact view shows a window of whole weeks ending with this week (or the year's first
  // weeks early in January); month labels move with it.
  const shown = useMemo(() => {
    if (!compact) return { ...calendar, total: result?.status === 'ready' ? result.data.total : 0 };
    const current = calendar.weeks.findIndex((week) => week.some((day) => day.date === todayDate));
    const end = Math.min(calendar.weeks.length, Math.max(current + 1, COMPACT_WEEKS));
    const start = Math.max(0, end - COMPACT_WEEKS);
    const weeks = calendar.weeks.slice(start, end);
    return {
      weeks,
      months: calendar.months
        .filter((month) => month.column >= start && month.column < end)
        .map((month) => ({ ...month, column: month.column - start })),
      total: weeks.flat().reduce((sum, day) => sum + day.count, 0),
    };
  }, [compact, calendar, result, todayDate]);
  const period = compact ? `the last ${COMPACT_WEEKS} weeks` : String(year);
  return (
    <section
      className={`activity-heatmap${compact ? ' is-compact' : ''}`}
      aria-labelledby={headingId}
    >
      <header className="activity-heatmap-header">
        <h2 id={headingId}>{title}</h2>
        {result?.status === 'ready' &&
          (compact ? (
            <p title={`${shown.total.toLocaleString()} in ${period}`}>
              {shown.total.toLocaleString()}
              <span className="sr-only">
                {' '}
                {shown.total === 1 ? 'activity' : 'activities'} in {period}
              </span>
            </p>
          ) : (
            <p>
              <strong>{result.data.total.toLocaleString()}</strong>{' '}
              {result.data.total === 1 ? 'activity' : 'activities'} in {year}
            </p>
          ))}
        {action && <span className="activity-heatmap-action">{action}</span>}
        {!compact && (
          <span className="activity-heatmap-year">
            <Select
              className="toolbar"
              icon={<CalendarDays size={15} />}
              aria-label="Year"
              value={String(year)}
              onChange={(event) => setYear(Number(event.target.value))}
            >
              {years.map((value) => (
                <option value={value} key={value}>
                  {value}
                </option>
              ))}
            </Select>
          </span>
        )}
      </header>
      {(!result || result.status === 'loading') && (
        <p className="activity-heatmap-loading" role="status">
          Loading activity…
        </p>
      )}
      {result?.status === 'error' && (
        <div className="activity-heatmap-error" role="alert">
          <span>{result.message}</span>
          <button className="button small" onClick={() => setRetry((value) => value + 1)}>
            Retry
          </button>
        </div>
      )}
      {result?.status === 'ready' && (
        <>
          <div
            className="activity-heatmap-scroll"
            tabIndex={0}
            role="region"
            title={NOTE}
            aria-label={
              compact
                ? `Activity calendar for ${period}`
                : `Activity calendar for ${year}; scroll horizontally to see the full year`
            }
            aria-describedby={noteId}
          >
            <div
              className="activity-heatmap-calendar"
              style={{ '--heatmap-weeks': shown.weeks.length } as CSSProperties}
            >
              <div className="activity-heatmap-months" aria-hidden="true">
                {shown.months.map((month) => (
                  <span
                    key={month.label}
                    style={{
                      gridColumn: `${month.column + 1} / span ${Math.min(3, shown.weeks.length - month.column)}`,
                    }}
                  >
                    {month.label}
                  </span>
                ))}
              </div>
              <div className="activity-heatmap-weekdays" aria-hidden="true">
                <span>Mon</span>
                <span>Wed</span>
                <span>Fri</span>
              </div>
              <div className="activity-heatmap-weeks">
                {shown.weeks.map((week, index) => (
                  <div className="activity-heatmap-week" key={index}>
                    {week.map((day, weekday) =>
                      day.date ? (
                        <button
                          key={day.date}
                          type="button"
                          className={`activity-heatmap-day activity-level-${day.level}`}
                          title={activityDayLabel(day)}
                          tabIndex={
                            (focused?.key === key ? focused.date : firstFocusDate) === day.date
                              ? 0
                              : -1
                          }
                          onFocus={() => {
                            setFocused({ key, date: day.date! });
                            setSelected({ key, day });
                          }}
                          aria-label={activityDayLabel(day)}
                          aria-pressed={selected?.key === key && selected.day.date === day.date}
                          onClick={() => setSelected({ key, day })}
                          onKeyDown={(event) => {
                            const offset = {
                              ArrowLeft: -7,
                              ArrowRight: 7,
                              ArrowUp: -1,
                              ArrowDown: 1,
                            }[event.key];
                            if (offset === undefined) return;
                            const buttons = Array.from(
                              event.currentTarget
                                .closest('.activity-heatmap-weeks')!
                                .querySelectorAll<HTMLButtonElement>('button'),
                            );
                            const target = buttons[buttons.indexOf(event.currentTarget) + offset];
                            if (target) {
                              event.preventDefault();
                              target.focus();
                            }
                          }}
                        />
                      ) : (
                        <span
                          key={`padding-${weekday}`}
                          className="activity-heatmap-padding"
                          aria-hidden="true"
                        />
                      ),
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
          <div className="activity-heatmap-footer">
            <p role="status">
              {selected?.key === key
                ? activityDayLabel(selected.day)
                : shown.total
                  ? ''
                  : compact
                    ? `No visible activity in ${period}.`
                    : 'No visible activity in this year yet.'}
            </p>
            <div
              className="activity-heatmap-legend"
              aria-label="Activity intensity from less to more"
              title={NOTE}
            >
              <span>Less</span>
              {[0, 1, 2, 3, 4].map((level) => (
                <span
                  key={level}
                  className={`activity-heatmap-day activity-level-${level}`}
                  aria-hidden="true"
                />
              ))}
              <span>More</span>
            </div>
          </div>
        </>
      )}
      <p className="sr-only" id={noteId}>
        {NOTE}
      </p>
    </section>
  );
}
