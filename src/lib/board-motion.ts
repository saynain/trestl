/**
 * Board drag feedback: a lifted copy of the card follows the pointer while the card itself
 * stays in the columns as a quiet placeholder at the drop position. On drop the copy settles
 * onto the placeholder and is removed.
 */
import { DUR_2, EASE_OUT, layoutRect, reducedMotion, token } from './motion';

export type BoardGhost = {
  outer: HTMLDivElement;
  inner: HTMLElement;
  origin: DOMRect;
  startX: number;
  startY: number;
  x: number;
  y: number;
};

export function liftGhost(card: HTMLElement, startX: number, startY: number): BoardGhost {
  const origin = card.getBoundingClientRect();
  const outer = document.createElement('div');
  outer.className = `board-ghost${card.closest('.board-compact') ? ' board-compact' : ''}`;
  outer.setAttribute('aria-hidden', 'true');
  Object.assign(outer.style, {
    left: `${origin.left}px`,
    top: `${origin.top}px`,
    width: `${origin.width}px`,
    height: `${origin.height}px`,
  });
  const inner = card.cloneNode(true) as HTMLElement;
  inner.className = 'board-card board-ghost-card';
  for (const attribute of ['data-item-id', 'tabindex', 'role', 'aria-label', 'id'])
    inner.removeAttribute(attribute);
  inner.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
  outer.append(inner);
  document.body.append(outer);
  if (!reducedMotion())
    inner.animate(
      [
        { transform: 'rotate(0deg)', boxShadow: token('--shadow-xs') },
        { transform: 'rotate(2deg)', boxShadow: token('--shadow-pop') },
      ],
      { duration: DUR_2, easing: EASE_OUT },
    );
  return { outer, inner, origin, startX, startY, x: startX, y: startY };
}

export function followGhost(ghost: BoardGhost, x: number, y: number) {
  ghost.x = x;
  ghost.y = y;
  ghost.outer.style.transform = `translate3d(${x - ghost.startX}px, ${y - ghost.startY}px, 0)`;
}

/** Settle the copy onto `target` (the placeholder), then remove it. */
export function settleGhost(ghost: BoardGhost, target: HTMLElement | null, done: () => void) {
  const finish = () => {
    ghost.outer.remove();
    done();
  };
  if (reducedMotion()) return finish();
  const from = `translate3d(${ghost.x - ghost.startX}px, ${ghost.y - ghost.startY}px, 0)`;
  if (!target) {
    ghost.outer
      .animate(
        [
          { transform: from, opacity: 1 },
          { transform: from, opacity: 0 },
        ],
        {
          duration: DUR_2,
          easing: EASE_OUT,
          fill: 'forwards',
        },
      )
      .finished.then(finish, finish);
    return;
  }
  const rect = layoutRect(target);
  const to = `translate3d(${rect.left - ghost.origin.left}px, ${rect.top - ghost.origin.top}px, 0)`;
  ghost.outer.style.transform = to;
  ghost.outer.animate([{ transform: from }, { transform: to }], {
    duration: DUR_2,
    easing: EASE_OUT,
  });
  ghost.inner
    .animate(
      [
        { transform: 'rotate(2deg)', boxShadow: token('--shadow-pop') },
        { transform: 'rotate(0deg)', boxShadow: token('--shadow-xs') },
      ],
      { duration: DUR_2, easing: EASE_OUT, fill: 'forwards' },
    )
    .finished.then(finish, finish);
}
