import logoUrl from '../../public/trestl-mark.svg?url';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import { Box, Layers, X, Users, Wrench, createLucideIcon } from 'lucide-react';
import type { Priority, Project, Status, User } from '../../shared/types';
import { initials, priorities, statuses, tagColor } from '../lib/model';
import { useExitRef } from './motion';
// Lucide 1.0 removed brand icons; this keeps its former GitHub outline.
export const GitHubIcon = createLucideIcon('Github', [
  [
    'path',
    {
      d: 'M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4',
      key: 'tonef',
    },
  ],
  ['path', { d: 'M9 18c-4.51 2-5-2-7-2', key: '9comsn' }],
]);
export function Logo({ small = false }: { small?: boolean }) {
  return (
    <span className={`logo ${small ? 'small' : ''}`} aria-hidden="true">
      <img src={logoUrl} width="40" height="32" alt="" />
    </span>
  );
}
export function Brand({ small = false }: { small?: boolean }) {
  return (
    <span className={`brand-lockup ${small ? 'small' : ''}`} aria-label="Trestl">
      <Logo small={small} />
      <span className="brand-wordmark" aria-hidden="true">
        trestl
      </span>
    </span>
  );
}
export function Avatar({ user, size = 24 }: { user?: User | null; size?: number }) {
  return (
    <span
      className="avatar"
      title={user?.name || 'Unassigned'}
      style={{
        width: size,
        height: size,
        background: user?.color ? `${user.color}20` : 'var(--surface)',
        color: user?.color || 'var(--muted)',
        fontSize: Math.max(8.5, Math.round(size * 0.4 * 2) / 2),
      }}
    >
      {user ? initials(user.name) : <Users size={size * 0.52} />}
    </span>
  );
}
export function ProjectIcon({
  project,
  size = 18,
}: {
  project?: Pick<Project, 'icon' | 'color'>;
  size?: number;
}) {
  const Icon =
    project?.icon === 'users'
      ? Users
      : project?.icon === 'wrench'
        ? Wrench
        : project?.icon === 'layers'
          ? Layers
          : Box;
  return (
    <Icon size={size} strokeWidth={1.65} style={{ color: project?.color || 'var(--accent)' }} />
  );
}
const statusGlyphs: Record<Status, ReactNode> = {
  backlog: (
    <circle
      cx="7"
      cy="7"
      r="6.25"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeDasharray="2.9 2"
    />
  ),
  todo: <circle cx="7" cy="7" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />,
  in_progress: (
    <>
      <circle cx="7" cy="7" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M7 7V3.5a3.5 3.5 0 0 1 0 7Z" fill="currentColor" />
    </>
  ),
  in_review: (
    <>
      <circle cx="7" cy="7" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M7 7V3.5A3.5 3.5 0 1 1 3.5 7Z" fill="currentColor" />
    </>
  ),
  done: (
    <>
      <circle cx="7" cy="7" r="7" fill="currentColor" />
      <path
        className="glyph-mark"
        d="M4.2 7.2 6.1 9l3.7-3.9"
        fill="none"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  canceled: (
    <>
      <circle cx="7" cy="7" r="7" fill="currentColor" />
      <path
        className="glyph-mark"
        d="m4.9 4.9 4.2 4.2m0-4.2L4.9 9.1"
        fill="none"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </>
  ),
};
/** One 14px glyph family for work item status; colours come from the --status-* tokens. */
export function StatusIcon({ status }: { status: Status }) {
  return (
    <span className={`status-icon ${status}`} title={statuses.find((s) => s.id === status)?.name}>
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
        {statusGlyphs[status] ?? statusGlyphs.todo}
      </svg>
    </span>
  );
}
/** Ascending bars for low to high, a filled square for urgent and a dash for none. */
export function PriorityIcon({ priority }: { priority: Priority }) {
  const level = priority === 'high' ? 3 : priority === 'medium' ? 2 : priority === 'low' ? 1 : 0;
  return (
    <span
      title={priorities.find((p) => p.id === priority)?.name}
      className={`priority-icon priority-${priority}`}
    >
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
        {priority === 'urgent' ? (
          <>
            <rect x="1" y="1" width="12" height="12" rx="3" fill="currentColor" />
            <rect className="glyph-mark" x="6.25" y="3.5" width="1.5" height="4.5" rx=".75" />
            <rect className="glyph-mark" x="6.25" y="9" width="1.5" height="1.5" rx=".75" />
          </>
        ) : priority === 'none' ? (
          <rect x="2.5" y="6.25" width="9" height="1.5" rx=".75" fill="currentColor" />
        ) : (
          <>
            <rect
              className={`bar ${level >= 1 ? 'on' : ''}`}
              x="1.5"
              y="8"
              width="2.5"
              height="5"
              rx=".75"
            />
            <rect
              className={`bar ${level >= 2 ? 'on' : ''}`}
              x="5.75"
              y="5"
              width="2.5"
              height="8"
              rx=".75"
            />
            <rect
              className={`bar ${level >= 3 ? 'on' : ''}`}
              x="10"
              y="2"
              width="2.5"
              height="11"
              rx=".75"
            />
          </>
        )}
      </svg>
    </span>
  );
}
export type TagSize = 'sm' | 'md';
/**
 * A tag: a pill with a dot in the tag's colour (stable per name, see `tagColor`). `sm` (20px) in
 * rows and board cards, `md` (22px) in the item sheet rail and dialogs. With `onRemove`, a remove
 * button appears inside the right edge on hover or keyboard focus without changing the width.
 */
export function Tag({
  name,
  size = 'sm',
  onRemove,
  disabled,
}: {
  name: string;
  size?: TagSize;
  onRemove?: () => void;
  disabled?: boolean;
}) {
  return (
    <span
      className={`tag tag-${size}${onRemove ? ' removable' : ''}`}
      style={{ '--tag-color': tagColor(name) } as CSSProperties}
    >
      <span className="tag-name">{name}</span>
      {onRemove && (
        <button
          type="button"
          className="tag-remove"
          aria-label={`Remove tag ${name}`}
          title={`Remove tag ${name}`}
          disabled={disabled}
          onClick={onRemove}
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </span>
  );
}
/** A tag's colour dot alone, for places that name a tag without its pill (group headers, filters). */
export function TagDot({ name }: { name: string }) {
  return (
    <span
      className="tag-dot"
      aria-hidden="true"
      style={{ '--tag-color': tagColor(name) } as CSSProperties}
    />
  );
}
/**
 * Tags in a dense row or card: at most `max`, then a "+N" pill listing the rest in its tooltip.
 * When the row is too narrow for those, tags collapse into the "+N" one at a time instead of
 * squeezing the title. The nearest `[data-tag-scope]` ancestor is watched for width changes.
 */
export function TagList({
  tags,
  max = 2,
  size = 'sm',
}: {
  tags: string[];
  max?: number;
  size?: TagSize;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [fit, setFit] = useState(max);
  const shown = Math.min(fit, max, tags.length);
  const rest = tags.slice(shown);
  const key = `${max}\n${tags.join('\n')}`;
  const [measuredKey, setMeasuredKey] = useState(key);
  if (measuredKey !== key) {
    // New tags: measure again from the full set.
    setMeasuredKey(key);
    setFit(max);
  }
  // After layout: when the last chip wrapped out of the single visible line, show one tag fewer.
  useLayoutEffect(() => {
    const list = ref.current;
    if (!list || shown === 0) return;
    const first = list.firstElementChild as HTMLElement | null;
    const last = list.lastElementChild as HTMLElement | null;
    if (first && last && last.offsetTop > first.offsetTop) setFit(shown - 1);
  });
  // When the surrounding row or card changes width, start again from the full set.
  useEffect(() => {
    const scope = ref.current?.closest('[data-tag-scope]') ?? ref.current?.parentElement;
    if (!scope || typeof ResizeObserver === 'undefined') return;
    let width = scope.getBoundingClientRect().width;
    const observer = new ResizeObserver(([entry]) => {
      const next = entry.contentRect.width;
      if (Math.abs(next - width) < 1) return;
      width = next;
      setFit(max);
    });
    observer.observe(scope);
    return () => observer.disconnect();
  }, [max]);
  if (!tags.length) return null;
  return (
    <span className="tag-list" ref={ref}>
      {tags.slice(0, shown).map((tag) => (
        <Tag key={tag} name={tag} size={size} />
      ))}
      {rest.length > 0 && (
        <span className={`tag tag-${size} tag-more`} title={rest.join(', ')}>
          +{rest.length}
        </span>
      )}
    </span>
  );
}
/**
 * A compact segmented control. `navigation` marks the selected option as the current page
 * (for view switches that change the route) instead of a pressed toggle.
 */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  navigation = false,
  className = '',
}: {
  label: string;
  options: readonly { value: T; label: string; icon?: ReactNode; title?: string }[];
  value: T | undefined;
  onChange: (value: T) => void;
  navigation?: boolean;
  className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const selectedIndex = options.findIndex((option) => option.value === value);
  // One thumb slides to the selected option. It is placed before the first paint and only
  // animates from then on.
  useLayoutEffect(() => {
    const group = root.current;
    if (!group) return;
    const place = () => {
      const button = group.querySelectorAll<HTMLElement>(':scope > button')[selectedIndex];
      const thumb = group.querySelector<HTMLElement>(':scope > .segmented-thumb');
      if (!thumb) return;
      thumb.hidden = !button;
      if (!button) return;
      group.style.setProperty('--thumb-x', `${button.offsetLeft}px`);
      group.style.setProperty('--thumb-width', `${button.offsetWidth}px`);
    };
    place();
    const frame = requestAnimationFrame(() => {
      if (group.isConnected) group.dataset.thumb = 'ready';
    });
    const observer = new ResizeObserver(place);
    observer.observe(group);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [selectedIndex, options.length]);
  return (
    <div ref={root} className={`segmented has-thumb ${className}`} role="group" aria-label={label}>
      <span className="segmented-thumb" aria-hidden="true" hidden={selectedIndex < 0} />
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            title={option.title}
            aria-pressed={navigation ? undefined : selected}
            aria-current={navigation && selected ? 'page' : undefined}
            onClick={() => onChange(option.value)}
          >
            {option.icon}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

const focusableSelector =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
// WebKit does not focus buttons on click, so a dialog opened by a click finds `<body>` focused.
// Remember the control under the last pointer press so focus can return to it on close.
let lastPointerTarget: { element: HTMLElement; time: number } | null = null;
if (typeof document !== 'undefined')
  document.addEventListener(
    'pointerdown',
    (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const element = target?.closest<HTMLElement>(focusableSelector);
      lastPointerTarget = element ? { element, time: Date.now() } : null;
    },
    true,
  );
// Open modal panels, most recent last. Document order cannot tell which is on top: a dialog
// opened from inside the item sheet (New subtask) may render before the sheet.
const modalStack: HTMLElement[] = [];
function dialogOpener() {
  const active = document.activeElement as HTMLElement | null;
  if (active && active !== document.body) return active;
  if (
    lastPointerTarget &&
    lastPointerTarget.element.isConnected &&
    Date.now() - lastPointerTarget.time < 2000
  )
    return lastPointerTarget.element;
  return active;
}

export function Modal({
  title,
  onClose,
  children,
  wide = false,
  className = '',
  initialFocus = 'auto',
  header,
  headerClassName = '',
  exitKind,
}: {
  /** The dialog's accessible name; shown as the heading unless `header` replaces it. */
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  className?: string;
  initialFocus?: 'auto' | 'panel';
  /** Custom header content in place of the title heading. The close button stays at the right. */
  header?: ReactNode;
  headerClassName?: string;
  /**
   * Groups dialogs that replace one another in place, such as the item sheet stepping to the
   * next item: a replacement in the same commit neither exits nor enters.
   */
  exitKind?: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const overlay = useExitRef<HTMLDivElement>(null, exitKind);
  const close = useRef(onClose);
  close.current = onClose;
  // Read during the first render: an autofocused field inside the dialog takes focus on commit,
  // before effects run, so the effect would otherwise record that field as the opener.
  const [opener] = useState(dialogOpener);
  useEffect(() => {
    const prev = opener;
    let tabBackwards = false;
    let tabCheck = 0;
    const wrapFocus = () => {
      if (!isTopmost()) return;
      const els = tabbable();
      (tabBackwards ? els[els.length - 1] : els[0])?.focus();
    };
    const isTopmost = () => {
      const me = panel.current;
      if (!me || modalStack[modalStack.length - 1] !== me) return false;
      // A popover dialog opened later (date picker, project picker) handles its own keys.
      return !Array.from(document.querySelectorAll('[role="dialog"]')).some(
        (dialog) =>
          dialog !== me &&
          !dialog.classList.contains('modal-panel') &&
          me.compareDocumentPosition(dialog) & Node.DOCUMENT_POSITION_FOLLOWING,
      );
    };
    const self = panel.current;
    if (self) modalStack.push(self);
    const focus = () => {
      if (panel.current?.contains(document.activeElement)) return;
      if (initialFocus === 'panel') {
        panel.current?.focus();
        return;
      }
      const first =
        panel.current?.querySelector<HTMLElement>('[autofocus],[data-autofocus]') ||
        panel.current?.querySelector<HTMLElement>('input:not([type=hidden]),textarea') ||
        panel.current?.querySelector<HTMLElement>('select,button,[tabindex="0"]');
      first?.focus();
    };
    const timer = window.setTimeout(focus, 30);
    const tabbable = () =>
      Array.from(
        panel.current?.querySelectorAll<HTMLElement>(
          'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex="0"]',
        ) || [],
      ).filter((el) => el.offsetParent !== null);
    const handler = (event: KeyboardEvent) => {
      if (!isTopmost()) return;
      if (event.key === 'Escape') {
        event.stopPropagation();
        close.current();
      }
      if (event.key === 'Tab') {
        tabBackwards = event.shiftKey;
        const els = tabbable();
        const first = els[0],
          last = els[els.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        } else {
          // WebKit can also Tab out of the page altogether, which leaves `<body>` focused
          // and fires no `focusin`: check where the default move landed.
          window.clearTimeout(tabCheck);
          tabCheck = window.setTimeout(() => {
            if (document.activeElement === document.body || !document.activeElement) wrapFocus();
          });
        }
      }
    };
    // WebKit's default Tab order skips buttons, so it can step past the last control the
    // trap knows about and leave the dialog. Pull focus back inside the top-most dialog.
    const guard = (event: FocusEvent) => {
      const target = event.target as Node | null;
      if (!target || !panel.current || panel.current.contains(target) || !isTopmost()) return;
      // Another dialog (opened from this one) or a popover manages its own focus.
      if (
        target instanceof Element &&
        target.closest('[role="dialog"], [popover], .popover, .profile-popover')
      )
        return;
      wrapFocus();
    };
    document.addEventListener('keydown', handler);
    document.addEventListener('focusin', guard);
    const old = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      clearTimeout(timer);
      clearTimeout(tabCheck);
      const index = self ? modalStack.indexOf(self) : -1;
      if (index >= 0) modalStack.splice(index, 1);
      document.removeEventListener('keydown', handler);
      document.removeEventListener('focusin', guard);
      document.body.style.overflow = old;
      prev?.focus();
    };
  }, []);
  return (
    <div
      ref={overlay}
      className="modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        tabIndex={-1}
        className={`modal-panel ${wide ? 'modal-wide' : ''} ${className}`}
        role="dialog"
        aria-modal="true"
        aria-label={title || 'Work item'}
      >
        <div className={`modal-header ${header ? 'modal-header-custom' : ''} ${headerClassName}`}>
          {header ?? (title ? <h2>{title}</h2> : <span />)}
          <button
            type="button"
            className="icon-button modal-close"
            aria-label="Close dialog"
            onClick={onClose}
          >
            <X size={header ? 16 : 18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
const fieldSizing =
  typeof CSS !== 'undefined' && typeof CSS.supports === 'function'
    ? CSS.supports('field-sizing', 'content')
    : true;
/**
 * Grows the textareas matching `selector` inside `root` with its content, for browsers without
 * `field-sizing: content` (the desktop app's system WebKit before Safari 26). CSS min-height and
 * max-height still apply. Does nothing where `field-sizing` is supported.
 */
export function useAutoGrow(root: RefObject<HTMLElement | null>, selector: string, value: string) {
  useLayoutEffect(() => {
    if (fieldSizing) return;
    root.current?.querySelectorAll<HTMLTextAreaElement>(selector).forEach((textarea) => {
      textarea.style.height = '0px';
      const borders = textarea.offsetHeight - textarea.clientHeight;
      textarea.style.height = `${textarea.scrollHeight + borders}px`;
    });
  }, [root, selector, value]);
}
export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <div className="empty-icon">{icon || <Layers size={26} />}</div>
      <h3>{title}</h3>
      {description && <p>{description}</p>}
      {action}
    </div>
  );
}
