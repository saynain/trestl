/*
 * Overlay motion helpers shared by menus, popovers, pickers and dialogs.
 *
 * Enter animations are plain CSS on the overlay. Exits work without keeping closed overlays
 * mounted: when an overlay leaves the DOM, a static, inert copy of it takes its place for the
 * length of its exit animation and then removes itself. The real element is gone at once, so
 * focus returns immediately, nothing invisible blocks clicks, and keyboard handlers, focus guards
 * and dialog stacks see the overlay as closed. Reopening while a copy fades simply starts over.
 */
import { useCallback, type MutableRefObject, type RefCallback } from 'react';

type Rect = Pick<DOMRect, 'top' | 'right' | 'bottom' | 'left'>;

/**
 * Points `transform-origin` at the trigger: the corner nearest it when the overlay opens below
 * or above, the attached side when it opens beside (submenus). Call after positioning, so the
 * origin follows the actual placement, including flips at viewport edges.
 */
export function setOrigin(popup: HTMLElement, anchor: Rect | null | undefined) {
  if (!anchor) {
    popup.style.transformOrigin = '';
    return;
  }
  // Measure the untransformed box: the enter animation may already be scaling it.
  const style = getComputedStyle(popup);
  const fixedLeft = parseFloat(style.left);
  const fixedTop = parseFloat(style.top);
  const rect = popup.getBoundingClientRect();
  const box =
    style.position === 'fixed' && Number.isFinite(fixedLeft) && Number.isFinite(fixedTop)
      ? {
          left: fixedLeft,
          top: fixedTop,
          width: popup.offsetWidth,
          height: popup.offsetHeight,
          right: fixedLeft + popup.offsetWidth,
          bottom: fixedTop + popup.offsetHeight,
        }
      : rect;
  const clamp = (value: number, max: number) => Math.round(Math.max(0, Math.min(max, value)));
  const centreX = (anchor.left + anchor.right) / 2 - box.left;
  const centreY = (anchor.top + anchor.bottom) / 2 - box.top;
  let x: number;
  let y: number;
  if (box.left >= anchor.right - 2 || box.right <= anchor.left + 2) {
    // Beside the anchor: grow from the attached edge, level with the anchor.
    x = box.left >= anchor.right - 2 ? 0 : box.width;
    y = clamp(centreY, box.height);
  } else {
    y = box.top >= anchor.bottom - 2 ? 0 : box.bottom <= anchor.top + 2 ? box.height : centreY;
    x =
      box.left >= anchor.left - 4
        ? 0
        : box.right <= anchor.right + 4
          ? box.width
          : clamp(centreX, box.width);
    y = clamp(y, box.height);
  }
  popup.style.transformOrigin = `${x}px ${y}px`;
}

const reducedMotion =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;

/** Copies leaving the page, by kind, so a reopened overlay can clear its predecessor. */
const ghosts = new Map<string, Set<HTMLElement>>();
/** Exits queued in this commit, by kind: a replacement in the same commit cancels them. */
const pending = new Map<string, { node: HTMLElement; cancel: () => void }>();

function removeGhosts(kind: string) {
  ghosts.get(kind)?.forEach((ghost) => ghost.remove());
  ghosts.get(kind)?.clear();
}

type Snapshot = {
  scroll: [number, number, number][];
  values: string[];
  rect: { top: number; left: number; width: number; height: number };
  display: string;
  topLayer: boolean;
  /** Opacity and transform mid-animation, so an interrupted enter leaves from where it was. */
  motion: [string, string][];
};

/** The root and, for dialogs, the panel inside the scrim. */
const animated = (node: HTMLElement) =>
  [node, node.querySelector<HTMLElement>(':scope > .modal-panel')].filter(
    (element): element is HTMLElement => !!element,
  );

function snapshot(node: HTMLElement): Snapshot {
  const all = [node, ...node.querySelectorAll<HTMLElement>('*')];
  const scroll: [number, number, number][] = [];
  all.forEach((element, index) => {
    if (element.scrollTop || element.scrollLeft)
      scroll.push([index, element.scrollTop, element.scrollLeft]);
  });
  const values = Array.from(
    node.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea'),
    (field) => field.value,
  );
  let topLayer = false;
  try {
    topLayer = node.matches(':popover-open');
  } catch {
    topLayer = false;
  }
  const style = getComputedStyle(node);
  const box = node.getBoundingClientRect();
  const left = parseFloat(style.left);
  const top = parseFloat(style.top);
  const fixed = style.position === 'fixed' && Number.isFinite(left) && Number.isFinite(top);
  return {
    scroll,
    values,
    // Untransformed: an enter animation may be scaling the box right now.
    rect: fixed
      ? { top, left, width: node.offsetWidth, height: node.offsetHeight }
      : { top: box.top, left: box.left, width: box.width, height: box.height },
    display: style.display,
    topLayer,
    motion: animated(node).map((element) => {
      const computed = getComputedStyle(element);
      return [computed.opacity, computed.transform];
    }),
  };
}

/**
 * Puts an inert copy of `node` where it was and lets its exit animation (CSS on `[data-exit]`)
 * play. `state` restores scroll positions and field values captured while it was still on screen.
 */
