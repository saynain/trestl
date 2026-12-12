/*
 * Menu: an action menu in the top layer with items, check and radio items, labels, separators,
 * shortcuts and submenus.
 *
 * - Submenus open to the side on hover (after 80ms) or with ArrowRight / Enter, close with
 *   ArrowLeft / Esc, and flip to the left when there is no room. A safe triangle between the
 *   pointer and an open submenu keeps diagonal travel towards it from closing it or opening a
 *   sibling.
 * - Keyboard: arrows, Home / End, typeahead, Enter / Space; Esc closes one level, Tab closes all.
 *   Focus returns to the trigger.
 * - Motion: each level grows from the corner or edge nearest its trigger and exits faster
 *   (motion.ts).
 */
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronRight } from 'lucide-react';
import { setOrigin, useExitRef } from './motion';
import './menu.css';

type ItemBase = {
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  /** Secondary text after the label, such as an email address. */
  hint?: string;
};
export type MenuEntry =
  | (ItemBase & {
      kind?: 'item';
      onSelect: () => void;
      shortcut?: string;
      danger?: boolean;
    })
  | (ItemBase & {
      /** Toggles in place; the menu stays open. */
      kind: 'check';
      checked: boolean;
      onSelect: () => void;
    })
  | (ItemBase & {
      /** One choice of several; choosing closes the menu. */
      kind: 'radio';
      checked: boolean;
      onSelect: () => void;
    })
  | (ItemBase & { kind: 'submenu'; items: MenuEntry[]; label: string })
  | { kind: 'separator' }
  | { kind: 'label'; label: string };

type Interactive = Exclude<MenuEntry, { kind: 'separator' } | { kind: 'label' }>;
const isInteractive = (entry: MenuEntry): entry is Interactive =>
  entry.kind !== 'separator' && entry.kind !== 'label';
const enabled = (entry: MenuEntry): entry is Interactive => isInteractive(entry) && !entry.disabled;

export type MenuTriggerProps = {
  ref: Ref<HTMLButtonElement>;
  'aria-haspopup': 'menu';
  'aria-expanded': boolean;
  'aria-controls'?: string;
  onClick: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
};

type Point = [number, number];
const submenuDelay = 80;
const graceTimeout = 350;

function inPolygon([x, y]: Point, polygon: Point[]) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * An action menu. `trigger` renders the control that opens it and must spread the props it is
 * given onto a button. `items` may be a function so long option lists are only built while the
 * menu is open.
 */
export function Menu({
  label,
  items,
  trigger,
  align = 'end',
  className = '',
  onOpenChange,
}: {
  /** Accessible name of the menu. */
  label: string;
  items: MenuEntry[] | (() => MenuEntry[]);
  trigger: (props: MenuTriggerProps) => ReactNode;
  /** Which edge of the trigger the menu lines up with. */
  align?: 'start' | 'end';
  className?: string;
  onOpenChange?: (open: boolean) => void;
}) {
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<false | 'pointer' | 'first' | 'last'>(false);
  const change = (next: typeof open) => {
    setOpen(next);
    onOpenChange?.(!!next);
  };
  const close = (restoreFocus: boolean) => {
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
    change(false);
  };

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.(`[data-menu-root="${CSS.escape(id)}"]`)) return;
      if (triggerRef.current?.contains(target)) return;
      close(false);
    };
    const scroll = (event: Event) => {
      const target = event.target as Element | null;
      if (target instanceof Element && target.closest(`[data-menu-root="${CSS.escape(id)}"]`))
        return;
      close(false);
    };
    const resize = () => close(false);
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', resize);
    window.addEventListener('hashchange', resize);
    return () => {
      window.removeEventListener('hashchange', resize);
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', resize);
    };
  }, [open]);

  const entries = open ? (typeof items === 'function' ? items() : items) : [];
  return (
    <>
      {trigger({
        ref: triggerRef,
        'aria-haspopup': 'menu',
        'aria-expanded': !!open,
        'aria-controls': open ? `${id}-menu` : undefined,
        onClick: (event) => {
          event.stopPropagation();
          // A keyboard click (Enter or Space) has no pointer detail: start on the first item.
          if (open) close(false);
          else change(event.detail === 0 ? 'first' : 'pointer');
        },
        onKeyDown: (event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            event.stopPropagation();
            change(event.key === 'ArrowDown' ? 'first' : 'last');
          }
        },
      })}
      {open &&
        createPortal(
          <MenuList
            id={`${id}-menu`}
            rootId={id}
            label={label}
            entries={entries}
            anchor={triggerRef.current}
            align={align}
            className={className}
            focus={open}
            onCloseAll={close}
            onCloseLevel={() => close(true)}
          />,
          triggerRef.current?.closest('[role="dialog"]') || document.body,
        )}
    </>
  );
}

