import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUpRight,
  Check,
  CircleAlert,
  Diamond,
  GitBranch,
  Link2,
  Link2Off,
  Move,
  Network,
  Pencil,
  PencilRuler,
  Plus,
  Trash2,
  Workflow,
} from 'lucide-react';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type {
  CanvasLink,
  CanvasLinkAction,
  Project,
  ProjectCanvas,
  WorkItem,
} from '../../shared/types';
import type { CanvasCollaboration } from '../lib/canvas-collaboration';
import { preparePlacement, type SceneEdit } from '../lib/mind-map-scene';
import { mapTree, projectNodes, sketchNodes, type MapView } from '../lib/mind-map';
import { useApp } from '../lib/context';
import { ApiError, patch, post } from '../lib/api';
import { navigate, readRoute, shortDate, statuses } from '../lib/model';
import { StatusIcon } from './ui';
import { Select } from './Select';
import { MindMapView } from './MindMapView';
import { PlanningDialog, type PlanCommand, type PlanForm } from './PlanningDialog';
import './canvas-planner.css';

export function CanvasPins({
  editor,
  links,
  onPick,
}: {
  editor: ExcalidrawImperativeAPI;
  links: CanvasLink[];
  onPick: (id: string) => void;
}) {
  const { data } = useApp();
  const [selected, setSelected] = useState<string>();
  const items = useMemo(() => new Map(data.items.map((i) => [i.id, i])), [data.items]);
  const phases = useMemo(() => new Map(data.milestones.map((m) => [m.id, m])), [data.milestones]);
  const pins = useRef(new Map<string, HTMLButtonElement>());
  useEffect(() => {
    const position = () => {
      const state = editor.getAppState();
      const ids = Object.keys(state.selectedElementIds);
      const id = ids.length === 1 && !state.editingTextElement ? ids[0] : undefined;
      setSelected(id);
      if (!pins.current.size) return;
      const shapes = editor.getSceneElements();
      for (const pin of pins.current.values()) pin.hidden = true;
      for (const e of shapes) {
        const pin = pins.current.get(e.id);
        if (!pin) continue;
        const x = (e.x + state.scrollX) * state.zoom.value,
          y = (e.y + state.scrollY) * state.zoom.value;
        pin.style.transform = 'translate(' + x + 'px,' + (y - 29) + 'px)';
        pin.hidden = x < -220 || x > state.width || y < 0 || y > state.height + 40;
      }
    };
    position();
    return editor.onChange(position);
  }, [editor, links]);
  return (
    <>
      <div className="canvas-pins">
        {links.map((link) => {
          const item = link.kind === 'item' ? items.get(link.targetId) : undefined;
          const phase = link.kind === 'milestone' ? phases.get(link.targetId) : undefined;
          if (!item && !phase) return null;
          return (
            <button
              key={link.id}
              className="canvas-pin"
              title={item?.title ?? phase?.title}
              ref={(el) => {
                if (el) pins.current.set(link.elementId, el);
                else pins.current.delete(link.elementId);
              }}
              onClick={() => onPick(link.elementId)}
            >
              {item ? (
                <>
                  <StatusIcon status={item.status} />
                  <code>{item.identifier}</code>
                  <span>{item.title}</span>
                </>
              ) : (
                <>
                  <Diamond size={13} />
                  <span>{phase?.title}</span>
                  {phase?.progress && (
                    <code>
                      {phase.progress.done}/{phase.progress.total}
                    </code>
                  )}
                </>
              )}
            </button>
          );
        })}
      </div>
      {selected && (
        <button className="button canvas-link-selection" onClick={() => onPick(selected)}>
          <Network size={15} />
          {links.some((l) => l.elementId === selected) ? 'View linked work' : 'Link to project'}
        </button>
      )}
    </>
  );
}

