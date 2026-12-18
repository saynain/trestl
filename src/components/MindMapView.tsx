import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ChevronRight, CircleAlert, Diamond, Maximize, Minus, Plus } from 'lucide-react';
import {
  fitMapZoom,
  layoutMap,
  type MapTree,
  type MapNode,
  type PlacedNode,
} from '../lib/mind-map';
import { useApp } from '../lib/context';
import { initials, shortDate, statuses } from '../lib/model';
import { StatusIcon } from './ui';

const colors = [
  'var(--info)',
  'var(--accent-text)',
  'var(--success)',
  'var(--status-review)',
  'var(--warning)',
];

export function MindMapView({
  tree,
  title,
  selected,
  onSelect,
  onAdd,
  onRename,
  onMove,
  sketch,
  blocked,
  busy,
}: {
  tree: MapTree;
  title: string;
  selected: string;
  onSelect: (id: string) => void;
  onAdd: (id: string) => void;
  onRename: (node: MapNode) => void;
  onMove: (id: string, parent: string) => void;
  sketch: boolean;
  blocked: Set<string>;
  busy: boolean;
}) {
  const { data } = useApp();
  const [folded, setFolded] = useState(new Set<string>());
  const [zoom, setZoom] = useState(1);
  const [drop, setDrop] = useState<string>();
  const drag = useRef<string>(undefined);
  const viewport = useRef<HTMLDivElement>(null);
  const active = useRef<HTMLButtonElement>(null);
  const layout = useMemo(() => layoutMap(tree, folded, title), [tree, folded, title]);
  const people = useMemo(() => new Map(data.users.map((u) => [u.id, u.name])), [data.users]);
  const phases = useMemo(
    () => new Map(data.milestones.map((m) => [m.id, m.title])),
    [data.milestones],
  );
  const focus = (reveal = true) => {
    const button = active.current;
    if (!button || button.closest('[inert]')) return;
    button.focus({ preventScroll: true });
    if (reveal) button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  useLayoutEffect(() => {
    const box = viewport.current;
    if (!box) return;
    // Keep small screens legible. Larger maps can still be panned or fitted on demand.
    const initial = Math.max(0.8, fitMapZoom(box.clientWidth, box.clientHeight, layout));
    setZoom(initial);
    box.scrollTop =
      (layout.height * initial + Math.min(136, box.clientHeight * 0.25) - box.clientHeight) / 2;
  }, []);
  useEffect(() => {
    if (!active.current && selected && tree.byId.has(selected)) {
      setFolded((old) => {
        const next = new Set(old);
        let parent = tree.byId.get(selected)?.parent;
        while (parent) {
          next.delete(parent);
          parent = tree.byId.get(parent)?.parent;
        }
        return next;
      });
    }
    const frame = requestAnimationFrame(() => {
      if (!document.querySelector('.modal-overlay:not([data-exit])')) focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [selected]);
  function toggle(node: PlacedNode) {
    if (!folded.has(node.id) && tree.branch(node.id).some((n) => n.id === selected))
      onSelect(node.id);
    setFolded((old) => {
      const next = new Set(old);
      if (!next.delete(node.id)) next.add(node.id);
      return next;
    });
  }
  function nodeContent(n: PlacedNode) {
    if (!n.id) return <span className="mm-root-text">{title}</span>;
    if (n.item) {
      const item = n.item,
        assignee = item.assigneeId && people.get(item.assigneeId);
      return (
        <>
          <span className="mm-meta">
            <StatusIcon status={item.status} />
            <code>{item.identifier}</code>
            {blocked.has(item.id) && (
              <CircleAlert size={13} className="mm-blocked" aria-label="Blocked" />
            )}
            <span>
              {!n.elementId
                ? 'Off sketch'
                : (item.milestoneId && phases.get(item.milestoneId)) ||
                  statuses.find((s) => s.id === item.status)?.name}
            </span>
            {assignee && <b title={assignee}>{initials(assignee)}</b>}
          </span>
          <span className="mm-label">{item.title}</span>
        </>
      );
    }
    if (n.milestone) {
      const { progress, title, completed, dueDate } = n.milestone;
      return (
        <>
          <span className="mm-meta">
            <Diamond size={13} fill={completed ? 'currentColor' : 'none'} />
            {completed ? 'Completed' : 'Milestone'}
            <span>{shortDate(dueDate)}</span>
            {progress && (
              <code>
                {progress.done}/{progress.total}
              </code>
            )}
          </span>
          <span className="mm-label">{title}</span>
          {progress && progress.total > 0 && (
            <progress value={progress.done} max={progress.total} />
          )}
        </>
      );
    }
    return <span className="mm-ink">{n.label}</span>;
  }
  return (
    <div className="mm-stage">
      <div
        className="mm-viewport"
        ref={viewport}
        onPointerDown={(e) => {
          if (
            e.button !== 0 ||
            e.pointerType === 'touch' ||
            (e.target as Element).closest('button')
          )
            return;
          const box = e.currentTarget;
          box.setPointerCapture(e.pointerId);
          const { clientX, clientY } = e,
            { scrollLeft, scrollTop } = box;
          box.onpointermove = (ev) => {
            box.scrollLeft = scrollLeft - (ev.clientX - clientX);
            box.scrollTop = scrollTop - (ev.clientY - clientY);
          };
          box.onlostpointercapture = () => {
            box.onpointermove = null;
          };
        }}
      >
        <div
          className="mm-sizer"
          style={{
            width: `calc(${layout.width * zoom}px + min(116px, 25%))`,
            height: `calc(${layout.height * zoom}px + min(136px, 25%))`,
          }}
        >
          <div style={{ width: layout.width * zoom, height: layout.height * zoom }}>
            <div
              className="mm-plane"
              style={{
                width: layout.width,
                height: layout.height,
                transform: 'scale(' + zoom + ')',
              }}
            >
              <svg className="mm-wires" width="100%" height="100%" aria-hidden="true">
                {layout.positions.slice(1).map((n) => {
                  const parent = layout.placed.get(n.parent)!;
                  const x = parent.x + parent.width;
                  return (
                    <path
                      key={n.id}
                      d={`M${x} ${parent.y} C${x + 55} ${parent.y} ${n.x - 52} ${n.y} ${n.x} ${n.y}`}
                      fill="none"
                      stroke={colors[n.color]}
                      strokeWidth={n.depth === 1 ? 2.3 : 1.7}
                      strokeDasharray={n.elementId && !n.link && n.depth > 1 ? '5 5' : undefined}
                    />
                  );
                })}
              </svg>
              {layout.positions.map((n) => {
                const children = tree.children.get(n.id);
                const kind = !n.id
                  ? 'root'
                  : n.item
                    ? 'work'
                    : n.milestone
                      ? 'phase'
                      : children?.length || !n.elementId
                        ? 'topic'
                        : 'idea';
                const name = n.item?.title || n.milestone?.title || n.label;
                return (
                  <div
                    className={'mm-node mm-' + kind + (drop === n.id ? ' mm-drop' : '')}
                    key={n.id}
                    style={
                      {
                        left: n.x,
                        top: n.y,
                        width: n.width,
                        '--branch': colors[n.color],
                      } as CSSProperties
                    }
                  >
                    <button
                      className="mm-target"
                      aria-pressed={selected === n.id}
                      aria-expanded={n.id && children?.length ? !folded.has(n.id) : undefined}
                      tabIndex={selected === n.id ? 0 : -1}
                      aria-keyshortcuts={sketch ? 'Shift+Enter Enter' : undefined}
                      ref={selected === n.id ? active : undefined}
                      title={name}
                      onClick={() => onSelect(n.id)}
                      draggable={sketch && !!n.id && !busy}
                      onDragStart={(e) => {
                        drag.current = n.id;
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', n.label);
                      }}
                      onDragOver={(e) => {
                        if (drag.current && drag.current !== n.id) {
                          e.preventDefault();
                          setDrop(n.id);
                        }
                      }}
                      onDragLeave={(e) => {
                        if (
                          !(e.relatedTarget instanceof Node) ||
                          !e.currentTarget.contains(e.relatedTarget)
                        )
                          setDrop(undefined);
                      }}
                      onDragEnd={() => {
                        drag.current = undefined;
                        setDrop(undefined);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (drag.current) onMove(drag.current, n.id);
                        drag.current = undefined;
                        setDrop(undefined);
                      }}
                      onDoubleClick={() => {
                        if (sketch && n.idea) onRename(n);
                      }}
                      onKeyDown={(e) => {
                        if (e.ctrlKey || e.altKey || e.metaKey || busy) return;
                        if (sketch && e.key === 'Enter' && selected === n.id) {
                          e.preventDefault();
                          onAdd(e.shiftKey ? n.id : n.parent);
                        } else if (e.shiftKey) return;
                        else if (e.key === ' ' && n.id && children?.length) {
                          e.preventDefault();
                          toggle(n);
                        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                          e.preventDefault();
                          if (e.key === 'ArrowLeft') onSelect(n.parent);
                          else if (children?.length) {
                            if (folded.has(n.id)) toggle(n);
                            onSelect(children[0].id);
                          }
                        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                          e.preventDefault();
                          if (!n.id) return;
                          const nodes = tree.children.get(n.parent) ?? [],
                            i = nodes.findIndex((v) => v.id === n.id);
                          const sibling = nodes[i + (e.key === 'ArrowUp' ? -1 : 1)];
                          if (sibling) onSelect(sibling.id);
                        } else if (e.key === 'F2' && sketch && n.idea) {
                          e.preventDefault();
                          onRename(n);
                        }
                      }}
                    >
                      {nodeContent(n)}
                    </button>
                    {n.id && children?.length ? (
                      <button
                        className="mm-fold"
                        tabIndex={-1}
                        aria-label={(folded.has(n.id) ? 'Expand ' : 'Collapse ') + name}
                        aria-expanded={!folded.has(n.id)}
                        onClick={() => toggle(n)}
                      >
                        {folded.has(n.id) ? children.length : <Minus size={12} />}
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
      {!tree.byId.size && sketch && (
        <button className="mm-first button" onClick={() => onAdd('')}>
          <ChevronRight size={14} />
          Add first idea
        </button>
      )}
      <div className="mm-zoom">
        <button
          className="icon-button"
          aria-label="Zoom out"
          disabled={zoom <= 0.25}
          onClick={() => setZoom((v) => Math.max(0.25, v - 0.1))}
        >
          <Minus size={15} />
        </button>
        <button
          className="mm-scale"
          aria-label={`Reset zoom, currently ${Math.round(zoom * 100)}%`}
          title="Reset zoom"
          onClick={() => setZoom(1)}
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          className="icon-button"
          aria-label="Zoom in"
          disabled={zoom >= 2}
          onClick={() => setZoom((v) => Math.min(2, v + 0.1))}
        >
          <Plus size={15} />
        </button>
        <button
          className="icon-button"
          aria-label="Fit mind map"
          title="Fit mind map"
          onClick={() => {
            const box = viewport.current!;
            setZoom(fitMapZoom(box.clientWidth, box.clientHeight, layout));
            box.scrollTo(0, 0);
          }}
        >
          <Maximize size={14} />
        </button>
      </div>
    </div>
  );
}
