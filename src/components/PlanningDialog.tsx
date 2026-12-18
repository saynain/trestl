import { useState } from 'react';
import type { CanvasLinkAction, Milestone, WorkItem } from '../../shared/types';
import { branchActions, type MapNode, type MapTree } from '../lib/mind-map';
import type { SceneEdit } from '../lib/mind-map-scene';
import { Select } from './Select';
import { Modal } from './ui';

const titles = {
  add: 'Add idea',
  rename: 'Rename idea',
  remove: 'Delete idea',
  move: 'Move branch',
  link: 'Link existing work',
  create: 'Create work item',
  milestone: 'Create milestone',
  convert: 'Convert branch to work items',
  assign: 'Change milestone',
  place: 'Add to sketch',
  relation: 'Connect work items',
};
export type PlanForm =
  { type: 'add'; parent: string } | { type: Exclude<keyof typeof titles, 'add'> };
export type PlanCommand =
  | { type: 'move'; parent: string }
  | { type: 'scene'; edit: SceneEdit }
  | { type: 'links'; actions: CanvasLinkAction[]; message: string }
  | { type: 'place'; nodes: MapNode[]; parentId: string | null }
  | { type: 'assign'; item: WorkItem; milestoneId: string | null }
  | { type: 'relation'; itemId: string; targetId: string; kind: 'related' | 'blocks' };