export function CanvasPlanner({
  canvas,
  project,
  queue,
  links,
  picked,
  focusLink,
  clearPicked,
  onLinksSaved,
  edit,
  showDrawing,
  busy,
  setBusy,
}: {
  canvas: ProjectCanvas;
  project: Project;
  queue: CanvasCollaboration;
  links: CanvasLink[];
  picked?: string;
  focusLink?: string;
  clearPicked: () => void;
  onLinksSaved: (revision: number) => Promise<void>;
  edit: (change: SceneEdit) => string[];
  showDrawing: (id?: string) => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const { data, refresh, openItem, applyItems } = useApp();
  const [view, setView] = useState<MapView>('sketch');
  const [selection, select] = useState(picked ? 'e.' + picked : '');
  const [form, setForm] = useState<PlanForm>();
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [unavailable, setUnavailable] = useState<ReadonlySet<string>>(new Set());
  const updating = useRef(false);
  const items = useMemo(
    () => data.items.filter((x) => x.projectId === project.id),
    [data.items, project.id],
  );
  const milestones = useMemo(
    () => data.milestones.filter((x) => x.projectId === project.id),
    [data.milestones, project.id],
  );
  const nodes = useMemo(
    () => sketchNodes(queue.draft.scene.elements, links, items, milestones, picked),
    [queue.draft.scene.elements, links, items, milestones, picked],
  );
  const sketch = useMemo(() => mapTree(nodes), [nodes]);
  const tree = useMemo(
    () =>
      view === 'sketch'
        ? sketch
        : mapTree(projectNodes(view, nodes, items, milestones, data.users)),
    [view, sketch, nodes, items, milestones, data.users],
  );
  const selected = tree.byId.get(selection);
  const anchor = selected?.elementId;
  const title = queue.draft.title.trim() || project.name;
  const onSketch = view === 'sketch';
  const branch = useMemo(() => tree.branch(selected?.id ?? ''), [tree, selected]);
  const blocked = useMemo(() => {
    const open = new Set(
      data.items.filter((i) => !['done', 'canceled'].includes(i.status)).map((i) => i.id),
    );
    return new Set(
      (data.relations ?? [])
        .filter((r) => r.kind === 'blocks' && open.has(r.itemId) && open.has(r.targetId))
        .map((r) => r.targetId),
    );
  }, [data.items, data.relations]);
  const focusElement = links.find((l) => l.id === focusLink)?.elementId;
  useEffect(() => {
    if (!focusElement || !sketch.byId.has('e.' + focusElement)) return;
    setView('sketch');
    select('e.' + focusElement);
    // Consume a deep link once so following it again is a fresh navigation.
    const route = readRoute();
    if (route.tab === 'canvases/' + canvas.id + '/map/' + focusLink && !route.itemId) {
      const tab = 'canvases/' + canvas.id + '/map';
      location.replace('#/project/' + project.id + '?' + new URLSearchParams({ tab }));
    }
  }, [focusElement, focusLink, canvas.id, project.id, sketch]);
  const handleSelect = useCallback(
    (id: string) => {
      if (picked && id !== 'e.' + picked) clearPicked();
      select(id);
      setMessage('');
      setError('');
    },
    [picked, clearPicked],
  );
  function switchView(next: MapView) {
    const node = projectNodes(next, nodes, items, milestones, data.users).find((n) =>
      anchor
        ? n.elementId === anchor
        : selected?.item
          ? n.item?.id === selected.item.id
          : selected?.milestone
            ? n.milestone?.id === selected.milestone.id
            : false,
    );
    handleSelect(node?.id ?? '');
    setView(next);
  }
  const add = (parent: string) => {
    setError('');
    setUnavailable(new Set());
    setForm({ type: 'add', parent });
  };
  const ask = (type: Exclude<PlanForm['type'], 'add'>) => {
    setError('');
    setUnavailable(new Set());
    setForm({ type });
  };
  function move(id: string, parent: string) {
    if (busy) return;
    const moving = sketch.byId.get(id);
    if (!moving?.elementId) return;
    if (parent && !sketch.byId.has(parent)) {
      setError('The destination was removed. Choose another branch.');
      return;
    }
    if (parent && sketch.branch(id).some((n) => n.id === parent)) {
      setError('Choose a branch outside this idea’s descendants.');
      return;
    }
    try {
      edit({
        type: 'move',
        id: moving.elementId,
        parentId: sketch.byId.get(parent)?.elementId ?? null,
      });
      handleSelect(id);
      setForm(undefined);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function run(job: () => Promise<void>) {
    if (updating.current || busy) return;
    updating.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await job();
      setForm(undefined);
    } catch (e) {
      if (e instanceof ApiError && e.unavailableElementIds) {
        setUnavailable(new Set(e.unavailableElementIds));
      } else if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
        void refresh().catch(() => {});
      }
      setError((e as Error).message);
    } finally {
      updating.current = false;
      setBusy(false);
    }
  }
  async function flushPlan() {
    const visibleRevision = data.canvases?.find((c) => c.id === canvas.id)?.linksRevision ?? 0;
    const linksAtReview = queue.linksRevision;
    const before = queue.draft.scene.elements;
    if (!(await queue.flush())) throw new Error('Save the canvas before changing linked work.');
    if (queue.linksRevision !== linksAtReview || linksAtReview > visibleRevision) {
      await refresh();
      throw new Error('Canvas links changed. Review the updated plan before continuing.');
    }
    return before;
  }
  async function persist(
    actions: CanvasLinkAction[],
    placement?: ReturnType<typeof preparePlacement>['placement'],
  ) {
    const result = await post<{ revision: number; canvas?: ProjectCanvas }>(
      '/projects/' + project.id + '/canvases/' + canvas.id + '/links',
      { expectedRevision: queue.revision, actions, placement },
    );
    const refreshed = onLinksSaved(result.revision);
    if (result.canvas) queue.acceptSnapshot(result.canvas);
    else {
      queue.revision = Math.max(result.revision, queue.revision);
      queue.linksRevision = Math.max(result.revision, queue.linksRevision);
    }
    await refreshed;
  }
  async function updateItem(item: WorkItem, fields: Partial<WorkItem>) {
    const result = await patch<{ item: WorkItem }>('/items/' + item.id, {
      ...fields,
      expectedRevision: item.revision ?? 0,
    });
    applyItems([result.item]);
    await refresh();
  }
  function submit(command: PlanCommand) {
    if (updating.current || busy) return;
    setError('');
    try {
      if (command.type === 'move') {
        move(selection, command.parent);
        return;
      }
      if (command.type === 'scene') {
        const [id] = edit(command.edit);
        if (id) {
          setView('sketch');
          handleSelect('e.' + id);
        }
        if (command.edit.type === 'remove') handleSelect('');
        setForm(undefined);
        return;
      }
      void run(async () => {
        if (command.type === 'place') {
          await flushPlan();
          const placements = new Map<string, number>();
          const ideas = command.nodes.map((n, index) => {
            const parentIndex = placements.get(n.parent);
            placements.set(n.id, index);
            return {
              text: n.item ? 'Work item' : 'Milestone',
              parentId: tree.byId.get(n.parent)?.elementId ?? command.parentId,
              parentIndex,
            };
          });
          const { ids, placement } = preparePlacement(queue.draft.scene, ideas);
          await persist(
            command.nodes.map((n, i) => ({
              elementId: ids[i],
              kind: n.item ? 'item' : 'milestone',
              targetId: (n.item ?? n.milestone)!.id,
            })),
            placement,
          );
          setView('sketch');
          handleSelect('e.' + ids[0]);
        } else if (command.type === 'links') {
          const before = await flushPlan();
          // A socket acknowledgement may include a concurrent edit. Never
          // apply a reviewed title or parent to a different version of a node.
          const latest = new Map(queue.draft.scene.elements.map((e) => [e.id, e]));
          const relevant = new Set(
            command.actions.flatMap((a) =>
              a.kind === 'createItem' && a.parentElementId
                ? [a.elementId, a.parentElementId]
                : [a.elementId],
            ),
          );
          if (
            before.some((el) => {
              if (!relevant.has(el.id)) return false;
              const current = latest.get(el.id);
              return (
                !current ||
                current.isDeleted ||
                current.version !== el.version ||
                current.versionNonce !== el.versionNonce
              );
            })
          ) {
            throw new Error('The selected shapes changed. Review the updated plan and try again.');
          }
          await persist(command.actions);
          setMessage(command.message);
        } else if (command.type === 'assign') {
          await updateItem(command.item, { milestoneId: command.milestoneId });
        } else if (command.type === 'relation') {
          await post('/items/' + command.itemId + '/relations', {
            kind: command.kind,
            targetId: command.targetId,
          });
          await refresh();
          clearPicked();
          setMessage('Relationship saved.');
        }
      });
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function go(action: () => void) {
    if (updating.current || busy) return;
    updating.current = true;
    setBusy(true);
    void queue.flush().then((saved) => {
      updating.current = false;
      setBusy(false);
      if (saved) action();
      else setError('Save the canvas before leaving.');
    });
  }
  const element = anchor && queue.draft.scene.elements.find((e) => e.id === anchor);
  const endpoint = (binding: unknown) =>
    nodes.find((n) => n.elementId === (binding as { elementId?: string })?.elementId)?.item;
  const start = element && element.type === 'arrow' ? endpoint(element.startBinding) : undefined;
  const end = element && element.type === 'arrow' ? endpoint(element.endBinding) : undefined;
  const arrow = start && end && start.id !== end.id ? { start, end } : undefined;
  const canConvert = onSketch && branch.some((n) => !n.link && n.elementId) && branch.length > 1;
  const canPlace = !onSketch && branch.some((n) => (n.item || n.milestone) && !n.elementId);
  const item = selected?.item,
    phase = selected?.milestone;
  const linked = selected?.link;
  const ideaCount = nodes.filter((n) => !n.link).length;
  const related = item
    ? (data.relations ?? []).filter((r) => r.itemId === item.id || r.targetId === item.id)
    : [];
  function action(label: string, icon: ReactNode, onClick: () => void, style = '') {
    return (
      <button type="button" className={'button ' + style} onClick={onClick} disabled={busy}>
        {icon}
        {label}
      </button>
    );
  }
  return (
    <section className="canvas-planner" aria-label="Mind map">
      <div className="mm-bar">
        <div className="segmented" role="group" aria-label="Mind map view">
          <button aria-pressed={onSketch} onClick={() => switchView('sketch')}>
            <Network size={15} /> Sketch
          </button>
          <button aria-pressed={view === 'milestone'} onClick={() => switchView('milestone')}>
            <Diamond size={14} /> By milestone
          </button>
        </div>
        <Select
          className="toolbar"
          aria-label="Group project work"
          value={view === 'milestone' || onSketch ? '' : view}
          onChange={(e) => {
            if (e.target.value) switchView(e.target.value as MapView);
          }}
        >
          <option value="" disabled>
            More views
          </option>
          <option value="hierarchy">Subtasks</option>
          <option value="status">By status</option>
          <option value="assignee">By assignee</option>
        </Select>
        <span className="mm-spacer" />
        {onSketch &&
          action('Add idea', <Plus size={15} />, () => add(selected?.id ?? ''), 'primary')}
        {!onSketch &&
          canPlace &&
          action(
            selected ? 'Add to sketch' : 'Map project',
            <Plus size={15} />,
            () => ask('place'),
            'primary',
          )}
      </div>
      <MindMapView
        key={view}
        tree={tree}
        title={title}
        selected={selected?.id ?? ''}
        onSelect={handleSelect}
        onMove={move}
        onRename={(node) => {
          select(node.id);
          ask('rename');
        }}
        onAdd={add}
        sketch={onSketch}
        blocked={blocked}
        busy={busy}
      />
      <div className="mm-rail">
        {milestones.map((m) => (
          <button
            key={m.id}
            onClick={() => {
              setView('milestone');
              handleSelect('m.' + m.id);
            }}
          >
            <Diamond size={14} fill={m.completed ? 'currentColor' : 'none'} />
            {m.title}
            {!!m.progress?.total && (
              <>
                <progress value={m.progress.done} max={m.progress.total} />
                {m.progress.done}/{m.progress.total}
              </>
            )}
          </button>
        ))}
        <span className="mm-spacer" />
        <span>
          {ideaCount} {ideaCount === 1 ? 'idea' : 'ideas'}
        </span>
        <span>{nodes.filter((n) => n.link).length} linked</span>
      </div>
      <div className="mm-inspector" aria-label="Selection">
        <div className="mm-details">
          {item ? (
            <StatusIcon status={item.status} />
          ) : phase ? (
            <Diamond size={15} />
          ) : (
            <GitBranch size={16} />
          )}
          {item && <code>{item.identifier}</code>}
          <strong>{item?.title || phase?.title || selected?.label || title}</strong>
          {linked &&
            onSketch &&
            selected?.label !== (item?.title ?? phase?.title) &&
            selected?.label !== (item ? 'Work item' : 'Milestone') &&
            selected?.idea && (
              <span className="mm-original" title={selected.label}>
                Sketch · {selected.label}
              </span>
            )}
          {item && <span>{statuses.find((s) => s.id === item.status)?.name}</span>}
          {item?.assigneeId && (
            <span>{data.users.find((u) => u.id === item.assigneeId)?.name}</span>
          )}
          {(item || phase) && <span>{shortDate(item?.dueDate ?? phase?.dueDate ?? null)}</span>}
          {item && blocked.has(item.id) && (
            <span className="mm-blocked">
              <CircleAlert size={13} /> Blocked
            </span>
          )}
          {phase && <span>{phase.completed ? 'Completed' : 'Open'}</span>}
          {selected && !linked && onSketch && (
            <span>{selected.idea ? 'Idea' : 'Drawing element'}</span>
          )}
          <span className="mm-spacer" />
          {anchor &&
            action(
              'Show in drawing',
              <PencilRuler size={14} />,
              () => showDrawing(anchor),
              'ghost',
            )}
        </div>
        <div className="mm-buttons">
          {onSketch && anchor && (
            <>
              {selected?.idea &&
                action('Rename', <Pencil size={14} />, () => ask('rename'), 'ghost')}
              {action('Move', <Move size={14} />, () => ask('move'), 'ghost')}
              {!linked &&
                !selected?.pinned &&
                action('Keep on map', <Network size={14} />, () => move(selection, ''), 'ghost')}
              {selected?.idea &&
                !linked &&
                !tree.children.has(selection) &&
                action('Delete idea', <Trash2 size={14} />, () => ask('remove'), 'ghost')}
            </>
          )}
          {anchor &&
            linked &&
            action(
              'Unlink',
              <Link2Off size={14} />,
              () =>
                submit({
                  type: 'links',
                  actions: [{ kind: 'unlink', elementId: anchor, linkId: linked.id }],
                  message: 'Link removed. Project work is unchanged.',
                }),
              'ghost',
            )}
          {canConvert && action('Convert branch', <GitBranch size={14} />, () => ask('convert'))}
          {onSketch && !anchor && (
            <span className="mm-hint">
              <kbd>Shift + Enter</kbd> Child <kbd>Enter</kbd> Sibling
            </span>
          )}
          {!onSketch && !item && !phase && (
            <span className="mm-hint">Project view · Your sketch stays in place</span>
          )}
          <span className="mm-spacer" />
          {arrow &&
            action('Connect work items', <Workflow size={14} />, () => ask('relation'), 'primary')}
          {onSketch && anchor && !linked && (
            <>
              {action('Link existing', <Link2 size={14} />, () => ask('link'))}
              {action('Create milestone', <Diamond size={14} />, () => ask('milestone'))}
              {action(
                'Create work item',
                <Plus size={14} />,
                () => ask('create'),
                arrow ? '' : 'primary',
              )}
            </>
          )}
          {!onSketch &&
            anchor &&
            action('Show in sketch', <Network size={14} />, () => switchView('sketch'))}
          {item && (
            <>
              {action('Milestone', <Diamond size={14} />, () => ask('assign'))}
              {action(
                item.status === 'done' ? 'Reopen' : 'Mark done',
                <Check size={14} />,
                () =>
                  void run(() =>
                    updateItem(item, { status: item.status === 'done' ? 'todo' : 'done' }),
                  ),
              )}
              {action(
                'Open work item',
                <ArrowUpRight size={14} />,
                () => go(() => openItem(item.id)),
                'primary',
              )}
            </>
          )}
          {phase &&
            action(
              'Open milestone',
              <ArrowUpRight size={14} />,
              () => go(() => navigate('project', project.id, 'overview/' + phase.id)),
              'primary',
            )}
        </div>
        {item && related.length > 0 && (
          <div className="mm-relations">
            {related.map((r) => {
              const outgoing = r.itemId === item.id;
              const other = data.items.find((i) => i.id === (outgoing ? r.targetId : r.itemId));
              return (
                other && (
                  <button key={r.id} onClick={() => go(() => openItem(other.id))}>
                    {r.kind === 'related' ? 'Related to' : outgoing ? 'Blocks' : 'Blocked by'}{' '}
                    <code>{other.identifier}</code> {other.title}
                  </button>
                )
              );
            })}
          </div>
        )}
        {message && (
          <div role="status" className="mm-note">
            {message}
          </div>
        )}
        {!form && error && <div role="alert">{error}</div>}
      </div>
      {form && (
        <PlanningDialog
          form={form}
          sketch={sketch}
          node={selected}
          branch={branch}
          items={items}
          milestones={milestones}
          arrow={arrow}
          busy={busy}
          error={error}
          unavailable={unavailable}
          close={() => {
            if (!busy) {
              setForm(undefined);
              setError('');
            }
          }}
          submit={submit}
        />
      )}
    </section>
  );
}
