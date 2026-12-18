import assert from 'node:assert/strict';
import test from 'node:test';
import {
  branchActions,
  copiedMapParents,
  fitMapZoom,
  layoutMap,
  mapTree,
  projectNodes,
  sketchNodes,
  type MapElement,
  type MapNode,
} from '../src/lib/mind-map.ts';
import type { CanvasLink, Milestone, WorkItem } from '../shared/types.ts';

const item = {
  id: 'task',
  title: 'Schedule launch',
  status: 'todo',
  milestoneId: 'phase',
  assigneeId: null,
} as WorkItem;
const phase = { id: 'phase', title: 'Beta' } as Milestone;
const link: CanvasLink = {
  id: 'reference',
  canvasId: 'canvas',
  workspaceId: 'default',
  elementId: 'shape',
  kind: 'item',
  targetId: item.id,
};
function shape(id: string, props: Partial<MapElement> = {}): MapElement {
  return { id, type: 'rectangle', x: 0, y: 0, width: 100, height: 50, ...props };
}
function idea(id: string, parent: string = ''): MapNode {
  return {
    id: 'e.' + id,
    label: id,
    elementId: id,
    parent: parent ? 'e.' + parent : '',
    idea: true,
  };
}

test('the sketch preserves drawing labels and ordinary shapes used as branch parents', () => {
  const scene = [
    shape('shape'),
    shape('label', { type: 'text', text: 'Release', containerId: 'shape' }),
    shape('note', {
      type: 'text',
      text: 'Check policies',
      customData: { trestlMap: { parentId: 'shape', idea: true } },
    }),
    shape('external', { customData: { trestlMap: { parentId: {}, idea: true } } }),
    shape('removed', { isDeleted: true }),
  ];
  const nodes = sketchNodes(scene, [], [], []);
  assert.deepEqual(
    nodes.map((n) => n.label),
    ['Release', 'Check policies'],
  );
  assert.equal(nodes[1].parent, nodes[0].id);
  const picked = sketchNodes(
    scene,
    [link, { ...link, elementId: 'removed' }],
    [item],
    [],
    'external',
  );
  assert.equal(picked.length, 3);
  assert.equal(picked[0].label, 'Release');
  assert.equal(picked[0].item?.title, item.title);
  assert.equal(picked[2].idea, undefined);
});

test('layout repairs cycles and missing parents without mutating the drawing, and folds whole branches', () => {
  const nodes = [idea('a', 'b'), idea('b', 'a'), idea('c', 'gone'), idea('d', 'c')];
  const tree = mapTree(nodes);
  assert.equal(tree.branch('').length, 4);
  assert.equal(tree.byId.get('e.c')?.parent, '');
  assert.equal(nodes[2].parent, 'e.gone');
  const expanded = layoutMap(tree, new Set(), 'Project');
  assert.equal(expanded.positions.length, 5);
  const collapsed = layoutMap(tree, new Set(['e.c']), 'Project');
  assert(!collapsed.placed.has('e.d'));
  assert.equal(tree.branch('e.c').length, 2);
  for (const n of expanded.positions) assert(Number.isFinite(n.y));
});

test('branch review only creates checked ideas, with direct existing or selected parents', () => {
  const root = { ...idea('shape'), link, item };
  const branch = [
    root,
    idea('child', 'shape'),
    idea('grandchild', 'child'),
    idea('skip', 'shape'),
    idea('standalone', 'skip'),
  ];
  const selected = new Set(['e.shape', 'e.child', 'e.grandchild', 'e.standalone']);
  const actions = branchActions(branch, selected, phase.id, true);
  assert.deepEqual(branchActions(branch.slice(1), selected, phase.id, true, root), actions);
  assert.deepEqual(actions, [
    {
      kind: 'createItem',
      title: 'child',
      elementId: 'child',
      milestoneId: phase.id,
      parentElementId: 'shape',
    },
    {
      kind: 'createItem',
      title: 'grandchild',
      elementId: 'grandchild',
      milestoneId: phase.id,
      parentElementId: 'child',
    },
    { kind: 'createItem', title: 'standalone', elementId: 'standalone', milestoneId: phase.id },
  ]);
  assert(branchActions(branch, selected, null, false).every((a) => !('parentElementId' in a)));
});

test('project views include off-sketch work and never rewrite sketch relationships', () => {
  const sketch = [idea('notes'), { ...idea('shape', 'notes'), item, link }];
  const child = { ...item, id: 'child', parentId: item.id, milestoneId: null };
  const view = (group: Parameters<typeof projectNodes>[0]) =>
    mapTree(projectNodes(group, sketch, [item, child], [phase], [])).byId;
  assert.equal(view('milestone').get('w.task')?.parent, 'm.phase');
  assert.equal(view('milestone').get('w.child')?.parent, 'g.none');
  assert.equal(view('hierarchy').get('w.child')?.parent, 'w.task');
  assert.equal(view('status').get('w.child')?.elementId, undefined);
  assert.equal(view('status').get('w.task')?.parent, 'g.todo');
  assert.equal(view('assignee').get('g.none')?.label, 'Unassigned');
  assert.equal(view('sketch').get('e.shape')?.parent, 'e.notes');
});

test('a copied branch resolves only copied parents, even for legacy connector-only maps', () => {
  const make = (id: string, sourceId: string | undefined, parentId: string | null) => ({
    id,
    type: 'text',
    customData: { trestlMap: { sourceId, parentId, idea: true } },
  });
  const prev = [make('a', 'a', null), make('b', 'b', 'a'), make('c', 'c', 'b')];
  const [a, b, c] = [make('copyA', 'a', null), make('copyB', 'b', 'a'), make('copyC', 'c', 'b')];
  const parents = copiedMapParents([...prev, a, b, c], prev);
  assert.deepEqual(
    [...parents],
    [
      ['copyA', null],
      ['copyB', 'copyA'],
      ['copyC', 'copyB'],
    ],
  );
  assert.equal(copiedMapParents([...prev, c], prev).get('copyC'), null);
  const connector = {
    id: 'new-edge',
    type: 'arrow',
    customData: { trestlBranch: true },
    startBinding: { elementId: a.id },
    endBinding: { elementId: b.id },
  };
  const legacy = [make(a.id, undefined, null), make(b.id, undefined, 'a'), connector];
  assert.equal(copiedMapParents(legacy, []).get('copyB'), 'copyA');
  assert.equal(copiedMapParents([...prev, ...legacy.slice(1)], prev).get('copyB'), null);
});

test('fit retains readable zoom on short screens and fits the content with proportional padding', () => {
  assert.equal(fitMapZoom(320, 110, { width: 190, height: 72 }), 1);
  assert.equal(fitMapZoom(1440, 800, { width: 300, height: 400 }), 1);
  assert.equal(fitMapZoom(600, 400, { width: 600, height: 600 }), 0.5);
});
