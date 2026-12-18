import type {
  Bootstrap,
  CanvasLink,
  CanvasLinkAction,
  CanvasScene,
  Milestone,
  WorkItem,
} from '../../shared/types';
import { statuses } from './model';

export type MapView = 'sketch' | 'milestone' | 'assignee' | 'status' | 'hierarchy';
export type MapNode = {
  id: string;
  parent: string;
  label: string;
  elementId?: string;
  link?: CanvasLink;
  item?: WorkItem;
  milestone?: Milestone;
  idea?: boolean;
  pinned?: boolean;
};
export type MapElement = CanvasScene['elements'][number];

function mapInfo(e: MapElement) {
  const info = (e.customData as { trestlMap?: { parentId?: unknown; idea?: unknown } } | undefined)
    ?.trestlMap;
  if (!info || !(info.parentId === null || typeof info.parentId === 'string')) return;
  return {
    parentId: info.parentId,
    idea: info.idea === true && e.type === 'text' && !e.containerId,
  };
}

// Read the scene defensively. Imported, duplicated and concurrently edited branches
// can have missing parents, cycles or deleted elements.
export function sketchNodes(
  elements: readonly MapElement[],
  links: CanvasLink[],
  items: WorkItem[],
  milestones: Milestone[],
  picked?: string,
) {
  const byElement = new Map(links.map((l) => [l.elementId, l]));
  const work = new Map(items.map((i) => [i.id, i]));
  const phases = new Map(milestones.map((m) => [m.id, m]));
  const bound = new Map<string, string>();
  const parents = new Set<string>();
  for (const e of elements) {
    if (e.isDeleted) continue;
    const parent = mapInfo(e)?.parentId;
    if (parent) parents.add(parent);
    if (e.type === 'text' && typeof e.containerId === 'string' && typeof e.text === 'string')
      bound.set(e.containerId, e.text);
  }
  const nodes: MapNode[] = [];
  for (const e of elements) {
    if (e.isDeleted) continue;
    const info = mapInfo(e);
    const link = byElement.get(e.id);
    if (!info && !link && !parents.has(e.id) && picked !== e.id) continue;
    const text = typeof e.text === 'string' ? e.text : (bound.get(e.id) ?? e.name);
    const label =
      (typeof text === 'string' && text.trim()) || e.type[0].toUpperCase() + e.type.slice(1);
    nodes.push({
      id: 'e.' + e.id,
      parent: info?.parentId ? 'e.' + info.parentId : '',
      elementId: e.id,
      idea: info?.idea,
      pinned: !!info,
      label,
      link,
      item: link?.kind === 'item' ? work.get(link.targetId) : undefined,
      milestone: link?.kind === 'milestone' ? phases.get(link.targetId) : undefined,
    });
  }
  return nodes;
}

// Native copy and paste remap Excalidraw bindings, but leave customData
// untouched. Resolve only inside the copied subset, including legacy arrows.
type CopyElement = {
  id: string;
  type: string;
  isDeleted?: boolean;
  customData?: Record<string, unknown>;
  startBinding?: { elementId: string } | null;
  endBinding?: { elementId: string } | null;
};
export function copiedMapParents(
  next: readonly CopyElement[],
  previous: readonly { id: string }[],
) {
  const originals = new Set(previous.map((e) => e.id));
  const copies = next.filter((e) => !e.isDeleted && !originals.has(e.id));
  const ids = new Set(copies.map((e) => e.id));
  const sources = new Map<string, string>();
  const edges = new Map<string, string>();
  for (const e of copies) {
    const source = (e.customData?.trestlMap as { sourceId?: unknown } | undefined)?.sourceId;
    if (typeof source === 'string') sources.set(source, e.id);
    const start = e.startBinding?.elementId,
      end = e.endBinding?.elementId;
    if (
      e.type === 'arrow' &&
      e.customData?.trestlBranch &&
      start &&
      end &&
      ids.has(start) &&
      ids.has(end)
    )
      edges.set(end, start);
  }
  const result = new Map<string, string | null>();
  for (const e of copies) {
    const info = e.customData?.trestlMap as { parentId?: unknown } | undefined;
    if (!info || (info.parentId !== null && typeof info.parentId !== 'string')) continue;
    result.set(
      e.id,
      edges.get(e.id) ?? (info.parentId ? sources.get(info.parentId) : null) ?? null,
    );
  }
  return result;
}

export function fitMapZoom(
  width: number,
  height: number,
  layout: { width: number; height: number },
) {
  const w = width - Math.min(116, width * 0.25);
  const h = height - Math.min(136, height * 0.25);
  return Math.max(0.15, Math.min(1, w / layout.width, h / layout.height));
}

