import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  newElementWith,
} from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type {
  ExcalidrawElement,
  ExcalidrawLinearElement,
} from '@excalidraw/excalidraw/element/types';

import type { CanvasScene } from '../../shared/types';
import { copiedMapParents } from './mind-map';

type Shape = ExcalidrawElement;
export type Idea = { text: string; parentId: string | null; parentIndex?: number };
export type SceneEdit =
  | { type: 'add'; ideas: Idea[] }
  | { type: 'rename'; id: string; text: string }
  | { type: 'move'; id: string; parentId: string | null }
  | { type: 'remove'; id: string };

// Only user-written text and relationships between drawing elements belong in a scene.
// Target titles, keys and other permission-dependent data are resolved at render time.
function changeSketch(source: readonly Shape[], edit: SceneEdit) {
  const elements = new Map<string, Shape>(source.map((e) => [e.id, e]));
  const added: string[] = [];
  const set = (shape: Shape) => {
    elements.set(shape.id, shape);
  };
  const attach = (node: Shape, id: string) =>
    set(
      newElementWith(node, {
        boundElements: [...(node.boundElements ?? []), { id, type: 'arrow' }],
      }),
    );
  const connect = (parent: Shape, child: Shape) => {
    if (
      !['rectangle', 'diamond', 'ellipse', 'text', 'image'].includes(parent.type) ||
      child.type !== 'text' ||
      child.containerId
    )
      return;
    const forward = child.x >= parent.x + parent.width;
    const x = forward ? parent.x + parent.width + 8 : parent.x - 8,
      y = parent.y + parent.height / 2;
    const dx = (forward ? child.x - 8 : child.x + child.width + 8) - x,
      dy = child.y + child.height / 2 - y;
    const points = [
      [0, 0],
      [dx * 0.42, dy * 0.15],
      [dx * 0.58, dy * 0.85],
      [dx, dy],
    ] as unknown as ExcalidrawLinearElement['points'];
    const [edge] = convertToExcalidrawElements([
      {
        type: 'arrow',
        x,
        y,
        points,
        strokeColor: '#8692a3',
        roughness: 0,
        strokeWidth: 1.5,
        roundness: { type: 2 },
        endArrowhead: null,
        customData: { trestlBranch: true },
      },
    ]);
    if (edge.type !== 'arrow') return;
    set(
      newElementWith(edge, {
        // The skeleton converter nudges arrow tips by half a pixel. The editor
        // requires the first point to be exactly [0, 0] to edit a connector.
        points,
        startBinding: { elementId: parent.id, focus: 0, gap: 8 },
        endBinding: { elementId: child.id, focus: 0, gap: 8 },
      }),
    );
    attach(parent, edge.id);
    attach(child, edge.id);
  };
  const disconnect = (id: string, remove: boolean) => {
    for (const edge of elements.values()) {
      if (edge.isDeleted || edge.type !== 'arrow' || !edge.customData?.trestlBranch) continue;
      if (edge.endBinding?.elementId !== id && !(remove && edge.startBinding?.elementId === id))
        continue;
      set(newElementWith(edge, { isDeleted: true }));
      for (const end of [edge.startBinding, edge.endBinding]) {
        const el = end && elements.get(end.elementId);
        if (el)
          set(
            newElementWith(el, {
              boundElements: el.boundElements?.filter((b) => b.id !== edge.id) ?? null,
            }),
          );
      }
    }
  };
  if (edit.type === 'add') {
    const occupied = [...elements.values()].filter((e) => !e.isDeleted);
    const origin = occupied.reduce((max, e) => Math.max(max, e.x + e.width + 100), 0);
    const lastRoot = occupied.find((e) => e.customData?.trestlMap?.parentId === null);
    for (const idea of edit.ideas) {
      const parentId = idea.parentIndex === undefined ? idea.parentId : added[idea.parentIndex];
      const parent = parentId ? elements.get(parentId) : undefined;
      if (parentId && (!parent || parent.isDeleted))
        throw new Error('This branch has been removed.');
      const x = parent ? parent.x + parent.width + 140 : (lastRoot?.x ?? origin);
      let y = parent?.y ?? lastRoot?.y ?? 0;
      const [label] = convertToExcalidrawElements([
        {
          type: 'text',
          text: idea.text,
          x,
          y,
          fontSize: parent ? 20 : 24,
          strokeColor: parent ? '#1e293b' : '#1864ab',
          customData: { trestlMap: { parentId, idea: true } },
        },
      ]);
      for (const box of occupied
        .filter((e) => e.type !== 'arrow' && e.x < x + label.width + 28 && e.x + e.width > x - 28)
        .sort((a, b) => a.y - b.y)) {
        if (box.y + box.height + 40 > y && box.y < y + label.height + 40)
          y = box.y + box.height + 40;
      }
      const child = newElementWith(label, {
        y,
        customData: { trestlMap: { parentId, idea: true, sourceId: label.id } },
      });
      set(child);
      occupied.push(child);
      added.push(child.id);
      if (parent) connect(parent, child);
    }
  } else {
    const original = elements.get(edit.id);
    if (!original || original.isDeleted) throw new Error('This shape was removed.');
    if (edit.type === 'rename') {
      if (original.type !== 'text' || original.containerId)
        throw new Error('Edit this shape in the drawing.');
      const [label] = convertToExcalidrawElements([
        {
          type: 'text',
          x: 0,
          y: 0,
          text: edit.text,
          fontSize: original.fontSize,
          fontFamily: original.fontFamily,
        },
      ]);
      set(
        newElementWith(original, {
          text: edit.text,
          originalText: edit.text,
          width: label.width,
          height: label.height,
        }),
      );
    } else {
      disconnect(original.id, edit.type === 'remove');
      const current = elements.get(original.id)!;
      if (edit.type === 'remove') {
        if (current.type !== 'text' || current.containerId || !current.customData?.trestlMap?.idea)
          throw new Error('Remove this shape in the drawing.');
        if (current.boundElements?.length)
          throw new Error('This idea has drawing connections. Delete it in the drawing.');
        set(newElementWith(current, { isDeleted: true }));
      } else {
        const next = newElementWith(current, {
          customData: {
            ...current.customData,
            trestlMap: {
              parentId: edit.parentId,
              sourceId: current.id,
              idea: current.customData?.trestlMap?.idea === true,
            },
          },
        });
        set(next);
        const parent = edit.parentId && elements.get(edit.parentId);
        if (edit.parentId && (!parent || parent.isDeleted))
          throw new Error('This branch has been removed.');
        if (parent && next.customData?.trestlMap?.idea) connect(parent, next);
      }
    }
  }
  return { elements: [...elements.values()], added };
}

// Stage generic labels off-editor. A rejected placement must never enter
// Excalidraw history, the collaboration journal or a peer's scene.
export function preparePlacement(scene: CanvasScene, ideas: Idea[]) {
  const { elements, added } = changeSketch(scene.elements as unknown as Shape[], {
    type: 'add',
    ideas,
  });
  return { ids: added, placement: elements.slice(scene.elements.length) };
}

export function duplicateSketch(next: readonly Shape[], previous: readonly Shape[]) {
  const parents = copiedMapParents(next, previous);
  if (!parents.size) return;
  return next.map((el) =>
    parents.has(el.id)
      ? newElementWith(el, {
          customData: {
            ...el.customData,
            trestlMap: {
              ...el.customData?.trestlMap,
              parentId: parents.get(el.id),
              sourceId: el.id,
            },
          },
        })
      : el,
  );
}

export function editSketch(editor: ExcalidrawImperativeAPI, edit: SceneEdit) {
  const { elements, added } = changeSketch(editor.getSceneElementsIncludingDeleted(), edit);
  editor.updateScene({
    elements,
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
  return added;
}
