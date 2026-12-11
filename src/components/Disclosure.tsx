import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { animateHeight, DUR_2 } from '../lib/motion';

/**
 * Height disclosure: children mount when opened and unmount after the close animation.
 * The first render never animates (nothing moves on page load). While closing, the last
 * open content stays on screen, inert, so the strip collapses with what it showed.
 */
export function Disclosure({
  open,
  children,
  className,
  duration = DUR_2,
}: {
  open: boolean;
  children: ReactNode;
  className?: string;
  duration?: number;
}) {
  const [mounted, setMounted] = useState(open);
  const ref = useRef<HTMLDivElement>(null);
  const lastChildren = useRef(children);
  const shown = useRef(open);
  const closing = useRef(false);
  if (open && !mounted) setMounted(true);
  if (open) lastChildren.current = children;
  useLayoutEffect(() => {
    // Compare with the last state instead of skipping the first run: StrictMode replays effects.
    if (shown.current === open) return;
    shown.current = open;
    const el = ref.current;
    if (!el) return;
    if (open) {
      // Reopening mid-close continues from the current height; a fresh mount starts at 0.
      void animateHeight(el, 'auto', { from: closing.current ? undefined : 0, duration });
      closing.current = false;
    } else {
      closing.current = true;
      void animateHeight(el, 0, { duration }).then((finished) => {
        if (!finished) return;
        closing.current = false;
        setMounted(false);
      });
    }
  }, [open, duration]);
  if (!mounted) return null;
  return (
    <div ref={ref} className={className} inert={!open || undefined}>
      {open ? children : lastChildren.current}
    </div>
  );
}
