import type { Milestone, RoadmapFeature, RoadmapHorizon } from '../../shared/types';
import { shortDate, today } from './model';

export const horizons = [
  { id: 'current', title: 'Current focus', description: 'What we’re working on now' },
  { id: 'next', title: 'Up next', description: 'Selected, awaiting a start' },
  { id: 'future', title: 'Future possibilities', description: 'Ideas under consideration' },
  { id: 'deferred', title: 'Not prioritized', description: 'Outside the current plan' },
] as const;

export function roadmapDate(date: string, now = today()) {
  return shortDate(date) + (date.slice(0, 4) === now.slice(0, 4) ? '' : ' ' + date.slice(0, 4));
}

export function needsRationale(feature: RoadmapFeature, horizon = feature.horizon) {
  return horizon === 'deferred' && !feature.rationale.trim();
}

/** Move one feature, preserving the stored order of all other features, including hidden ones. */
export function moveRoadmapFeature(
  features: RoadmapFeature[],
  id: string,
  horizon: RoadmapHorizon,
  beforeId: string | null,
) {
  const source = features.find((f) => f.id === id);
  if (!source || id === beforeId) return features;
  const remaining = features.filter((f) => f.id !== id);
  const index =
    beforeId === null
      ? remaining.length
      : remaining.findIndex((f) => f.id === beforeId && f.horizon === horizon);
  if (index < 0) return features;
  if (source.horizon === horizon) {
    const next = features.slice(features.indexOf(source) + 1).find((f) => f.horizon === horizon);
    if ((next?.id ?? null) === beforeId) return features;
  }
  remaining.splice(index, 0, { ...source, horizon });
  return remaining;
}

type TimelineEntry =
  { date: string | null; feature: RoadmapFeature } | { date: string | null; milestone: Milestone };

/** A calendar of actual dates. Priorities without a target keep their horizon order. */
export function roadmapTimeline(features: RoadmapFeature[], milestones: Milestone[]) {
  const entries: TimelineEntry[] = [
    ...milestones.map((milestone) => ({ date: milestone.dueDate, milestone })),
    ...horizons.flatMap(({ id }) =>
      features
        .filter((f) => f.horizon === id)
        .map((feature) => ({ date: feature.targetDate, feature })),
    ),
  ];
  entries.sort((a, b) =>
    a.date === b.date ? 0 : !a.date ? 1 : !b.date ? -1 : a.date.localeCompare(b.date),
  );
  const months = new Map<string, TimelineEntry[]>();
  for (const entry of entries) {
    const month = entry.date?.slice(0, 7) ?? '';
    if (!months.has(month)) months.set(month, []);
    months.get(month)!.push(entry);
  }
  return Array.from(months, ([month, entries]) => ({ month, entries }));
}