export function projectNodes(
  view: MapView,
  sketch: MapNode[],
  items: WorkItem[],
  milestones: Milestone[],
  people: Bootstrap['users'],
) {
  if (view === 'sketch') return sketch;
  const nodes: MapNode[] = [];
  const onMap = new Map<string, MapNode>();
  for (const n of sketch) if (n.link) onMap.set(n.link.targetId, n);
  if (view === 'milestone')
    for (const milestone of milestones) {
      nodes.push({
        ...onMap.get(milestone.id),
        id: 'm.' + milestone.id,
        parent: '',
        label: milestone.title,
        milestone,
      });
    }
  const groups = new Map<string, string>();
  const names = new Map(people.map((p) => [p.id, p.name]));
  const group = (key: string, label: string) => {
    groups.set('g.' + key, label);
    return 'g.' + key;
  };
  const visibleMilestones = new Set(milestones.map((m) => m.id));
  for (const item of items) {
    const parent =
      view === 'milestone'
        ? item.milestoneId && visibleMilestones.has(item.milestoneId)
          ? 'm.' + item.milestoneId
          : group('none', 'No milestone')
        : view === 'status'
          ? group(item.status, statuses.find((s) => s.id === item.status)?.name ?? item.status)
          : view === 'assignee'
            ? group(item.assigneeId ?? 'none', names.get(item.assigneeId ?? '') ?? 'Unassigned')
            : item.parentId
              ? 'w.' + item.parentId
              : '';
    nodes.push({ ...onMap.get(item.id), id: 'w.' + item.id, parent, item, label: item.title });
  }
  for (const n of sketch) if (!n.link) nodes.push({ ...n, parent: group('ideas', 'Ideas') });
  for (const [id, label] of groups) nodes.push({ id, parent: '', label });
  return nodes;
}

export function mapTree(nodes: MapNode[]) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const seen = new Set<string>();
  const children = new Map<string, MapNode[]>();
  for (const node of nodes) {
    if (seen.has(node.id)) continue;
    const path = new Set<string>();
    let current: MapNode | undefined = node;
    while (current && !seen.has(current.id)) {
      path.add(current.id);
      if (path.has(current.parent) || !byId.has(current.parent)) {
        if (current.parent) byId.set(current.id, { ...current, parent: '' });
        break;
      }
      current = byId.get(current.parent);
    }
    for (const id of path) seen.add(id);
  }
  for (const node of byId.values()) {
    const siblings = children.get(node.parent) ?? [];
    siblings.push(node);
    children.set(node.parent, siblings);
  }
  const branch = (id: string) => {
    const result: MapNode[] = [];
    const stack = id ? [byId.get(id)!] : [...(children.get('') ?? [])].reverse();
    while (stack.length) {
      const node = stack.pop();
      if (!node) continue;
      result.push(node);
      const kids = children.get(node.id);
      if (kids) for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
    }
    return result;
  };
  return { byId, children, branch };
}
export type MapTree = ReturnType<typeof mapTree>;

export interface PlacedNode extends MapNode {
  x: number;
  y: number;
  depth: number;
  color: number;
  width: number;
}
export function layoutMap(tree: MapTree, folded: ReadonlySet<string>, title: string) {
  const root = { id: '', label: title, parent: '', depth: 0, x: 0, y: 0, width: 190, color: 0 };
  const positions: PlacedNode[] = [];
  const stack = [root];
  // Measure only visible subtrees, then centre each parent between its outer children.
  const placed = new Map<string, PlacedNode>();
  let rows = 0,
    width = 0;
  while (stack.length) {
    const n = stack.pop()!;
    const children = folded.has(n.id) ? [] : (tree.children.get(n.id) ?? []);
    if (placed.has(n.id)) {
      n.y = (placed.get(children[0].id)!.y + placed.get(children[children.length - 1].id)!.y) / 2;
      continue;
    }
    positions.push(n);
    placed.set(n.id, n);
    width = Math.max(width, n.x + n.width);
    if (!children.length) {
      n.y = rows++ * 92 + 36;
      continue;
    }
    stack.push(n);
    for (let index = children.length - 1; index >= 0; index--) {
      const child = children[index];
      stack.push({
        ...child,
        x: n.x + n.width + 92,
        y: 0,
        width: child.item || child.milestone ? 224 : tree.children.has(child.id) ? 170 : 220,
        depth: n.depth + 1,
        color: n.depth ? n.color : index % 5,
      });
    }
  }
  return { positions, placed, width, height: Math.max(1, rows) * 92 - 20 };
}

export function branchActions(
  branch: MapNode[],
  selected: ReadonlySet<string>,
  milestoneId: string | null,
  subtasks: boolean,
  parent?: MapNode,
) {
  const work = new Set<string>();
  if (parent?.item) work.add(parent.id);
  const actions: CanvasLinkAction[] = [];
  for (const n of branch) {
    if (!n.elementId) continue;
    if (n.item) work.add(n.id);
    if (n.link || !selected.has(n.id)) continue;
    actions.push({
      kind: 'createItem',
      title: n.label.trim().slice(0, 240),
      elementId: n.elementId,
      milestoneId,
      ...(subtasks && work.has(n.parent) ? { parentElementId: n.parent.slice(2) } : {}),
    });
    work.add(n.id);
  }
  return actions;
}
