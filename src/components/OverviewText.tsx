import { useId, useLayoutEffect, useRef, useState } from 'react';
import { MarkdownBody } from './MarkdownBody';

/** Measure rendered Markdown so wrapping, diagrams and late-loading images count too. */
export function OverviewText({
  kind,
  children,
}: {
  kind: 'description' | 'update';
  children: string;
}) {
  const id = useId();
  const content = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [long, setLong] = useState(false);
  const lines = kind === 'description' ? 4 : 7;
  useLayoutEffect(() => {
    const node = content.current!;
    const observer = new ResizeObserver(([entry]) => {
      const line = parseFloat(getComputedStyle(node).lineHeight);
      setLong(entry.contentRect.height > lines * line);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [lines]);

  return (
    <div className={`overview-copy project-${kind}`}>
      <div
        className={long && !expanded ? 'overview-copy-preview' : undefined}
        style={{ maxHeight: long && !expanded ? `calc(${lines} * var(--leading-md))` : undefined }}
        onFocusCapture={() => {
          if (long) setExpanded(true);
        }}
        id={id}
      >
        <div ref={content}>
          <MarkdownBody>{children}</MarkdownBody>
        </div>
      </div>
      {long && (
        <button
          className="text-button"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Show less' : 'Show full ' + kind}
        </button>
      )}
    </div>
  );
}
