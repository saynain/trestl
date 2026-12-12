/**
 * Work list feedback that is not a disclosure: a new item you created gets a short accent
 * wash, and an item that changes group (for example its status changed while grouped by
 * status) folds out of its old place and unfolds in the new one instead of jumping.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { WorkItem } from '../../shared/types';
import { animateHeight, DUR_2, EASE_OUT, reducedMotion, token } from './motion';

const byId = (root: ParentNode, id: string) =>
  root.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(id)}"]`);

/** Fade an accent-soft wash out of an element over 1.2s. */
export function washNew(el: HTMLElement) {
  const rest = getComputedStyle(el).backgroundColor;
  el.animate([{ backgroundColor: token('--accent-soft') }, { backgroundColor: rest }], {
    duration: 1200,
    easing: 'cubic-bezier(0.4, 0, 0.6, 1)',
  });
}

/** Highlight items that appear in `items` after the first render and that you just created. */
export function useNewItemWash(
  root: RefObject<HTMLElement | null>,
  items: WorkItem[],
  userId: string,
) {
  const seen = useRef<Set<string> | null>(null);
  useLayoutEffect(() => {
    const previous = seen.current;
    seen.current = new Set(items.map((item) => item.id));
    if (!previous || !root.current) return;
    for (const item of items) {
      if (previous.has(item.id) || item.creatorId !== userId) continue;
      if (Date.now() - Date.parse(item.createdAt) > 60_000) continue;
      const el = byId(root.current, item.id);
      if (el) washNew(el);
    }
  }, [items, userId, root]);
}

type RowSnapshot = { el: HTMLElement; parent: Node; next: Node | null };

/**
 * `membership` maps each rendered row's item id to its group. When the same grouping is
 * shown (same `key`) and an item's group changes, the old row folds away and the new one
 * unfolds. A row that leaves the list (completed while completed items are hidden) folds
 * away the same way. No movement across the list.
 */
export function useGroupMoveMotion(
  root: RefObject<HTMLElement | null>,
  membership: Map<string, string>,
  openGroups: Set<string>,
  key: string,
) {
  const previous = useRef<{
    key: string;
    groups: Map<string, string>;
    rows: Map<string, RowSnapshot>;
  } | null>(null);
  useLayoutEffect(() => {
    const container = root.current;
    if (!container) return;
    const rows = new Map<string, RowSnapshot>();
    container.querySelectorAll<HTMLElement>('.work-row[data-item-id]').forEach((el) => {
      if (el.parentNode)
        rows.set(el.dataset.itemId!, { el, parent: el.parentNode, next: el.nextSibling });
    });
    const before = previous.current;
    previous.current = { key, groups: membership, rows };
    if (!before || before.key !== key || reducedMotion()) return;
    for (const [id, old] of before.groups) {
      const group = membership.get(id);
      // Unchanged, or its group was folded away (the group disclosure animates that).
      if (old === group || (!group && !openGroups.has(old))) continue;
      const arrived = group ? rows.get(id)?.el : undefined;
      if (arrived) {
        void animateHeight(arrived, 'auto', { from: 0, duration: DUR_2 });
        arrived.animate([{ opacity: 0 }, { opacity: 1 }], { duration: DUR_2, easing: EASE_OUT });
      }
      const last = before.rows.get(id);
      if (!last || !last.parent.isConnected) continue;
      const leaving = last.el.cloneNode(true) as HTMLElement;
      for (const attribute of ['data-item-id', 'tabindex', 'role', 'aria-label', 'id'])
        leaving.removeAttribute(attribute);
      leaving.setAttribute('aria-hidden', 'true');
      leaving.inert = true;
      leaving.classList.add('is-leaving');
      last.parent.insertBefore(
        leaving,
        last.next && last.next.parentNode === last.parent ? last.next : null,
      );
      leaving.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: DUR_2,
        easing: EASE_OUT,
        fill: 'forwards',
      });
      void animateHeight(leaving, 0, { duration: DUR_2 }).then(() => leaving.remove());
    }
  });
}
