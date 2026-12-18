import { useState, type DragEvent } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CalendarDays,
  CircleArrowRight,
  CirclePause,
  Crosshair,
  Ellipsis,
  Link2,
  Pencil,
  Plus,
  Telescope,
  TriangleAlert,
} from 'lucide-react';
import type { RoadmapFeature, RoadmapHorizon } from '../../shared/types';
import { horizons, roadmapDate } from '../lib/roadmap-view';
import type { roadmapDelivery } from '../lib/roadmap-delivery';
import { tagColor } from '../lib/model';
import { Menu } from './Menu';

export type Delivery = ReturnType<typeof roadmapDelivery>;

export function DeliveryProgress({ delivery }: { delivery: Delivery }) {
  if (!delivery.linked) return null;
  const risks = [
    delivery.overdue && `${delivery.overdue} overdue`,
    delivery.blocked && `${delivery.blocked} blocked`,
    delivery.slippedMilestones &&
      `${delivery.slippedMilestones} late milestone${delivery.slippedMilestones > 1 ? 's' : ''}`,
    delivery.targetAtRisk && 'Target at risk',
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <span className="roadmap-delivery-progress">
      {delivery.total ? (
        <span className="roadmap-progress-row">
          <progress
            value={delivery.done}
            max={delivery.total}
            aria-label={`${delivery.done} of ${delivery.total} work items done`}
          />
          <span>
            {delivery.done}/{delivery.total} done
          </span>
        </span>
      ) : (
        <span>
          <Link2 size={13} /> No work items yet
        </span>
      )}
      {risks && (
        <span className="roadmap-delivery-risk">
          <TriangleAlert size={13} />
          {risks}
        </span>
      )}
    </span>
  );
}

const icons = {
  current: Crosshair,
  next: CircleArrowRight,
  future: Telescope,
  deferred: CirclePause,
};

export function HorizonLabel({ horizon }: { horizon: RoadmapHorizon }) {
  const Icon = icons[horizon];
  return (
    <span className={`roadmap-horizon-label horizon-${horizon}`}>
      <Icon size={16} aria-hidden="true" />
      {horizons.find((h) => h.id === horizon)?.title}
    </span>
  );
}

type Move = (feature: RoadmapFeature, horizon: RoadmapHorizon, beforeId: string | null) => void;

interface BoardProps {
  features: RoadmapFeature[];
  deliveries: Map<string, Delivery>;
  presenting: boolean;
  busy: boolean;
  filtered: boolean;
  open: (id: string) => void;
  edit: (feature: RoadmapFeature) => void;
  add: (horizon: RoadmapHorizon) => void;
  move: Move;
}

function FeatureMenu({
  feature,
  peers,
  busy,
  edit,
  move,
}: Pick<BoardProps, 'busy' | 'edit' | 'move'> & {
  feature: RoadmapFeature;
  peers: RoadmapFeature[];
}) {
  const index = peers.indexOf(feature);
  const label = `Actions for ${feature.title}`;
  return (
    <Menu
      label={label}
      trigger={(props) => (
        <button
          {...props}
          disabled={busy}
          className="icon-button sm roadmap-feature-menu"
          aria-label={label}
          title="Edit or move initiative"
        >
          <Ellipsis size={16} />
        </button>
      )}
      items={() => [
        { label: 'Edit initiative', icon: <Pencil size={14} />, onSelect: () => edit(feature) },
        {
          label: 'Move up',
          icon: <ArrowUp size={14} />,
          disabled: index === 0,
          onSelect: () => move(feature, feature.horizon, peers[index - 1].id),
        },
        {
          label: 'Move down',
          icon: <ArrowDown size={14} />,
          disabled: index === peers.length - 1,
          onSelect: () => move(feature, feature.horizon, peers[index + 2]?.id ?? null),
        },
        { kind: 'separator' },
        { kind: 'label', label: 'Move to' },
        ...horizons
          .filter((h) => h.id !== feature.horizon)
          .map(({ id, title }) => {
            const Icon = icons[id];
            return {
              label: title,
              icon: <Icon size={15} />,
              onSelect: () => move(feature, id, null),
            };
          }),
      ]}
    />
  );
}