export function PlanningDialog({
  form,
  sketch,
  node,
  branch,
  items,
  milestones,
  arrow,
  busy,
  error,
  unavailable,
  submit,
  close,
}: {
  form: PlanForm;
  sketch: MapTree;
  node?: MapNode;
  branch: MapNode[];
  items: WorkItem[];
  milestones: Milestone[];
  arrow?: { start: WorkItem; end: WorkItem };
  busy: boolean;
  error: string;
  unavailable: ReadonlySet<string>;
  submit: (command: PlanCommand) => void;
  close: () => void;
}) {
  const type = form.type;
  const addTo = form.type === 'add' ? form.parent : '';
  const [opened] = useState(() => ({ node, arrow }));
  const [text, setText] = useState(type === 'add' ? '' : (node?.label.slice(0, 240) ?? ''));
  const [kind, setKind] = useState<'item' | 'milestone'>('item');
  const [target, setTarget] = useState('');
  const [date, setDate] = useState('');
  const [parent, setParent] = useState(type === 'move' ? (node?.parent ?? '') : '');
  const [phase, setPhase] = useState(
    type === 'assign'
      ? (node?.item?.milestoneId ?? '')
      : (node?.item?.milestoneId ??
          node?.milestone?.id ??
          sketch.byId.get(node?.parent ?? '')?.milestone?.id ??
          ''),
  );
  const [subtasks, setSubtasks] = useState(true);
  const [relation, setRelation] = useState<'blocks' | 'blocked_by' | 'related'>('blocks');
  const [asChild, setAsChild] = useState(false);
  const candidates =
    type === 'place'
      ? branch.filter((n) => (n.item || n.milestone) && !n.elementId)
      : branch.filter((n) => n.elementId && !n.link);
  const [checked, setChecked] = useState(() => new Set(candidates.slice(0, 200).map((n) => n.id)));
  const selected = candidates.filter(
    (n) => checked.has(n.id) && !(n.elementId && unavailable.has(n.elementId)),
  );
  const parentNode = node && sketch.byId.get(node.parent);
  const displayName = (n?: MapNode) => n?.item?.title ?? n?.milestone?.title ?? n?.label;
  const proposals =
    type === 'convert'
      ? branchActions(
          branch,
          new Set(selected.map((n) => n.id)),
          phase || null,
          subtasks,
          parentNode,
        )
      : [];
  const parents = new Map(
    proposals.map((a) => [a.elementId, a.kind === 'createItem' ? a.parentElementId : undefined]),
  );
  const excluded = new Set(type === 'move' ? branch.map((n) => n.id) : []);
  const elementId = node?.elementId;
  const requiresTitle = ['add', 'rename', 'create', 'milestone'].includes(type);
  const batch = type === 'convert' || type === 'place';
  function selectionError() {
    const original = opened.node;
    if (
      type === 'assign' &&
      original?.item?.id === node?.item?.id &&
      original?.item?.revision !== node?.item?.revision
    ) {
      const current =
        milestones.find((m) => m.id === node?.item?.milestoneId)?.title ?? 'No milestone';
      return (
        'The work item changed while you were editing. Current milestone is “' +
        current +
        '”. Close and reopen to review it.'
      );
    }
    if (
      (type === 'add' && addTo && !sketch.byId.has(addTo)) ||
      (type !== 'add' && (original?.id !== node?.id || original?.link?.id !== node?.link?.id)) ||
      (type === 'relation' &&
        (!arrow ||
          opened.arrow?.start.id !== arrow.start.id ||
          opened.arrow?.end.id !== arrow.end.id)) ||
      (type === 'remove' && (node?.link || branch.length > 1)) ||
      (['move', 'create'].includes(type) && original?.parent !== node?.parent) ||
      (['rename', 'create', 'milestone', 'remove'].includes(type) &&
        original?.label !== node?.label)
    )
      return 'This selection changed. Close the dialog and review the latest map.';
    if (
      (type === 'move' || type === 'place') &&
      parent &&
      (!sketch.byId.has(parent) || excluded.has(parent))
    )
      return 'This branch is no longer available. Choose a different parent.';
    if (
      type === 'link' &&
      target &&
      !(kind === 'item' ? items : milestones).some((t) => t.id === target)
    )
      return 'The selected work is no longer available. Choose another target.';
    if (
      (type === 'create' || type === 'convert' || type === 'assign') &&
      phase &&
      !milestones.some((m) => m.id === phase)
    )
      return 'That milestone is no longer available. Choose a different milestone.';
  }
  const stale = selectionError();
  const valid =
    !stale &&
    (batch || !elementId || !unavailable.has(elementId)) &&
    (!requiresTitle || !!text.trim()) &&
    (!batch || (!!selected.length && selected.length <= 200)) &&
    (type !== 'link' || !!target) &&
    (type !== 'assign' || phase !== (node?.item?.milestoneId ?? '')) &&
    (type !== 'move' || parent !== node?.parent || !node?.pinned);
  function save() {
    if (!valid || busy) return;
    const title = text.trim();
    if (type === 'add') {
      if (addTo && !sketch.byId.has(addTo)) return;
      submit({
        type: 'scene',
        edit: {
          type: 'add',
          ideas: [{ text: title, parentId: sketch.byId.get(addTo)?.elementId ?? null }],
        },
      });
    } else if (type === 'rename' && elementId)
      submit({ type: 'scene', edit: { type: 'rename', id: elementId, text: title } });
    else if (type === 'remove' && elementId)
      submit({ type: 'scene', edit: { type: 'remove', id: elementId } });
    else if (type === 'move') submit({ type: 'move', parent });
    else if (type === 'link' && elementId)
      submit({
        type: 'links',
        actions: [{ kind, targetId: target, elementId }],
        message: 'Linked to existing work.',
      });
    else if (type === 'create' && elementId)
      submit({
        type: 'links',
        actions: [
          {
            kind: 'createItem',
            title,
            elementId,
            milestoneId: phase || null,
            parentElementId: asChild ? parentNode?.elementId : undefined,
          },
        ],
        message: 'Work item created and linked.',
      });
    else if (type === 'milestone' && elementId)
      submit({
        type: 'links',
        actions: [{ kind: 'createMilestone', title, elementId, dueDate: date || null }],
        message: 'Milestone created and linked.',
      });
    else if (type === 'convert')
      submit({
        type: 'links',
        actions: proposals,
        message:
          'Created and linked ' +
          proposals.length +
          (proposals.length === 1 ? ' work item.' : ' work items.'),
      });
    else if (type === 'assign' && opened.node?.item)
      submit({ type: 'assign', item: opened.node.item, milestoneId: phase || null });
    else if (type === 'place')
      submit({
        type: 'place',
        nodes: selected,
        parentId: sketch.byId.get(parent)?.elementId ?? null,
      });
    else if (type === 'relation' && arrow)
      submit({
        type: 'relation',
        itemId: relation === 'blocked_by' ? arrow.end.id : arrow.start.id,
        targetId: relation === 'blocked_by' ? arrow.start.id : arrow.end.id,
        kind: relation === 'related' ? 'related' : 'blocks',
      });
  }
  const action =
    type === 'convert'
      ? 'Create ' + selected.length + (selected.length === 1 ? ' work item' : ' work items')
      : type === 'assign'
        ? 'Update milestone'
        : type === 'link'
          ? 'Link to shape'
          : type === 'move'
            ? 'Move in sketch'
            : titles[type];
  return (
    <Modal title={titles[type]} onClose={close}>
      <form
        className="canvas-create mm-form"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        {type === 'add' && (
          <p>
            Under <strong>{displayName(sketch.byId.get(addTo)) ?? 'the map root'}</strong>
          </p>
        )}
        {requiresTitle && (
          <label className="field">
            {type === 'add' || type === 'rename' ? 'Idea' : 'Title'}
            <input
              className="input"
              autoFocus
              required
              maxLength={240}
              value={text}
              placeholder={type === 'add' ? 'What should we explore?' : ''}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
        )}
        {type === 'remove' && <p>Remove “{node?.label}” from the sketch and the drawing?</p>}
        {type === 'milestone' && (
          <label className="field">
            Due date
            <input
              type="date"
              className="input"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>
        )}
        {(type === 'move' || type === 'place') && (
          <label className="field">
            Sketch branch
            <Select
              className="input"
              aria-label="Sketch branch"
              searchable
              value={parent}
              onChange={(e) => setParent(e.target.value)}
            >
              <option value="">Map root</option>
              {Array.from(sketch.byId.values())
                .filter((n) => !excluded.has(n.id))
                .map((n) => (
                  <option value={n.id} key={n.id}>
                    {n.item?.title ?? n.milestone?.title ?? n.label}
                  </option>
                ))}
            </Select>
          </label>
        )}
        {type === 'move' && (
          <p>This only changes the sketch. Project assignments and subtasks stay the same.</p>
        )}
        {type === 'link' && (
          <>
            <div className="segmented" role="group" aria-label="Link type">
              <button
                type="button"
                aria-pressed={kind === 'item'}
                onClick={() => {
                  setKind('item');
                  setTarget('');
                }}
              >
                Work item
              </button>
              <button
                type="button"
                aria-pressed={kind === 'milestone'}
                onClick={() => {
                  setKind('milestone');
                  setTarget('');
                }}
              >
                Milestone
              </button>
            </div>
            <Select
              className="input"
              aria-label={kind === 'item' ? 'Work item' : 'Milestone'}
              value={target}
              searchable
              onChange={(e) => setTarget(e.target.value)}
            >
              <option value="" disabled>
                {kind === 'item' ? 'Choose a work item…' : 'Choose a milestone…'}
              </option>
              {kind === 'item'
                ? items.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.identifier} {i.title}
                    </option>
                  ))
                : milestones.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.title}
                    </option>
                  ))}
            </Select>
            {!(kind === 'item' ? items : milestones).length && (
              <p>No {kind === 'item' ? 'work items' : 'milestones'} in this project yet.</p>
            )}
          </>
        )}
        {['assign', 'convert', 'create'].includes(type) && (
          <label className="field">
            Milestone
            <Select
              className="input"
              aria-label="Milestone"
              value={phase}
              onChange={(e) => setPhase(e.target.value)}
            >
              <option value="">No milestone</option>
              {milestones.map((m) => (
                <option value={m.id} key={m.id}>
                  {m.title}
                </option>
              ))}
            </Select>
          </label>
        )}
        {type === 'create' && parentNode?.item && (
          <label className="mm-check">
            <input
              type="checkbox"
              checked={asChild}
              onChange={(e) => setAsChild(e.target.checked)}
            />
            Create as a subtask of {parentNode.item.identifier}
          </label>
        )}
        {type === 'convert' && (
          <label className="mm-check">
            <input
              type="checkbox"
              checked={subtasks}
              onChange={(e) => setSubtasks(e.target.checked)}
            />
            Create subtasks following the sketch
          </label>
        )}
        {type === 'relation' && arrow && (
          <>
            <p>
              {arrow.start.identifier} · {arrow.start.title}
            </p>
            <Select
              className="input"
              aria-label="Relationship"
              value={relation}
              onChange={(e) => setRelation(e.target.value as typeof relation)}
            >
              <option value="blocks">Blocks</option>
              <option value="blocked_by">Is blocked by</option>
              <option value="related">Related to</option>
            </Select>
            <p>
              {arrow.end.identifier} · {arrow.end.title}
            </p>
          </>
        )}
        {batch && (
          <>
            <p>
              {type === 'place'
                ? 'Add linked shapes to this canvas. Existing work stays unchanged.'
                : 'Review new work. Existing links and unchecked ideas stay unchanged.'}{' '}
              {candidates.length > 200 ? 'Select up to 200 at a time.' : ''}
            </p>
            <div className="mm-review">
              {candidates.map((n) => {
                const parentId = n.elementId && parents.get(n.elementId);
                const locked = !!n.elementId && unavailable.has(n.elementId);
                return (
                  <label className="mm-check" key={n.id}>
                    <input
                      type="checkbox"
                      disabled={locked}
                      checked={!locked && checked.has(n.id)}
                      onChange={(e) => {
                        const next = new Set(checked);
                        if (e.target.checked) next.add(n.id);
                        else next.delete(n.id);
                        setChecked(next);
                      }}
                    />
                    <span>
                      {n.item?.identifier} {n.label.slice(0, 240)}
                      {locked && <small>Already linked · excluded</small>}
                      {parentId && (
                        <small>Subtask of {displayName(sketch.byId.get('e.' + parentId))}</small>
                      )}
                    </span>
                  </label>
                );
              })}
            </div>
          </>
        )}
        {(stale || error) && <div role="alert">{stale || error}</div>}
        <div className="canvas-form-actions">
          <button type="button" className="button" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button
            className={type === 'remove' ? 'button danger solid' : 'button primary'}
            disabled={busy || !valid}
          >
            {busy ? 'Saving…' : action}
          </button>
        </div>
      </form>
    </Modal>
  );
}
