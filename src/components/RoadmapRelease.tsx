import { Fragment, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Ellipsis,
  GripVertical,
  Layers,
  Pencil,
  ListOrdered,
  SeparatorHorizontal,
  SquareArrowOutUpRight,
  TriangleAlert,
  Workflow,
} from 'lucide-react';
import type { RoadmapFeature, RoadmapRelease } from '../../shared/types';
import { includePrerequisites, releaseDetails, reorderRelease } from '../lib/roadmap-release';
import { roadmapDate } from '../lib/roadmap-view';
import { DeliveryProgress, type Delivery } from './RoadmapBoard';
import { UnlockMap } from './UnlockMap';
import { Menu } from './Menu';

interface Props {
  features: RoadmapFeature[];
  deliveries: Map<string, Delivery>;
  plan: RoadmapRelease;
  layout: 'priorities' | 'dependencies';
  focus: string | null;
  busy: boolean;
  stale: boolean;
  dirty: boolean;
  saved: boolean;
  change: (next: RoadmapRelease | null) => void;
  commit: () => void;
  trace: (id: string | null) => void;
  open: (id: string) => void;
  edit: (feature: RoadmapFeature, dependencies?: boolean) => void;
  add: () => void;
}

export function ReleasePlanner({
  features,
  deliveries,
  plan,
  layout,
  focus,
  busy,
  stale,
  dirty,
  saved,
  change,
  commit,
  trace,
  open,
  edit,
  add,
}: Props) {
  const { order, cut } = plan;
  const details = releaseDetails(features, plan, deliveries);
  const { byId, missing, conflicts, done, total } = details;
  const [dragging, setDragging] = useState<number | null>(null);
  const [target, setTarget] = useState<number | null>(null);
  const deferred = features.filter((f) => f.horizon === 'deferred');
  const locked = busy || stale;
  function moveScopeLine(index: number) {
    change({ ...plan, cut: index });
  }
  const scopeLine = (
    <div className="release-line">
      <SeparatorHorizontal size={17} />
      <strong>Scope line</strong>
      <button
        className="icon-button sm"
        disabled={locked || cut === 0}
        aria-label="Move scope line up"
        title="Move scope line up"
        onClick={() => moveScopeLine(cut - 1)}
      >
        <ChevronUp size={16} />
      </button>
      <button
        className="icon-button sm"
        disabled={locked || cut === order.length}
        aria-label="Move scope line down"
        title="Move scope line down"
        onClick={() => moveScopeLine(cut + 1)}
      >
        <ChevronDown size={16} />
      </button>
      <span className="release-dashes" />
      <button
        className="text-button"
        onClick={() => trace(conflicts.keys().next().value ?? order[cut - 1] ?? null)}
      >
        <Workflow size={14} /> Trace dependencies
      </button>
    </div>
  );
  if (!features.length)
    return (
      <div className="release-empty">
        {layout === 'priorities' ? <ListOrdered /> : <Workflow />}
        <h3>{layout === 'priorities' ? 'Set your priorities' : 'Map the first dependency'}</h3>
        <p>
          {layout === 'priorities'
            ? 'Rank initiatives and decide what to focus on now and what can wait.'
            : 'Add two initiatives, then choose which one needs to come first.'}
        </p>
        <button className="button" onClick={add}>
          Add first initiative
        </button>
      </div>
    );
  return (
    <div className="release">
      <div className="release-summary">
        <div aria-live="polite">
          <h3>
            {cut} in scope <span>·</span> {order.length - cut} later
          </h3>
          {total > 0 && (
            <span className="release-total">
              <progress value={done} max={total} aria-label="Plan progress" /> {done} of {total}{' '}
              work items done
            </span>
          )}
        </div>
        <div className="release-actions">
          {dirty && (
            <button className="button ghost sm" disabled={busy} onClick={() => change(null)}>
              Reset
            </button>
          )}
          {(dirty || !saved) && order.length > 0 && (
            <button className="button sm" disabled={locked} onClick={commit}>
              Save plan
            </button>
          )}
        </div>
      </div>
      {stale && (
        <div className="release-alert" role="alert">
          The plan changed while you were editing. Reset to load the latest priorities and scope.
        </div>
      )}
      {missing.size > 0 && (
        <div className="release-alert" role="status">
          <TriangleAlert size={16} />
          <div>
            {[...conflicts].map(([id, ids]) => (
              <p key={id}>
                <button className="text-button" onClick={() => trace(id)}>
                  {byId.get(id)!.title}
                </button>{' '}
                depends on {ids.map((id) => byId.get(id)!.title).join(', ')}, which{' '}
                {ids.length === 1 ? 'is' : 'are'} outside the current scope.
              </p>
            ))}
            {deferred.some((f) => missing.has(f.id)) && (
              <p>
                In Horizons, move deferred prerequisites out of Not prioritized to include them.
              </p>
            )}
          </div>
          {order.some((id) => missing.has(id)) && (
            <button
              className="button sm"
              disabled={locked}
              onClick={() => change(includePrerequisites(plan, missing))}
            >
              Include prerequisites
            </button>
          )}
        </div>
      )}
      {layout === 'dependencies' ? (
        <UnlockMap
          details={details}
          plan={plan}
          deliveries={deliveries}
          focus={focus}
          trace={trace}
          edit={edit}
          open={open}
          add={add}
          busy={busy}
        />
      ) : (
        <>
          {order.length > 0 && (
            <div className="release-list">
              <div className="release-heading">
                <span>Priority</span>
                <span>
                  Initiative <span className="release-hint">· Select the last one in scope</span>
                </span>
                <span className="release-status">Status</span>
                <span className="release-work">Linked work</span>
                <span />
              </div>
              {cut === 0 && scopeLine}
              {order.map((id, index) => {
                const f = byId.get(id)!;
                const delivery = deliveries.get(id)!;
                const label = 'Actions for ' + f.title;
                const issue = conflicts.has(id)
                  ? 'Missing prerequisite'
                  : missing.has(id)
                    ? 'Needed in scope'
                    : '';
                return (
                  <Fragment key={id}>
                    <div
                      className={[
                        'release-row',
                        index < cut ? 'in-scope' : 'later',
                        issue && 'is-risk',
                        target === index &&
                          dragging !== null &&
                          (dragging < index ? 'drop-after' : 'drop-before'),
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      onDragOver={(event) => {
                        if (dragging === null || locked) return;
                        event.preventDefault();
                        setTarget(index);
                      }}
                      onDrop={(event) => {
                        if (dragging === null || locked) return;
                        event.preventDefault();
                        change(reorderRelease(plan, dragging, index));
                        setTarget(null);
                        setDragging(null);
                      }}
                    >
                      <span
                        className="release-grip"
                        title="Drag to reorder"
                        draggable={!locked}
                        onDragStart={(event) => {
                          event.dataTransfer.setData('text/plain', id);
                          event.dataTransfer.effectAllowed = 'move';
                          setDragging(index);
                        }}
                        onDragEnd={() => {
                          setDragging(null);
                          setTarget(null);
                        }}
                      >
                        <GripVertical size={15} />
                      </span>
                      <button
                        className="release-select"
                        disabled={locked}
                        onClick={() => moveScopeLine(index + 1)}
                        aria-label={`Set scope line after ${f.title}, priority ${index + 1}, ${index < cut ? 'in scope' : 'later'}`}
                        aria-pressed={cut === index + 1}
                      >
                        <span className="release-rank">{String(index + 1).padStart(2, '0')}</span>
                        <span className="release-title">
                          <strong>{f.title}</strong>
                          <span className="release-meta">
                            {f.area && <span>{f.area}</span>}
                            {f.targetDate && <span>{roadmapDate(f.targetDate)}</span>}
                            {issue && (
                              <span className="release-issue">
                                <TriangleAlert size={12} />
                                {issue}
                              </span>
                            )}
                          </span>
                        </span>
                        <span className="release-status">{f.status || '—'}</span>
                        <span className="release-work">
                          {delivery.linked ? (
                            <DeliveryProgress delivery={delivery} />
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </span>
                      </button>
                      <div className="release-tools">
                        <button
                          className="icon-button sm"
                          aria-label={'Trace ' + f.title}
                          title="Trace dependencies"
                          onClick={() => trace(id)}
                        >
                          <Workflow size={15} />
                        </button>
                        <Menu
                          label={label}
                          trigger={(props) => (
                            <button
                              {...props}
                              className="icon-button sm"
                              aria-label={label}
                              title={label}
                            >
                              <Ellipsis size={16} />
                            </button>
                          )}
                          items={[
                            {
                              label: 'Initiative details',
                              icon: <SquareArrowOutUpRight size={14} />,
                              onSelect: () => open(id),
                            },
                            {
                              label: 'Edit initiative',
                              icon: <Pencil size={14} />,
                              disabled: busy,
                              onSelect: () => edit(f),
                            },
                            {
                              label: 'Edit dependencies',
                              icon: <Workflow size={14} />,
                              disabled: busy || features.length === 1,
                              onSelect: () => edit(f, true),
                            },
                            {
                              label: 'Move up',
                              icon: <ArrowUp size={14} />,
                              disabled: locked || index === 0,
                              onSelect: () => change(reorderRelease(plan, index, index - 1)),
                            },
                            {
                              label: 'Move down',
                              icon: <ArrowDown size={14} />,
                              disabled: locked || index === order.length - 1,
                              onSelect: () => change(reorderRelease(plan, index, index + 1)),
                            },
                          ]}
                        />
                      </div>
                    </div>
                    {index + 1 === cut && scopeLine}
                  </Fragment>
                );
              })}
            </div>
          )}
          {deferred.length > 0 && (
            <details className="release-deferred" open={!order.length || undefined}>
              <summary>
                <Layers size={15} /> Not prioritized · {deferred.length}
                <ChevronDown size={14} />
              </summary>
              {deferred.map((f) => (
                <button className="text-button" key={f.id} onClick={() => open(f.id)}>
                  {f.title}
                </button>
              ))}
            </details>
          )}
        </>
      )}
    </div>
  );
}