function placeGhost(
  node: HTMLElement,
  parent: Node,
  before: Node | null,
  kind: string | undefined,
  state?: Snapshot,
) {
  if (!parent.isConnected || reducedMotion?.matches || document.hidden) return;
  const ghost = node.cloneNode(true) as HTMLElement;
  ghost.removeAttribute('id');
  ghost.removeAttribute('popover');
  ghost.querySelectorAll('[id]').forEach((element) => element.removeAttribute('id'));
  for (const element of [ghost, ...ghost.querySelectorAll('[role="dialog"], [role="menu"]')]) {
    if (element.getAttribute('role') === 'dialog' || element.getAttribute('role') === 'menu')
      element.removeAttribute('role');
    element.removeAttribute('aria-modal');
  }
  ghost.setAttribute('aria-hidden', 'true');
  ghost.setAttribute('data-exit', '');
  ghost.inert = true;
  if (state?.topLayer) {
    // A copy cannot join the top layer without becoming a live popover again: pin its box.
    Object.assign(ghost.style, {
      position: 'fixed',
      inset: 'auto',
      top: `${state.rect.top}px`,
      left: `${state.rect.left}px`,
      width: `${state.rect.width}px`,
      height: `${state.rect.height}px`,
      margin: '0',
      display: state.display,
      zIndex: '2147483000',
    });
  }
  parent.insertBefore(ghost, before && before.parentNode === parent ? before : null);
  if (state) {
    // Exit keyframes only define their end, so they start from these values.
    animated(ghost).forEach((element, index) => {
      const [opacity, transform] = state.motion[index] ?? [];
      if (opacity && opacity !== '1') element.style.opacity = opacity;
      if (transform && transform !== 'none') element.style.transform = transform;
    });
    const all = [ghost, ...ghost.querySelectorAll<HTMLElement>('*')];
    for (const [index, top, left] of state.scroll) {
      if (all[index]) {
        all[index].scrollTop = top;
        all[index].scrollLeft = left;
      }
    }
    ghost
      .querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')
      .forEach((field, index) => {
        if (state.values[index] !== undefined) field.value = state.values[index];
      });
  }
  if (getComputedStyle(ghost).animationName === 'none') {
    ghost.remove();
    return;
  }
  if (kind) {
    if (!ghosts.has(kind)) ghosts.set(kind, new Set());
    ghosts.get(kind)!.add(ghost);
  }
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    ghost.remove();
    if (kind) ghosts.get(kind)?.delete(ghost);
  };
  ghost.addEventListener('animationend', (event) => {
    if (event.target === ghost) finish();
  });
  window.setTimeout(finish, 600);
}

/**
 * A ref callback that gives an overlay an exit animation. Pass the component's own ref to keep
 * it working. `kind` groups overlays that replace each other: a new one clears copies of the old
 * one, and one that replaces another in the same commit (the item sheet moving to the next item)
 * neither exits nor enters, so repeated keyboard navigation stays instant.
 */
export function useExitRef<T extends HTMLElement>(
  ref?: MutableRefObject<T | null> | null,
  kind?: string,
): RefCallback<T> {
  return useCallback((node: T | null) => {
    if (ref) ref.current = node;
    if (!node) return;
    if (kind) {
      const previous = pending.get(kind);
      if (previous) {
        previous.cancel();
        pending.delete(kind);
        // The same node coming back is StrictMode reattaching refs, not a replacement.
        if (previous.node !== node) node.setAttribute('data-instant', '');
      } else removeGhosts(kind);
    }
    return () => {
      if (ref && ref.current === node) ref.current = null;
      const parent = node.parentNode;
      if (!parent) return;
      const before = node.nextSibling;
      const state = snapshot(node);
      let cancelled = false;
      const cancel = () => {
        cancelled = true;
      };
      if (kind) pending.set(kind, { node, cancel });
      queueMicrotask(() => {
        if (kind && pending.get(kind)?.cancel === cancel) pending.delete(kind);
        // StrictMode detaches and reattaches refs on mount: the node is still in the page.
        if (cancelled || node.isConnected) return;
        placeGhost(node, parent, before, kind, state);
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/** Overlays rendered by sheets this module does not own: they exit through a document watcher. */
const watchedSelector = '.popover, .sidebar-account-popover';

/** Gives every `.popover` and the account menu an exit animation without changing their markup. */
export function watchOverlayExits() {
  if (typeof MutationObserver === 'undefined') return () => {};
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      // Point a new popover's origin at its trigger: the control beside it in the same parent.
      for (const added of record.addedNodes) {
        if (!(added instanceof HTMLElement) || !added.matches(watchedSelector)) continue;
        if (added.hasAttribute('data-exit')) continue;
        const trigger = Array.from(added.parentElement?.children ?? []).find(
          (child) =>
            child !== added &&
            !child.classList.contains('popover-dismiss') &&
            !child.hasAttribute('data-exit') &&
            child.matches('button, [aria-expanded]'),
        );
        if (trigger) setOrigin(added, trigger.getBoundingClientRect());
      }
      for (const removed of record.removedNodes) {
        if (!(removed instanceof HTMLElement) || !removed.matches(watchedSelector)) continue;
        if (removed.hasAttribute('data-exit')) continue;
        // Replaced in the same commit (a re-keyed popover): no exit.
        const replaced = Array.from(record.addedNodes).some(
          (added) => added instanceof HTMLElement && added.matches(watchedSelector),
        );
        if (replaced || !record.target.isConnected) continue;
        placeGhost(removed, record.target, record.nextSibling, undefined);
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return () => observer.disconnect();
}