function MenuList({
  id,
  rootId,
  label,
  entries,
  anchor,
  align,
  className = '',
  focus,
  submenu = false,
  onCloseAll,
  onCloseLevel,
  onPointerEnter,
}: {
  id: string;
  rootId: string;
  label: string;
  entries: MenuEntry[];
  anchor: HTMLElement | null;
  align: 'start' | 'end';
  className?: string;
  /** How focus enters: the panel itself (pointer), or the first or last item (keyboard). */
  focus: 'pointer' | 'first' | 'last';
  submenu?: boolean;
  onCloseAll: (restoreFocus: boolean) => void;
  onCloseLevel: () => void;
  onPointerEnter?: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const placements = useRef(0);
  const exitRef = useExitRef(panel, submenu ? undefined : 'menu');
  const [active, setActive] = useState(-1);
  const [openSub, setOpenSub] = useState<{ index: number; focus: 'pointer' | 'first' } | null>(
    null,
  );
  const subPanel = useRef<{ rect: () => DOMRect | null }>({ rect: () => null });
  const grace = useRef<{ polygon: Point[]; until: number } | null>(null);
  const openTimer = useRef(0);
  const graceTimer = useRef(0);
  const highlight = useRef<(index: number) => void>(() => {});
  const typeahead = useRef({ text: '', at: 0 });
  const itemNodes = useRef<(HTMLDivElement | null)[]>([]);

  useLayoutEffect(() => {
    const popup = panel.current;
    if (!popup || !anchor) return;
    const run = ++placements.current;
    if (!popup.matches(':popover-open')) popup.showPopover();
    const viewport = window.visualViewport;
    const width = viewport?.width ?? window.innerWidth;
    const height = viewport?.height ?? window.innerHeight;
    const rect = anchor.getBoundingClientRect();
    // Layout size, not the box the enter animation is scaling.
    const box = { width: popup.offsetWidth, height: popup.offsetHeight };
    let left: number;
    let top: number;
    if (submenu) {
      const parent = anchor.closest('.menu-panel')?.getBoundingClientRect() ?? rect;
      left = parent.right + 2;
      if (left + box.width > width - 8 && parent.left - 2 - box.width >= 8)
        left = parent.left - 2 - box.width;
      top = Math.max(8, Math.min(rect.top - 5, height - 8 - box.height));
    } else {
      const below = height - rect.bottom - 4 - 8;
      const above = rect.top - 4 - 8;
      const upwards = box.height > below && above > below;
      popup.style.maxHeight = `${Math.max(120, upwards ? above : below)}px`;
      const measured = popup.offsetHeight;
      top = upwards ? rect.top - 4 - measured : rect.bottom + 4;
      left = align === 'end' ? rect.right - box.width : rect.left;
    }
    left = Math.max(8, Math.min(left, width - box.width - 8));
    popup.style.left = `${Math.round(left)}px`;
    popup.style.top = `${Math.round(top)}px`;
    setOrigin(popup, rect);
    // A submenu opened by hovering leaves focus in its parent until the pointer moves in.
    if (focus === 'pointer') {
      if (!submenu) popup.focus({ preventScroll: true });
    } else {
      const indexes = entries.map((entry, index) => (enabled(entry) ? index : -1));
      const list = indexes.filter((index) => index >= 0);
      const start = focus === 'first' ? list[0] : list.at(-1);
      if (start !== undefined) {
        setActive(start);
        itemNodes.current[start]?.focus({ preventScroll: true });
      } else popup.focus({ preventScroll: true });
    }
    return () => {
      window.clearTimeout(openTimer.current);
      window.clearTimeout(graceTimer.current);
      // Unmounting removes it from the top layer anyway; hiding it first would leave the exit
      // copy (motion.ts) nothing visible to copy.
      queueMicrotask(() => {
        if (placements.current === run && popup.isConnected && popup.matches(':popover-open'))
          popup.hidePopover();
      });
    };
  }, []);

  // ArrowRight on an item whose submenu the pointer already opened moves focus into it.
  const focusMode = useRef(focus);
  useEffect(() => {
    if (focusMode.current === focus) return;
    focusMode.current = focus;
    if (focus === 'pointer') return;
    const list = entries.flatMap((entry, index) => (enabled(entry) ? [index] : []));
    const start = focus === 'first' ? list[0] : list.at(-1);
    if (start !== undefined) move(start);
  }, [focus]);

  const move = (index: number) => {
    setActive(index);
    itemNodes.current[index]?.focus({ preventScroll: true });
    itemNodes.current[index]?.scrollIntoView({ block: 'nearest' });
  };
  const step = (from: number, delta: number) => {
    const count = entries.length;
    for (let i = 1; i <= count; i++) {
      const index = (((from + delta * i) % count) + count) % count;
      if (enabled(entries[index])) return index;
    }
    return -1;
  };

  const select = (index: number, keyboard: boolean) => {
    const entry = entries[index];
    if (!entry || !enabled(entry)) return;
    if (entry.kind === 'submenu') {
      window.clearTimeout(openTimer.current);
      setOpenSub({ index, focus: keyboard ? 'first' : 'pointer' });
      return;
    }
    if (entry.kind === 'check') {
      entry.onSelect();
      return;
    }
    // Close first so a dialog opened by the action finds the trigger focused and returns there.
    onCloseAll(true);
    entry.onSelect();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    // Keys inside a submenu are handled there.
    if (!panel.current?.contains(event.target as Node) || event.target === null) return;
    if ((event.target as Element).closest('.menu-panel') !== panel.current) return;
    event.stopPropagation();
    const key = event.key;
    if (key === 'Tab') {
      onCloseAll(true);
      return;
    }
    if (key === 'Escape') {
      event.preventDefault();
      onCloseLevel();
      return;
    }
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault();
      const next = step(active < 0 && key === 'ArrowUp' ? 0 : active, key === 'ArrowDown' ? 1 : -1);
      if (next >= 0) move(next);
      return;
    }
    if (key === 'Home' || key === 'End') {
      event.preventDefault();
      const next = key === 'Home' ? step(-1, 1) : step(entries.length, -1);
      if (next >= 0) move(next);
      return;
    }
    if (key === 'ArrowLeft' && submenu) {
      event.preventDefault();
      onCloseLevel();
      return;
    }
    if (key === 'ArrowRight') {
      event.preventDefault();
      if (active >= 0 && entries[active]?.kind === 'submenu') select(active, true);
      return;
    }
    // Space continues a typeahead in progress ("in r" for In review); otherwise it selects.
    const typing = performance.now() - typeahead.current.at < 600;
    if (key === 'Enter' || (key === ' ' && !typing)) {
      event.preventDefault();
      if (active >= 0) select(active, true);
      return;
    }
    if (key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      const now = performance.now();
      const typed = now - typeahead.current.at < 600 ? typeahead.current.text + key : key;
      typeahead.current = { text: typed.toLowerCase(), at: now };
      const needle = typeahead.current.text;
      const count = entries.length;
      const from = needle.length === 1 ? active + 1 : Math.max(0, active);
      for (let i = 0; i < count; i++) {
        const index = (from + i) % count;
        const entry = entries[index];
        if (enabled(entry) && entry.label.toLowerCase().startsWith(needle)) {
          move(index);
          if (openSub && openSub.index !== index) setOpenSub(null);
          break;
        }
      }
    }
  };

  // Hovering moves the highlight at once; a submenu opens after a short delay. Inside the safe
  // triangle towards an open submenu, hovering other items changes nothing.
  const own = (event: { target: EventTarget }) =>
    event.target instanceof Element && event.target.closest('.menu-panel') === panel.current;
  const hover = (index: number, event: ReactPointerEvent) => {
    // Events from a submenu bubble here through the React tree: they are not ours.
    if (event.pointerType === 'touch' || !own(event)) return;
    const point: Point = [event.clientX, event.clientY];
    window.clearTimeout(graceTimer.current);
    if (grace.current) {
      const left = grace.current.until - performance.now();
      if (left > 0 && inPolygon(point, grace.current.polygon)) {
        // If the pointer comes to rest here instead of reaching the submenu, act on it once the
        // grace period is over.
        graceTimer.current = window.setTimeout(() => {
          grace.current = null;
          highlight.current(index);
        }, left);
        return;
      }
      grace.current = null;
    }
    highlight.current(index);
  };
  highlight.current = (index: number) => {
    if (active !== index || document.activeElement !== itemNodes.current[index]) {
      setActive(index);
      itemNodes.current[index]?.focus({ preventScroll: true });
    }
    const entry = entries[index];
    window.clearTimeout(openTimer.current);
    if (entry && entry.kind === 'submenu' && enabled(entry)) {
      if (openSub?.index === index) return;
      if (openSub) setOpenSub(null);
      openTimer.current = window.setTimeout(
        () => setOpenSub({ index, focus: 'pointer' }),
        submenuDelay,
      );
    } else if (openSub) setOpenSub(null);
  };
  const leaveItem = (index: number, event: ReactPointerEvent) => {
    if (!own(event)) return;
    if (openSub?.index !== index) {
      window.clearTimeout(openTimer.current);
      return;
    }
    const sub = subPanel.current.rect();
    if (!sub) return;
    const right = sub.left >= event.clientX;
    const near = right ? sub.left : sub.right;
    const far = right ? sub.right : sub.left;
    const x = event.clientX + (right ? -5 : 5);
    grace.current = {
      polygon: [
        [x, event.clientY],
        [near, sub.top],
        [far, sub.top],
        [far, sub.bottom],
        [near, sub.bottom],
      ],
      until: performance.now() + graceTimeout,
    };
  };

  let checkColumn = false;
  for (const entry of entries)
    if (entry.kind === 'check' || entry.kind === 'radio') checkColumn = true;

  return (
    <div
      ref={exitRef}
      id={id}
      popover="manual"
      role="menu"
      aria-label={label}
      tabIndex={-1}
      data-menu-root={rootId}
      className={`menu-panel ${submenu ? 'is-submenu' : ''} ${className}`}
      onKeyDown={onKeyDown}
      onPointerEnter={onPointerEnter}
      onPointerLeave={(event) => {
        // Leaving the menu clears the highlight, unless the pointer went into a submenu.
        if (openSub || !own(event) || event.pointerType === 'touch') return;
        setActive(-1);
        panel.current?.focus({ preventScroll: true });
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      {entries.map((entry, index) => {
        if (entry.kind === 'separator')
          return <div key={`separator-${index}`} className="menu-separator" role="separator" />;
        if (entry.kind === 'label')
          return (
            <div key={`label-${index}`} className="menu-label" role="presentation">
              {entry.label}
            </div>
          );
        const checked =
          entry.kind === 'check' || entry.kind === 'radio' ? entry.checked : undefined;
        const role =
          entry.kind === 'check'
            ? 'menuitemcheckbox'
            : entry.kind === 'radio'
              ? 'menuitemradio'
              : 'menuitem';
        const hasSub = entry.kind === 'submenu';
        const subOpen = hasSub && openSub?.index === index;
        return (
          <div
            key={`${entry.label}-${index}`}
            ref={(node) => {
              itemNodes.current[index] = node;
            }}
            role={role}
            tabIndex={-1}
            aria-checked={checked}
            aria-disabled={entry.disabled || undefined}
            aria-haspopup={hasSub ? 'menu' : undefined}
            aria-expanded={hasSub ? subOpen : undefined}
            data-active={active === index || subOpen ? '' : undefined}
            className={`menu-row ${entry.kind !== 'check' && entry.kind !== 'radio' && entry.kind !== 'submenu' && entry.danger ? 'is-danger' : ''}`}
            onPointerMove={(event) => hover(index, event)}
            onPointerLeave={(event) => leaveItem(index, event)}
            onClick={(event) => {
              event.stopPropagation();
              select(index, event.detail === 0);
            }}
          >
            {entry.icon ? (
              <span className="menu-row-icon" aria-hidden="true">
                {entry.icon}
              </span>
            ) : checkColumn ? (
              <span className="menu-row-icon" aria-hidden="true" />
            ) : null}
            <span className="menu-row-label">{entry.label}</span>
            {entry.hint && <span className="menu-row-hint">{entry.hint}</span>}
            {entry.kind !== 'check' &&
              entry.kind !== 'radio' &&
              entry.kind !== 'submenu' &&
              entry.shortcut && <kbd>{entry.shortcut}</kbd>}
            {checked && <Check className="menu-row-check" size={14} aria-hidden="true" />}
            {hasSub && <ChevronRight className="menu-row-chevron" size={14} aria-hidden="true" />}
            {subOpen && entry.kind === 'submenu' && (
              <SubmenuPortal
                id={`${id}-${index}`}
                rootId={rootId}
                label={entry.label}
                entries={entry.items}
                anchor={itemNodes.current[index]}
                focus={openSub!.focus}
                registry={subPanel}
                onCloseAll={onCloseAll}
                onCloseLevel={() => {
                  setOpenSub(null);
                  itemNodes.current[index]?.focus({ preventScroll: true });
                }}
                onPointerEnter={() => {
                  grace.current = null;
                  window.clearTimeout(graceTimer.current);
                  window.clearTimeout(openTimer.current);
                }}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

/** A submenu renders as its own top-layer panel next to the item that opened it. */
function SubmenuPortal({
  registry,
  ...props
}: Omit<Parameters<typeof MenuList>[0], 'submenu' | 'align'> & {
  registry: { current: { rect: () => DOMRect | null } };
}) {
  useEffect(() => {
    registry.current = {
      rect: () => document.getElementById(props.id)?.getBoundingClientRect() ?? null,
    };
    return () => {
      registry.current = { rect: () => null };
    };
  }, [props.id]);
  return createPortal(
    <MenuList {...props} align="start" submenu />,
    props.anchor?.closest('[role="dialog"]') || document.body,
  );
}
