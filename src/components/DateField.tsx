import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { shortDate, today as todayIso } from '../lib/model';
import { setOrigin, useExitRef } from './motion';
import './date-field.css';

type Props = {
  /** ISO `yyyy-mm-dd`, or '' when unset. */
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  'aria-label'?: string;
  variant?: 'ghost' | 'field' | 'pill';
  /** Leading calendar icon. */
  icon?: boolean;
  /** Optional ISO dates; when both are known the days between them are tinted. */
  rangeStart?: string;
  rangeEnd?: string;
  min?: string;
  max?: string;
  disabled?: boolean;
  id?: string;
  className?: string;
  /** Submits the value with a surrounding form under this name (hidden input). */
  name?: string;
  title?: string;
  'data-shortcut'?: string;
};

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const pad = (value: number) => String(value).padStart(2, '0');
const toIso = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
function fromIso(value?: string | null): Date | null {
  const match = value ? ISO.exec(value.slice(0, 10)) : null;
  if (!match) return null;
  const date = new Date(+match[1], +match[2] - 1, +match[3], 12);
  return date.getMonth() === +match[2] - 1 ? date : null;
}
const addDays = (date: Date, days: number) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 12);
function addMonths(date: Date, months: number) {
  const target = new Date(date.getFullYear(), date.getMonth() + months, 1, 12);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0, 12).getDate();
  target.setDate(Math.min(date.getDate(), last));
  return target;
}
/** Monday-first weekday index (0 = Monday). */
const weekday = (date: Date) => (date.getDay() + 6) % 7;

/** Formats an ISO date the way the rest of the app does ("21 Dec"), adding the year when it is not this year. */
export function formatDateLabel(value: string) {
  const date = fromIso(value);
  if (!date) return '';
  if (date.getFullYear() === new Date().getFullYear()) return shortDate(value);
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Parses typed dates: `d/m`, `d/m/yy`, `d/m/yyyy` (also with `.` or `-`) and `yyyy-mm-dd`. */
export function parseTypedDate(text: string, reference = new Date()): string | null {
  const input = text.trim();
  if (!input) return null;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(input);
  const dmy = /^(\d{1,2})[/.\-\s](\d{1,2})(?:[/.\-\s](\d{2}|\d{4}))?$/.exec(input);
  let year: number, month: number, day: number;
  if (iso) [year, month, day] = [+iso[1], +iso[2], +iso[3]];
  else if (dmy) {
    day = +dmy[1];
    month = +dmy[2];
    year = dmy[3] ? (dmy[3].length === 2 ? 2000 + +dmy[3] : +dmy[3]) : reference.getFullYear();
  } else return null;
  const date = new Date(year, month - 1, day, 12);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day)
    return null;
  return toIso(date);
}

const weekdayNames = (() => {
  const short = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
  const long = new Intl.DateTimeFormat(undefined, { weekday: 'long' });
  // 1 January 2024 was a Monday.
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(2024, 0, 1 + index, 12);
    return { short: short.format(date).replace(/\.$/, '').slice(0, 2), long: long.format(date) };
  });
})();
const monthTitle = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
const dayLabel = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

