import type { RoadmapFeature } from './types.ts';

/** Each step contains only features whose prerequisites were placed in earlier steps. */
export function dependencyGraph(features: RoadmapFeature[]) {
  const upstream = new Map<string, Set<string>>();
  const connected = new Set<string>();
  const steps: RoadmapFeature[][] = [];
  while (upstream.size < features.length) {
    const step = features.filter(
      (feature) =>
        !upstream.has(feature.id) &&
        (feature.prerequisiteIds ?? []).every((id) => upstream.has(id)),
    );
    if (!step.length) return null; // Missing reference or dependency cycle.
    steps.push(step);
    for (const feature of step) {
      const ancestors = new Set(feature.prerequisiteIds);
      for (const id of feature.prerequisiteIds ?? []) {
        connected.add(id);
        connected.add(feature.id);
        for (const parent of upstream.get(id)!) ancestors.add(parent);
      }
      upstream.set(feature.id, ancestors);
    }
  }
  return {
    upstream,
    steps: steps
      .map((step) => step.filter((f) => connected.has(f.id)))
      .filter((step) => step.length),
    loose: features.filter((f) => !connected.has(f.id)),
  };
}