function CardContent({ feature, delivery }: { feature: RoadmapFeature; delivery: Delivery }) {
  const deferred = feature.horizon === 'deferred';
  return (
    <>
      {!deferred && (feature.area || feature.targetDate) && (
        <span className="roadmap-card-meta">
          {feature.area && (
            <span className="roadmap-area">
              <span style={{ background: tagColor(feature.area) }} />
              {feature.area}
            </span>
          )}
          {feature.targetDate && (
            <time dateTime={feature.targetDate} title={`Target date ${feature.targetDate}`}>
              <CalendarDays size={13} />
              <span className="sr-only">Target </span>
              {roadmapDate(feature.targetDate)}
            </time>
          )}
        </span>
      )}
      <strong>{feature.title}</strong>
      {deferred ? (
        <span className="roadmap-purpose">
          {feature.rationale || feature.summary || 'No rationale added yet.'}
        </span>
      ) : (
        <>
          {feature.summary && <span className="roadmap-purpose">{feature.summary}</span>}
          {feature.status && (
            <span
              className={`roadmap-status ${/needs|blocked|risk/i.test(feature.status) ? 'needs-attention' : ''}`}
            >
              {feature.status}
            </span>
          )}
          <DeliveryProgress delivery={delivery} />
        </>
      )}
    </>
  );
}

interface DropPosition {
  horizon: RoadmapHorizon;
  beforeId: string | null;
}

export function RoadmapBoard({
  features,
  deliveries,
  presenting,
  busy,
  filtered,
  open,
  edit,
  add,
  move,
}: BoardProps) {
  const [drag, setDrag] = useState<RoadmapFeature | null>(null);
  const [target, setTarget] = useState<DropPosition | null>(null);
  function reset() {
    setDrag(null);
    setTarget(null);
  }

  function position(event: DragEvent<HTMLElement>, horizon: RoadmapHorizon) {
    // The first card below the pointer is the insertion anchor. Gaps and empty lanes accept drops too.
    const cards = event.currentTarget.querySelectorAll<HTMLElement>('[data-feature]');
    for (const card of cards) {
      const rect = card.getBoundingClientRect();
      if (event.clientY < rect.top + rect.height / 2)
        return { horizon, beforeId: card.dataset.feature! };
    }
    return { horizon, beforeId: null };
  }
  return (
    <div className="roadmap-columns">
      {horizons.map(({ id, title, description }) => {
        const peers = features.filter((f) => f.horizon === id);
        const drop = target?.horizon === id ? target : null;
        return (
          <section
            key={id}
            aria-label={title}
            className={`roadmap-column horizon-${id} ${drop ? 'is-over' : ''}`}
            onDragOver={(event) => {
              if (!drag || !features.includes(drag)) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              const next = position(event, id);
              if (drop?.beforeId !== next.beforeId) setTarget(next);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                setTarget(null);
            }}
            onDrop={(event) => {
              if (!drag) return;
              event.preventDefault();
              if (features.includes(drag)) move(drag, id, position(event, id).beforeId);
              reset();
            }}
          >
            <div className="roadmap-column-heading">
              <h3>
                <HorizonLabel horizon={id} />
                <span className="roadmap-count">{peers.length}</span>
              </h3>
              {!presenting && (peers.length > 0 || filtered) && (
                <button
                  className="icon-button roadmap-add"
                  disabled={busy}
                  aria-label={`Add initiative to ${title}`}
                  title={`Add initiative to ${title}`}
                  onClick={() => add(id)}
                >
                  <Plus size={16} />
                </button>
              )}
            </div>
            <div className={`roadmap-cards ${drop?.beforeId === null ? 'drop-end' : ''}`}>
              {peers.map((feature) => (
                <article
                  key={feature.id}
                  data-feature={feature.id}
                  className={`roadmap-card ${drag === feature ? 'dragging' : ''} ${drop?.beforeId === feature.id ? 'drop-before' : ''}`}
                  draggable={!presenting && !busy}
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData('text/plain', feature.title);
                    setDrag(feature);
                  }}
                  onDragEnd={reset}
                >
                  <button
                    className="roadmap-card-open"
                    aria-label={`View ${feature.title}`}
                    onClick={() => open(feature.id)}
                  >
                    <CardContent feature={feature} delivery={deliveries.get(feature.id)!} />
                  </button>
                  {!presenting && (
                    <FeatureMenu
                      feature={feature}
                      peers={peers}
                      busy={busy}
                      edit={edit}
                      move={move}
                    />
                  )}
                </article>
              ))}
              {!peers.length &&
                (filtered || presenting ? (
                  <p className="roadmap-empty">
                    {filtered ? 'No matching initiatives' : 'No initiatives'}
                  </p>
                ) : (
                  <button
                    className="roadmap-empty roadmap-add"
                    aria-label={`Add initiative to ${title}`}
                    onClick={() => add(id)}
                    disabled={busy}
                  >
                    <Plus size={17} />
                    <span>{description}</span>
                  </button>
                ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
