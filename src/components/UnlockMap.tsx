import { useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowRight, Plus, TriangleAlert, Workflow, X } from 'lucide-react';
import type { RoadmapFeature, RoadmapRelease } from '../../shared/types';
import type { ReleaseDetails } from '../lib/roadmap-release';
import { roadmapDate } from '../lib/roadmap-view';
import type { Delivery } from './RoadmapBoard';

interface MapProps {
  details: ReleaseDetails;
  plan: RoadmapRelease;
  deliveries: Map<string, Delivery>;
  focus: string | null;
  trace: (id: string | null) => void;
  open: (id: string) => void;
  edit: (feature: RoadmapFeature, dependencies?: boolean) => void;
  busy: boolean;
  add: () => void;
}

interface Edge {
  from: string;
  to: string;
  path: string;
}

/** Measure the actual node bounds so links follow wrapping titles, font zoom, and panel resizes. */
function Connectors({ details, highlight }: { details: ReleaseDetails; highlight: Set<string> }) {
  const svg = useRef<SVGSVGElement>(null);
  const marker = useId();
  const [edges, setEdges] = useState<Edge[]>([]);
  useLayoutEffect(() => {
    const root = svg.current!.parentElement!;
    const nodes = new Map(
      Array.from(root.querySelectorAll<HTMLElement>('[data-node]'), (node) => [
        node.dataset.node!,
        node,
      ]),
    );
    function draw() {
      const bounds = root.getBoundingClientRect();
      const boxes = new Map([...nodes].map(([id, node]) => [id, node.getBoundingClientRect()]));
      const lines: Edge[] = [];
      for (const [to, box] of boxes) {
        for (const from of details.byId.get(to)!.prerequisiteIds ?? []) {
          const source = boxes.get(from)!;
          const x = source.right - bounds.left,
            y = source.top - bounds.top + source.height / 2;
          const end = box.left - bounds.left - 5,
            bottom = box.top - bounds.top + box.height / 2;
          const mid = (x + end) / 2;
          // Skip intermediate columns along the clear strip under the column labels.
          const path =
            end - x > source.width
              ? `M${x} ${y} q16 0 16 -16 V52 q0 -8 8 -8 H${end - 24} q8 0 8 8 V${bottom - 16} q0 16 16 16`
              : `M${x} ${y} C${mid} ${y} ${mid} ${bottom} ${end} ${bottom}`;
          lines.push({ from, to, path });
        }
      }
      setEdges(lines);
    }
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(root);
    for (const node of nodes.values()) observer.observe(node);
    return () => observer.disconnect();
  }, [details]);
  return (
    <svg ref={svg} className="unlock-links" aria-hidden="true">
      <defs>
        <marker
          id={marker}
          viewBox="0 0 8 8"
          refX="3"
          refY="4"
          markerWidth="6"
          markerHeight="6"
          orient="auto"
        >
          <path d="M0,0 L8,4 L0,8 Z" fill="context-stroke" />
        </marker>
      </defs>
      {edges.map(({ from, to, path }) => (
        <path
          key={from + to}
          className={
            highlight.size && !highlight.has(to)
              ? 'dim'
              : details.missing.has(from)
                ? 'risk'
                : highlight.has(to)
                  ? 'lit'
                  : ''
          }
          d={path}
          markerEnd={`url(#${marker})`}
        />
      ))}
    </svg>
  );
}

