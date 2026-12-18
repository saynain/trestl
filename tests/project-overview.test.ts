import test from 'node:test';
import assert from 'node:assert/strict';
import type { Milestone, WorkItem } from '../shared/types.ts';
import { demoRoadmap } from '../server/roadmap-demo.ts';
import {
  orderMilestones,
  overviewDate,
  overviewPriorities,
  overviewWork,
} from '../src/lib/project-overview.ts';

const date = '2026-12-31';
test('overview dates show the year when deadlines cross the year boundary', () => {
  assert.equal(overviewDate('2026-12-25', date), '25 Dec');
  assert.equal(overviewDate('2027-01-01', date), '1 Jan 2027');
});

function item(id: string, fields: Partial<WorkItem> = {}): WorkItem {
  return {
    id,
    identifier: 'TEST-' + id,
    title: id,
    description: '',
    projectId: 'test',
    parentId: null,
    type: 'task',
    status: 'todo',
    priority: 'none',
    assigneeId: null,
    dueDate: null,
    followUpDate: null,
    recurrence: null,
    labels: [],
    visibility: 'workspace',
    creatorId: 'me',
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z',
    completedAt: null,
    position: 1,
    ...fields,
  };
}

const ids = (items: WorkItem[]) => items.map((i) => i.id);

test('immediate priorities come from deadlines, follow-ups and urgency without mutating the list', () => {
  const items = [
    item('undated'),
    item('upcoming', { dueDate: '2027-01-02' }),
    item('urgent', { priority: 'urgent' }),
    item('overdue', { dueDate: '2026-12-30', followUpDate: date, priority: 'urgent' }),
    item('review', { followUpDate: date, dueDate: '2027-01-01' }),
    item('today', { dueDate: date }),
    item('deferred', { followUpDate: '2027-01-02' }),
  ];
  const original = ids(items);
  const work = overviewWork(items, { items }, date);
  assert.deepEqual(ids(work.matches.overdue), ['overdue']);
  assert.equal(work.focus.title, 'Needs attention');
  assert.deepEqual(ids(work.focus.items), ['overdue', 'today', 'review', 'urgent']);
  assert.equal(work.matches.open.length, 7);
  assert.deepEqual(ids(items), original);
});

test('only unresolved blocking links with visible endpoints affect the project queue', () => {
  const items = [item('child', { projectId: 'child' }), item('ready')];
  const outside = [item('one'), item('two'), item('closed', { status: 'canceled' })];
  const work = overviewWork(
    items,
    {
      items: [...items, ...outside],
      relations: [
        { id: '1', kind: 'blocks', itemId: 'one', targetId: 'child' },
        { id: '2', kind: 'blocks', itemId: 'two', targetId: 'child' },
        { id: '3', kind: 'blocks', itemId: 'closed', targetId: 'ready' },
        { id: '4', kind: 'blocks', itemId: 'hidden', targetId: 'ready' },
        { id: '5', kind: 'related', itemId: 'one', targetId: 'ready' },
      ],
    },
    date,
  );
  assert.deepEqual(ids(work.matches.blocked), ['child']);
  assert.deepEqual(ids(work.blockers.get('child')!), ['one', 'two']);
  assert.deepEqual(ids(work.matches.open), ['child', 'ready']);
});

test('done and canceled work stay separate and never compete with open deadlines', () => {
  const items = [
    item('first', { status: 'done', completedAt: '2026-12-01T10:00:00Z', dueDate: '2026-12-01' }),
    item('canceled', { status: 'canceled', dueDate: '2027-01-01', priority: 'urgent' }),
    item('last', { status: 'done', completedAt: '2026-12-28T10:00:00Z', followUpDate: date }),
  ];
  const work = overviewWork(items, { items }, date);
  assert.deepEqual(ids(work.matches.done), ['last', 'first']);
  assert.deepEqual(ids(work.matches.canceled), ['canceled']);
  assert.deepEqual(work.matches.open, []);
  assert.deepEqual(work.focus.items, []);
  assert.deepEqual(work.matches.overdue, []);
});

test('unfinished milestones come first, in deadline order with undated milestones last', () => {
  const milestone = (title: string, dueDate: string | null, completed = false): Milestone => ({
    id: title,
    title,
    dueDate,
    completed,
    projectId: 'test',
  });
  const milestones = [
    milestone('done', '2026-12-01', true),
    milestone('undated', null),
    milestone('next', '2027-01-01'),
    milestone('late', '2026-12-30'),
  ];
  assert.deepEqual(
    milestones.sort(orderMilestones).map((m) => m.title),
    ['late', 'next', 'undated', 'done'],
  );
});

test('the work chart counts a blocked, overdue item in its status exactly once', () => {
  const items = [
    item('late', { status: 'in_review', dueDate: '2026-12-01' }),
    item('working', { status: 'in_progress' }),
    item('low', { dueDate: '2027-01-01', priority: 'low' }),
    item('high', { dueDate: '2027-01-01', priority: 'high' }),
    item('later', { status: 'backlog' }),
    item('closed', { status: 'done' }),
  ];
  const work = overviewWork(
    items,
    {
      items,
      relations: [{ id: '1', kind: 'blocks', itemId: 'working', targetId: 'late' }],
    },
    date,
  );
  assert.deepEqual(ids(work.matches.in_review), ['late']);
  assert.deepEqual(ids(work.matches.overdue), ['late']);
  assert.deepEqual(ids(work.matches.blocked), ['late']);
  assert.deepEqual(ids(work.focus.items), ['late']);
  assert.deepEqual(ids(work.matches.in_progress), ['working']);
  assert.deepEqual(ids(work.matches.todo), ['high', 'low']);
  assert.deepEqual(ids(work.matches.backlog), ['later']);
  assert.equal(work.matches.open.length, 5);
  assert.deepEqual(ids(work.dependents.get('working')!), ['late']);
});

test('active work takes priority over future tasks without promoting backlog ideas', () => {
  const backlog = item('idea', { status: 'backlog' });
  const ready = item('ready', { dueDate: '2027-01-02' });
  const active = item('review', { status: 'in_review' });
  for (const [items, title, expected] of [
    [[backlog, ready, active], 'Active work', ['review']],
    [[backlog, ready], 'Up next', ['ready']],
    [[backlog], 'Up next', []],
    [[], 'Up next', []],
  ] as [WorkItem[], string, string[]][]) {
    const { focus } = overviewWork(items, { items }, date);
    assert.equal(focus.title, title);
    assert.deepEqual(ids(focus.items), expected);
  }
});

test('written priorities follow roadmap order and omit speculative work', () => {
  const roadmap = demoRoadmap(date);
  const [first, second] = roadmap.features;
  assert.deepEqual(overviewPriorities({ roadmap }), [first, second]);
  roadmap.features = roadmap.features.filter((f) => f.horizon !== 'current');
  assert.deepEqual(
    overviewPriorities({ roadmap }),
    roadmap.features.filter((f) => f.horizon === 'next'),
  );
  roadmap.features = roadmap.features.filter((f) => f.horizon !== 'next');
  assert.deepEqual(overviewPriorities({ roadmap }), []);
  assert.deepEqual(overviewPriorities({}), []);
});
