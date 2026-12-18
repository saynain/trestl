import assert from 'node:assert/strict';
import test from 'node:test';
import { demoRoadmap } from '../server/roadmap-demo.ts';
import {
  moveRoadmapFeature,
  needsRationale,
  roadmapDate,
  roadmapTimeline,
} from '../src/lib/roadmap-view.ts';

const [a, b, c, d, e, , deferred] = demoRoadmap('2026-12-18').features;
const features = [a, c, b, d, e, deferred];

test('deferring a feature needs a reason and keeps its proposed order while editing', () => {
  assert.equal(needsRationale(a, 'deferred'), true);
  const moved = moveRoadmapFeature(features, a.id, 'deferred', deferred.id);
  assert.deepEqual(moved.slice(-2), [{ ...a, horizon: 'deferred' }, deferred]);
  assert.equal(needsRationale({ ...moved.at(-2)!, rationale: '  ' }), true);
  assert.equal(needsRationale(deferred), false);
  assert.equal(needsRationale(a, 'future'), false);
});

test('a move can change horizons, reorder within one, or populate an empty one', () => {
  const moved = moveRoadmapFeature(features, a.id, 'next', d.id);
  assert.deepEqual(moved, [c, b, { ...a, horizon: 'next' }, d, e, deferred]);
  assert.deepEqual(moveRoadmapFeature(features, b.id, 'current', a.id), [b, a, c, d, e, deferred]);
  assert.deepEqual(moveRoadmapFeature([a, c, b], b.id, 'future', null), [
    a,
    c,
    { ...b, horizon: 'future' },
  ]);
  assert.deepEqual(features, [a, c, b, d, e, deferred]);
  assert.equal(a.horizon, 'current');
});

test('invalid or unchanged drops preserve the original array and need no save', () => {
  for (const before of [a.id, b.id, c.id, 'removed'])
    assert.equal(moveRoadmapFeature(features, a.id, 'current', before), features);
  assert.equal(moveRoadmapFeature(features, b.id, 'current', null), features);
  assert.equal(moveRoadmapFeature(features, 'deleted', 'current', null), features);
});

test('timeline interleaves milestones and targets across years and retains undated work', () => {
  const pilot = {
    id: 'pilot',
    projectId: 'p',
    title: 'Pilot',
    dueDate: '2026-12-21',
    completed: true,
  };
  const launch = { ...pilot, id: 'launch', dueDate: null };
  const dated = { ...a, targetDate: '2027-01-01' };
  const sameDay = { ...b, targetDate: pilot.dueDate };
  const timeline = roadmapTimeline([deferred, dated, c, sameDay], [launch, pilot]);
  assert.deepEqual(timeline, [
    {
      month: '2026-12',
      entries: [
        { date: pilot.dueDate, milestone: pilot },
        { date: pilot.dueDate, feature: sameDay },
      ],
    },
    { month: '2027-01', entries: [{ date: dated.targetDate, feature: dated }] },
    {
      month: '',
      entries: [
        { date: null, milestone: launch },
        { date: null, feature: c },
        { date: null, feature: deferred },
      ],
    },
  ]);
  assert.deepEqual(roadmapTimeline([], []), []);
  assert.equal(roadmapDate('2027-01-01', '2026-12-31'), '1 Jan 2027');
  assert.equal(roadmapDate('2026-12-31', '2026-12-18'), '31 Dec');
});
