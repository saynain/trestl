/**
 * Small motion helpers for in-page transitions: FLIP for reordering, measured height for
 * disclosure, and the shared timing values. Everything goes through the Web Animations
 * API so a running animation can be read back and interrupted, and everything checks
 * `prefers-reduced-motion` itself (the global CSS rule does not reach WAAPI).
 */

export const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
export const EASE_IN_OUT = 'cubic-bezier(0.65, 0, 0.35, 1)';
export const DUR_1 = 100;
export const DUR_2 = 150;
export const DUR_3 = 200;
export const DUR_4 = 260;

export function reducedMotion() {
  return (
    typeof window !== 'undefined' &&
    !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  );
}

/** A design token's resolved value (WAAPI keyframes do not resolve var() everywhere). */
export function token(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** The element's box without its current transform: where layout put it. */
export function layoutRect(el: HTMLElement) {
  const rect = el.getBoundingClientRect();
  const transform = getComputedStyle(el).transform;
  if (!transform || transform === 'none') return rect;
  const matrix = new DOMMatrixReadOnly(transform);
  return new DOMRect(rect.left - matrix.m41, rect.top - matrix.m42, rect.width, rect.height);
}

export type FlipSnapshot = Map<string, DOMRect>;

/** Record where each keyed element is on screen right now, mid-animation included. */
export function captureFlip(root: ParentNode | null | undefined, selector: string, key: string) {
  const snapshot: FlipSnapshot = new Map();
  root?.querySelectorAll<HTMLElement>(selector).forEach((el) => {
    const id = el.dataset[key];
    if (id) snapshot.set(id, el.getBoundingClientRect());
  });
  return snapshot;
}

const flipAnimations = new WeakMap<HTMLElement, Animation>();

/**
 * Animate each keyed element from its captured position to where layout put it now.
 * Elements that did not move, or that were not captured, are left alone.
 */
export function playFlip(
  root: ParentNode | null | undefined,
  selector: string,
  key: string,
  before: FlipSnapshot,
  {
    duration = DUR_2,
    easing = EASE_OUT,
    crossAxis = true,
  }: {
    duration?: number;
    easing?: string;
    /** false: elements that moved sideways (to another column) appear in place. */
    crossAxis?: boolean;
  } = {},
) {
  if (!root || reducedMotion()) return;
  root.querySelectorAll<HTMLElement>(selector).forEach((el) => {
    const id = el.dataset[key];
    const first = id ? before.get(id) : undefined;
    if (!id || !first) return;
    flipAnimations.get(el)?.cancel();
    const last = el.getBoundingClientRect();
    const dx = first.left - last.left;
    const dy = first.top - last.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
    if (!crossAxis && Math.abs(dx) >= 1) return;
    const animation = el.animate(
      [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
      { duration, easing },
    );
    flipAnimations.set(el, animation);
    animation.onfinish = animation.oncancel = () => {
      if (flipAnimations.get(el) === animation) flipAnimations.delete(el);
    };
  });
}

const heightAnimations = new WeakMap<HTMLElement, Animation>();

/**
 * Animate an element's height from what is on screen now to `to` ('auto' measures the
 * content). Content is clipped only while the animation runs, so focus rings and
 * popovers inside are not cut off afterwards.
 */
export function animateHeight(
  el: HTMLElement,
  to: number | 'auto',
  {
    duration = DUR_2,
    easing = EASE_OUT,
    from,
  }: {
    duration?: number;
    easing?: string;
    from?: number;
  } = {},
) {
  const start = from ?? el.getBoundingClientRect().height;
  heightAnimations.get(el)?.cancel();
  // With the previous animation cancelled, the layout height is the natural one.
  const end = to === 'auto' ? el.offsetHeight : to;
  if (reducedMotion() || Math.abs(start - end) < 1) return Promise.resolve(true);
  el.style.overflow = 'hidden';
  // Closing holds at 0 until the caller removes the element (or the next animation
  // cancels it), so the content cannot flash back for a frame before it unmounts.
  const hold = end === 0;
  const animation = el.animate([{ height: `${start}px` }, { height: `${end}px` }], {
    duration,
    easing,
    fill: hold ? 'forwards' : 'none',
  });
  heightAnimations.set(el, animation);
  return new Promise<boolean>((resolve) => {
    animation.onfinish = () => {
      if (!hold && heightAnimations.get(el) === animation) {
        heightAnimations.delete(el);
        el.style.overflow = '';
      }
      resolve(true);
    };
    animation.oncancel = () => resolve(false);
  });
}

/** Native <details>: animate the body (the element after <summary>) open and closed. */
export function toggleDetails(event: { currentTarget: HTMLElement; preventDefault(): void }) {
  const details = event.currentTarget.closest('details');
  const body = details?.querySelector<HTMLElement>(':scope > .details-body');
  if (!details || !body) return;
  event.preventDefault();
  if (details.open && details.dataset.closing !== 'true') {
    details.dataset.closing = 'true';
    void animateHeight(body, 0).then((finished) => {
      if (!finished) return;
      delete details.dataset.closing;
      details.open = false;
    });
  } else {
    const from = details.open ? body.getBoundingClientRect().height : 0;
    delete details.dataset.closing;
    details.open = true;
    void animateHeight(body, 'auto', { from });
  }
}