export function UnlockMap({
  details,
  plan,
  deliveries,
  focus,
  trace,
  open,
  edit,
  busy,
  add,
}: MapProps) {
  const { steps, byId, upstream, included, conflicts, missing, loose } = details;
  const selected = focus ? byId.get(focus) : undefined;
  const parents = selected ? [...upstream.get(selected.id)!] : [];
  const highlight = new Set(selected ? [selected.id, ...parents] : []);
  const last = byId.get(plan.order[plan.cut - 1]);
  function node(f: RoadmapFeature) {
    const { total, done } = deliveries.get(f.id)!;
    const risk = conflicts.has(f.id) || missing.has(f.id);
    const scope = included.has(f.id) ? 'In scope' : f.horizon === 'deferred' ? 'Deferred' : 'Later';
    return (
      <button
        key={f.id}
        data-node={f.id}
        className={[
          'unlock-node',
          included.has(f.id) && 'in-scope',
          risk && 'risk',
          selected && !highlight.has(f.id) && 'dim',
        ]
          .filter(Boolean)
          .join(' ')}
        aria-pressed={selected?.id === f.id}
        onClick={() => trace(selected?.id === f.id ? null : f.id)}
      >
        <span className="unlock-meta">
          <span>
            {risk ? <TriangleAlert size={13} /> : <i />}
            {scope}
          </span>
          {total > 0 && (
            <span>
              {done}/{total} done
            </span>
          )}
        </span>
        <strong>{f.title}</strong>
        <span className="unlock-status">
          {[f.status, f.targetDate && roadmapDate(f.targetDate)].filter(Boolean).join(' · ')}
        </span>
        {!!f.prerequisiteIds?.length && (
          <span className="unlock-needs">
            Needs {f.prerequisiteIds.map((id) => byId.get(id)!.title).join(', ')}
          </span>
        )}
      </button>
    );
  }
  const looseTray = loose.length > 0 && (
    <details className="unlock-loose" open>
      <summary>Unlinked initiatives · {loose.length}</summary>
      <div>{loose.map(node)}</div>
    </details>
  );
  const tracingLoose = loose.some((f) => f.id === selected?.id);
  return (
    <div className="unlock">
      <div className="unlock-caption">
        <span>
          {byId.size === 1
            ? 'Add another initiative to link prerequisites.'
            : steps.length
              ? 'Select an initiative to trace its prerequisites.'
              : 'Select an initiative below to add its first prerequisite.'}
        </span>
        {last && (
          <span>
            Last in scope <strong>{last.title}</strong>
          </span>
        )}
      </div>
      {steps.length > 0 && (
        <div className="unlock-scroll">
          <div
            className="unlock-canvas"
            style={
              {
                '--canvas-width': `calc(${steps.length * 184 + 48}px + ${steps.length - 1} * clamp(44px, 6cqw, 86px))`,
                gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))`,
              } as CSSProperties
            }
          >
            <Connectors details={details} highlight={highlight} />
            {steps.map((step, index) => (
              <section className="unlock-step" key={index}>
                <h4>
                  <span>{String(index + 1).padStart(2, '0')}</span>
                  {!index
                    ? 'Foundations'
                    : index === steps.length - 1
                      ? 'Outcomes'
                      : steps.length === 3
                        ? 'Next steps'
                        : 'Step ' + (index + 1)}
                </h4>
                {step.map(node)}
              </section>
            ))}
          </div>
        </div>
      )}
      {tracingLoose && looseTray}
      {selected && (
        <div className="unlock-inspector">
          <div>
            <h4>
              <Workflow size={15} />
              {selected.title}
            </h4>
            <p>
              {parents.length
                ? `${parents.length} prerequisite${parents.length === 1 ? '' : 's'} · ${parents.map((id) => byId.get(id)!.title).join(', ')}`
                : 'No prerequisites'}
            </p>
          </div>
          <button
            className="button sm"
            disabled={busy}
            onClick={() => (byId.size === 1 ? add() : edit(selected, true))}
          >
            {byId.size === 1 ? (
              'Add initiative'
            ) : parents.length ? (
              'Edit dependencies'
            ) : (
              <>
                <Plus size={13} /> Add prerequisite
              </>
            )}
          </button>
          <button className="button sm ghost" onClick={() => open(selected.id)}>
            Details <ArrowRight size={14} />
          </button>
          <button
            className="icon-button sm"
            aria-label="Clear selection"
            onClick={() => trace(null)}
          >
            <X size={15} />
          </button>
        </div>
      )}
      {!tracingLoose && looseTray}
    </div>
  );
}
