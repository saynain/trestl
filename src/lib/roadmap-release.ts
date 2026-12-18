import type { RoadmapFeature, RoadmapRelease } from '../../shared/types';
import { dependencyGraph } from '../../shared/roadmap';
import type { roadmapDelivery } from './roadmap-delivery';
import { horizons } from './roadmap-view';

type Delivery = ReturnType<typeof roadmapDelivery>;

/** Keep the chosen members when a feature is deleted or deferred. Additions start below a saved cut. */
export function releaseFor(features: RoadmapFeature[], saved?: RoadmapRelease): RoadmapRelease {
  const active = horizons.flatMap(({ id }) =>
    id === 'deferred' ? [] : features.filter((f) => f.horizon === id).map((f) => f.id),
  );
  if (!saved) return { order: active, cut: features.filter((f) => f.horizon === 'current').length };
  const remaining = new Set(active);
  const order = saved.order.filter((id) => remaining.delete(id));
  const included = new Set(saved.order.slice(0, saved.cut));
  return { order: [...order, ...remaining], cut: order.filter((id) => included.has(id)).length };
}

export function reorderRelease(plan: RoadmapRelease, from: number, to: number) {
  const order = plan.order.slice();
  order.splice(to, 0, ...order.splice(from, 1));
  return { ...plan, order };
}

export function includePrerequisites(plan: RoadmapRelease, missing: Set<string>) {
  const later = plan.order.slice(plan.cut);
  const add = later.filter((id) => missing.has(id));
  return {
    order: [...plan.order.slice(0, plan.cut), ...add, ...later.filter((id) => !missing.has(id))],
    cut: plan.cut + add.length,
  };
}

export function releaseDetails(
  features: RoadmapFeature[],
  plan: RoadmapRelease,
  deliveries: Map<string, Delivery>,
) {
  const byId = new Map(features.map((f) => [f.id, f]));
  const graph = dependencyGraph(features)!;
  // Align parallel chains by the average row of their direct parents.
  const rows = new Map<string, number>();
  for (const step of graph.steps) {
    const center = (feature: RoadmapFeature) => {
      const ids = feature.prerequisiteIds ?? [];
      return ids.length ? ids.reduce((sum, id) => sum + rows.get(id)!, 0) / ids.length : 0;
    };
    step.sort((a, b) => center(a) - center(b));
    step.forEach((feature, index) => rows.set(feature.id, index));
  }
  const included = new Set(plan.order.slice(0, plan.cut));
  const missing = new Set<string>();
  const conflicts = new Map<string, string[]>();
  const items = new Map<string, string>();
  for (const id of included) {
    for (const item of deliveries.get(id)!.items) {
      if (item.status !== 'canceled') items.set(item.id, item.status);
    }
    const outside = [...graph.upstream.get(id)!].filter((parent) => {
      if (included.has(parent)) return false;
      const { done, total, milestones } = deliveries.get(parent)!;
      const complete =
        (total > 0 || milestones.length > 0) &&
        done === total &&
        milestones.every((m) => m.completed);
      return !complete;
    });
    if (outside.length) {
      conflicts.set(id, outside);
      for (const parent of outside) missing.add(parent);
    }
  }
  const done = [...items.values()].filter((status) => status === 'done').length;
  return { ...graph, byId, included, missing, conflicts, done, total: items.size };
}

export type ReleaseDetails = ReturnType<typeof releaseDetails>;