/** A date button with a popover calendar in the top layer. Value in and out is an ISO date string. */
export function DateField({
  value,
  onChange,
  placeholder = 'Date',
  'aria-label': ariaLabel,
  variant = 'ghost',
  icon = true,
  rangeStart,
  rangeEnd,
  min,
  max,
  disabled,
  id: suppliedId,
  className = '',
  name,
  title,
  'data-shortcut': shortcut,
}: Props) {
  const uid = useId();
  const id = suppliedId || `date-${uid}`;
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelRef = useExitRef(panel, 'picker');
  const input = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [active, setActive] = useState(() => fromIso(value) ?? fromIso(todayIso())!);
  const [gridFocused, setGridFocused] = useState(false);
  const label = ariaLabel || placeholder;
  const selected = fromIso(value);
  const formatted = formatDateLabel(value);
  const todayValue = todayIso();
  const typed = text.trim() ? parseTypedDate(text) : null;
  const typedInvalid = !!text.trim() && (!typed || !inRange(typed));

  function inRange(iso: string) {
    return (!min || iso >= min) && (!max || iso <= max);
  }
  function close(restoreFocus = true) {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  }
  function show() {
    if (disabled) return;
    setText('');
    setActive(fromIso(value) ?? fromIso(todayValue)!);
    setGridFocused(false);
    setOpen(true);
  }
  function choose(next: string) {
    if (next && !inRange(next)) return;
    close();
    if (next !== value) onChange(next);
  }

  useLayoutEffect(() => {
    if (!open || !panel.current || !trigger.current) return;
    const popup = panel.current;
    const position = () => {
      const rect = trigger.current!.getBoundingClientRect();
      const viewport = window.visualViewport;
      const width = viewport?.width ?? window.innerWidth;
      const height = viewport?.height ?? window.innerHeight;
      const offsetTop = viewport?.offsetTop ?? 0;
      const offsetLeft = viewport?.offsetLeft ?? 0;
      // Layout size, not the box the enter animation is scaling.
      const box = { width: popup.offsetWidth, height: popup.offsetHeight };
      const below = height + offsetTop - rect.bottom - 14;
      const above = rect.top - offsetTop - 14;
      const upwards = below < box.height && above > below;
      popup.style.left = `${Math.max(offsetLeft + 8, Math.min(rect.left, width + offsetLeft - box.width - 8))}px`;
      popup.style.top = `${upwards ? Math.max(offsetTop + 8, rect.top - box.height - 6) : Math.min(rect.bottom + 6, Math.max(offsetTop + 8, height + offsetTop - box.height - 8))}px`;
      setOrigin(popup, rect);
    };
    // The top layer avoids clipping inside scrollable dialogs, sheets and rails.
    popup.showPopover();
    position();
    input.current?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (!popup.contains(event.target as Node) && !trigger.current?.contains(event.target as Node))
        close(false);
    };
    const scroll = (event: Event) => {
      if (!popup.contains(event.target as Node)) position();
    };
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', scroll, true);
    window.visualViewport?.addEventListener('resize', position);
    window.visualViewport?.addEventListener('scroll', position);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', scroll, true);
      window.visualViewport?.removeEventListener('resize', position);
      window.visualViewport?.removeEventListener('scroll', position);
      if (popup.isConnected) popup.hidePopover();
    };
  }, [open]);

  // Keep keyboard focus on the active day while the grid has focus.
  useEffect(() => {
    if (open && gridFocused)
      grid.current?.querySelector<HTMLButtonElement>(`[data-date="${toIso(active)}"]`)?.focus();
  }, [active, open, gridFocused]);

  const weeks = useMemo(() => {
    const first = new Date(active.getFullYear(), active.getMonth(), 1, 12);
    const start = addDays(first, -weekday(first));
    const last = new Date(active.getFullYear(), active.getMonth() + 1, 0, 12);
    const count = Math.ceil((weekday(first) + last.getDate()) / 7);
    return Array.from({ length: count }, (_, week) =>
      Array.from({ length: 7 }, (_, day) => addDays(start, week * 7 + day)),
    );
  }, [active.getFullYear(), active.getMonth()]);

  const hasRange = !!rangeStart && !!rangeEnd && rangeStart <= rangeEnd;
  const quick = [
    { label: 'Today', value: todayValue },
    { label: 'Tomorrow', value: toIso(addDays(fromIso(todayValue)!, 1)) },
    {
      label: 'Next week',
      value: toIso(addDays(fromIso(todayValue)!, 7 - weekday(fromIso(todayValue)!))),
      title: 'Monday next week',
    },
  ];

  function onPanelKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // Keep dialog, sheet and global shortcuts from reacting while the calendar is open.
    event.stopPropagation();
    const inInput = event.target === input.current;
    const editing = inInput && !!text;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === 'Enter') {
      if (event.target instanceof HTMLButtonElement && !event.target.dataset.date) return;
      event.preventDefault();
      if (editing) {
        if (typed && inRange(typed)) choose(typed);
      } else choose(toIso(active));
      return;
    }
    const move: Record<string, () => Date> = {
      ArrowLeft: () => addDays(active, -1),
      ArrowRight: () => addDays(active, 1),
      ArrowUp: () => addDays(active, -7),
      ArrowDown: () => addDays(active, 7),
      PageUp: () => addMonths(active, event.shiftKey ? -12 : -1),
      PageDown: () => addMonths(active, event.shiftKey ? 12 : 1),
      Home: () => addDays(active, -weekday(active)),
      End: () => addDays(active, 6 - weekday(active)),
    };
    if (!move[event.key]) {
      // Typing digits from the grid continues in the text field.
      if (!inInput && /^[\d/.\-]$/.test(event.key) && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        setGridFocused(false);
        setText((current) => current + event.key);
        input.current?.focus();
      }
      return;
    }
    if (editing && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    setActive(move[event.key]());
  }

  return (
    <span className={`date-field ${className}`.trim()}>
      <button
        ref={trigger}
        id={id}
        type="button"
        className={`date-field-trigger is-${variant} ${value ? 'has-value' : ''}`}
        disabled={disabled}
        data-shortcut={shortcut}
        title={title || (formatted ? `${label}: ${formatted}` : label)}
        aria-label={`${label}: ${formatted || 'none'}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${id}-calendar` : undefined}
        onClick={(event) => {
          event.stopPropagation();
          if (open) close();
          else show();
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            event.stopPropagation();
            show();
          }
        }}
      >
        {icon && <CalendarDays className="date-field-icon" size={14} aria-hidden="true" />}
        <span className={formatted ? 'date-field-value' : 'date-field-placeholder'}>
          {formatted || placeholder}
        </span>
      </button>
      {name !== undefined && <input type="hidden" name={name} value={value} />}
      {open &&
        createPortal(
          <div
            ref={panelRef}
            id={`${id}-calendar`}
            popover="manual"
            role="dialog"
            aria-label={`Choose ${label.toLowerCase()}`}
            className="date-field-panel"
            onKeyDown={onPanelKeyDown}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => {
              event.stopPropagation();
              // WebKit does not focus buttons on click: it moves focus to the nearest
              // focusable ancestor (the dialog or sheet), which would read as leaving the
              // calendar and close it before the click lands. Keep focus where it is.
              if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
            }}
            onClick={(event) => event.stopPropagation()}
            onBlur={(event) => {
              const next = event.relatedTarget as Node | null;
              // Focus moving to an ancestor (a dialog panel in WebKit) is not leaving the calendar.
              if (
                next &&
                !panel.current?.contains(next) &&
                !next.contains(panel.current) &&
                next !== trigger.current
              )
                close(false);
            }}
          >
            <div className={`date-field-entry ${typedInvalid ? 'invalid' : ''}`}>
              <input
                ref={input}
                value={text}
                inputMode="numeric"
                autoComplete="off"
                spellCheck={false}
                placeholder="Type a date, e.g. 21/12"
                aria-label={`Type ${label.toLowerCase()}`}
                aria-invalid={typedInvalid || undefined}
                onFocus={() => setGridFocused(false)}
                onChange={(event) => {
                  setText(event.target.value);
                  const parsed = parseTypedDate(event.target.value);
                  if (parsed) setActive(fromIso(parsed)!);
                }}
              />
              {typed && !typedInvalid && (
                <span className="date-field-preview" aria-live="polite">
                  {formatDateLabel(typed)}
                </span>
              )}
            </div>
            <div className="date-field-month">
              <span className="date-field-title" aria-live="polite">
                {monthTitle.format(active)}
              </span>
              <button
                type="button"
                className="icon-button sm"
                aria-label="Previous month"
                title="Previous month (Page Up)"
                onClick={() => setActive(addMonths(active, -1))}
              >
                <ChevronLeft size={15} />
              </button>
              <button
                type="button"
                className="icon-button sm"
                aria-label="Next month"
                title="Next month (Page Down)"
                onClick={() => setActive(addMonths(active, 1))}
              >
                <ChevronRight size={15} />
              </button>
            </div>
            <div
              ref={grid}
              role="grid"
              aria-label={monthTitle.format(active)}
              className="date-field-grid"
              onFocus={() => setGridFocused(true)}
            >
              <div role="row" className="date-field-row date-field-weekdays">
                {weekdayNames.map((name) => (
                  <span
                    role="columnheader"
                    key={name.long}
                    title={name.long}
                    aria-label={name.long}
                  >
                    {name.short}
                  </span>
                ))}
              </div>
              {weeks.map((week) => (
                <div role="row" className="date-field-row" key={toIso(week[0])}>
                  {week.map((day) => {
                    const iso = toIso(day);
                    const isActive = iso === toIso(active);
                    const outside = day.getMonth() !== active.getMonth();
                    const blocked = !inRange(iso);
                    const ranged = hasRange && iso >= rangeStart! && iso <= rangeEnd!;
                    return (
                      <span role="gridcell" key={iso} aria-selected={iso === value}>
                        <button
                          type="button"
                          data-date={iso}
                          tabIndex={isActive ? 0 : -1}
                          disabled={blocked}
                          aria-label={dayLabel.format(day)}
                          aria-current={iso === todayValue ? 'date' : undefined}
                          className={[
                            'date-field-day',
                            outside && 'outside',
                            isActive && 'is-active',
                            iso === todayValue && 'today',
                            iso === value && 'selected',
                            ranged && 'in-range',
                            ranged && iso === rangeStart && 'range-start',
                            ranged && iso === rangeEnd && 'range-end',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          onClick={() => choose(iso)}
                        >
                          {day.getDate()}
                        </button>
                      </span>
                    );
                  })}
                </div>
              ))}
            </div>
            <div className="date-field-footer">
              {quick.map((option) => (
                <button
                  key={option.label}
                  type="button"
                  className="button ghost sm"
                  title={
                    option.title
                      ? `${option.title}, ${formatDateLabel(option.value)}`
                      : formatDateLabel(option.value)
                  }
                  disabled={!inRange(option.value)}
                  onClick={() => choose(option.value)}
                >
                  {option.label}
                </button>
              ))}
              {selected && (
                <button
                  type="button"
                  className="button ghost sm date-field-clear"
                  onClick={() => choose('')}
                >
                  Clear
                </button>
              )}
            </div>
          </div>,
          trigger.current?.closest('[role="dialog"], .popover, .profile-popover') || document.body,
        )}
    </span>
  );
}
