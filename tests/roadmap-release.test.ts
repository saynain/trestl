import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { demoRoadmap } from '../server/roadmap-demo.ts';
import { roadmapUpdate, storedRoadmap } from '../server/roadmap.ts';
import { dependencyGraph } from '../shared/roadmap.ts';
import { roadmapDelivery } from '../src/lib/roadmap-delivery.ts';
import {
  releaseFor,
  releaseDetails,
  includePrerequisites,
  reorderRelease,
} from '../src/lib/roadmap-release.ts';
import type { Bootstrap } from '../shared/types.ts';

const { revision, features, ...summary } = demoRoadmap('2026-12-18');
const [a, b, c, d, e, f, deferred] = features;
const initial = releaseFor(features);
const chain = [
  a,
  { ...b, prerequisiteIds: [a.id] },
  { ...c, prerequisiteIds: [a.id] },
  { ...d, prerequisiteIds: [b.id, c.id] },
  { ...e, prerequisiteIds: [d.id] },
  f,
  deferred,
];

test('release starts at current focus, keeps saved membership across deletes and appends new features below the cut', () => {
  assert.deepEqual(initial, { order: [a.id, b.id, c.id, d.id, e.id, f.id], cut: 2 });
  const plan = reorderRelease(initial, 3, 0);
  assert.deepEqual(plan.order.slice(0, 2), [d.id, a.id]);
  const addition = { ...a, id: randomUUID() };
  assert.deepEqual(releaseFor([addition, b, c, d, { ...e, horizon: 'deferred' }, f], plan), {
    order: [d.id, b.id, c.id, f.id, addition.id],
    cut: 1,
  });
  assert.deepEqual(releaseFor([], plan), { order: [], cut: 0 });
  assert.equal(releaseFor(features, { ...plan, cut: 0 }).cut, 0);
});

test('map groups a diamond by depth, deduplicates ancestors and separates unlinked features', () => {
  const graph = dependencyGraph(chain)!;
  assert.deepEqual(
    graph.steps.map((step) => step.map((f) => f.id)),
    [[a.id], [b.id, c.id], [d.id], [e.id]],
  );
  assert.deepEqual(graph.upstream.get(e.id), new Set([a.id, b.id, c.id, d.id]));
  assert.deepEqual(graph.loose, [f, deferred]);
});

test('cut detects indirect gaps, excludes finished prerequisites and counts shared work once', () => {
  const data = {
    projects: [],
    milestones: [],
    items: [
      { id: 'work', status: 'in_progress' },
      { id: 'done', status: 'done' },
      { id: 'dropped', status: 'canceled' },
    ],
  } as unknown as Bootstrap;
  const deliveries = new Map(
    chain.map((entry) => [
      entry.id,
      roadmapDelivery(
        { targetDate: null, itemIds: entry.id === a.id ? ['done'] : ['done', 'work', 'dropped'] },
        data,
      ),
    ]),
  );
  const plan = { order: [e.id, f.id, a.id, c.id, b.id, d.id], cut: 2 };
  const result = releaseDetails(chain, plan, deliveries);
  assert.equal(result.done, 1);
  assert.equal(result.total, 2);
  assert.deepEqual(result.missing, new Set([d.id, c.id, b.id]));
  assert.deepEqual([...result.conflicts.keys()], [e.id]);
  const fixed = includePrerequisites(plan, result.missing);
  assert.deepEqual(fixed, { order: [e.id, f.id, c.id, b.id, d.id, a.id], cut: 5 });
  assert.equal(releaseDetails(chain, fixed, deliveries).conflicts.size, 0);
});

test('update and transfer reject dangling references, cycles, and invalid cuts', () => {
  const valid = { ...summary, features: chain, release: initial };
  for (const validate of [
    (data: typeof valid) =>
      roadmapUpdate.safeParse({ ...data, expectedRevision: revision }).success,
    (data: typeof valid) => storedRoadmap.safeParse({ ...data, revision }).success,
  ]) {
    assert(validate(valid));
    for (const ids of [[e.id], [a.id], [randomUUID()], [f.id, f.id]]) {
      assert(
        !validate({ ...valid, features: [{ ...a, prerequisiteIds: ids }, ...chain.slice(1)] }),
      );
    }
    for (const order of [
      initial.order.slice(1),
      [...initial.order, a.id],
      [a.id, ...initial.order.slice(0, -1)],
      [deferred.id, ...initial.order.slice(1)],
    ]) {
      assert(!validate({ ...valid, release: { ...initial, order } }));
    }
    for (const cut of [-1, 1.5, 7]) assert(!validate({ ...valid, release: { ...initial, cut } }));
  }
});
