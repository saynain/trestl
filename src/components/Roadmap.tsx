import { RoadmapBoard, DeliveryProgress, HorizonLabel, type Delivery } from './RoadmapBoard';
import { RoadmapMilestones, RoadmapTimeline } from './RoadmapTimeline';
import { ReleasePlanner } from './RoadmapRelease';
import { dependencyGraph } from '../../shared/roadmap';
import { releaseFor } from '../lib/roadmap-release';
import { RoadmapTerrain } from './RoadmapTerrain';
import { Menu } from './Menu';
import { Select } from './Select';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from 'react';
import {
  AlignLeft,
  CalendarCheck,
  ChevronDown,
  ChevronUp,
  Columns3,
  Ellipsis,
  Layers,
  Link2,
  ListOrdered,
  ListPlus,
  ListTree,
  LogOut,
  Monitor,
  Pencil,
  Plus,
  Printer,
  Workflow,
  X,
} from 'lucide-react';
import type {
  Milestone,
  Bootstrap,
  Project,
  Roadmap,
  RoadmapFeature,
  RoadmapHorizon,
  RoadmapRelease,
} from '../../shared/types';
import { api, patch, ApiError } from '../lib/api';
import { useApp } from '../lib/context';
import { descendants, navigate, today } from '../lib/model';
import { horizons, moveRoadmapFeature, needsRationale, roadmapDate } from '../lib/roadmap-view';
import { roadmapDelivery } from '../lib/roadmap-delivery';
import { clearDraft, draftKey, readDraft, saveDraft } from '../lib/drafts';
import {
  isRoadmapDraftDirty,
  shouldRecoverRoadmapDraft,
  type RoadmapDraft,
} from '../lib/roadmap-drafts';
import { Brand, Modal, Segmented } from './ui';
import { DateField } from './DateField';
import './roadmap.css';
import './roadmap-release.css';

const layouts = [
  { value: 'board', label: 'Horizons', icon: <Columns3 /> },
  { value: 'priorities', label: 'Priorities', icon: <ListOrdered /> },
  { value: 'dependencies', label: 'Dependencies', icon: <Workflow /> },
  { value: 'timeline', label: 'Timeline', icon: <ListTree /> },
] as const;
const emptyRoadmap: Roadmap = {
  revision: 0,
  headline: '',
  reviewNote: '',
  reviewedAt: null,
  features: [],
};
function DeliveryLinks({
  feature,
  delivery,
  close,
}: {
  feature: RoadmapFeature;
  delivery: Delivery;
  close: () => void;
}) {
  const { openItem } = useApp();
  if (!delivery.linked) return <p className="muted">No work linked to this initiative yet.</p>;
  const directItems = delivery.items.filter((item) => feature.itemIds?.includes(item.id));
  return (
    <section className="roadmap-delivery-links" aria-label="Linked work">
      <h3>Linked work</h3>
      <DeliveryProgress delivery={delivery} />
      <p className="muted">
        Progress reflects the work you can see. You set the status separately.
      </p>
      <ul>
        {delivery.projects.map((project) => (
          <li key={project.id}>
            <a href={`#/project/${project.id}`}>Project · {project.name}</a>
          </li>
        ))}
        {delivery.milestones.map((milestone) => (
          <li key={milestone.id}>
            <a href={`#/project/${milestone.projectId}?tab=overview/${milestone.id}`}>
              Milestone · {milestone.title}
            </a>
          </li>
        ))}
        {directItems.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              className="text-button"
              onClick={() => {
                close();
                openItem(item.id);
              }}
            >
              {item.identifier} · {item.title}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
export default function RoadmapView({
  project,
  presenting,
}: {
  project: Project;
  presenting: boolean;
}) {
  const { data, refresh, toast } = useApp();
  const projectIds = descendants(data.projects, project.id);
  const milestones = data.milestones
    .filter((m) => projectIds.has(m.projectId))
    .sort((a, b) => (a.dueDate ?? '9999-99-99').localeCompare(b.dueDate ?? '9999-99-99'));
  const roadmap = project.roadmap ?? emptyRoadmap;
  const date = today();
  const deliveries = useMemo(
    () => new Map(roadmap.features.map((f) => [f.id, roadmapDelivery(f, data, date)])),
    [roadmap.features, data, date],
  );
  const [layout, setLayout] = useState<(typeof layouts)[number]['value']>(layouts[0].value);
  const [focus, setFocus] = useState<string | null>(null);
  const [proposal, setProposal] = useState<{ base: RoadmapRelease; plan: RoadmapRelease } | null>(
    null,
  );
  const saved = releaseFor(roadmap.features, roadmap.release);
  const plan = proposal ? releaseFor(roadmap.features, proposal.plan) : saved;
  const stale =
    !!proposal &&
    JSON.stringify(releaseFor(roadmap.features, proposal.base)) !== JSON.stringify(saved);
  const planning = layout === 'priorities' || layout === 'dependencies';
  const [area, setArea] = useState('');
  const [moving, setMoving] = useState(false);
  const areas = [...new Set(roadmap.features.map((f) => f.area).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b),
  );
  const activeArea = !presenting && !planning && areas.includes(area) ? area : '';
  const visible = activeArea
    ? roadmap.features.filter((f) => f.area === activeArea)
    : roadmap.features;
  const [selected, setSelected] = useState<string | null>(null);
  const [editor, setEditor] = useState<{
    base: Roadmap;
    feature?: RoadmapFeature;
    settings?: boolean;
    dependencies?: boolean;
    milestone?: Milestone;
    initialOrder?: string[];
    horizon?: RoadmapHorizon;
  } | null>(null);
  const presentButton = useRef<HTMLButtonElement>(null);
  const exitButton = useRef<HTMLButtonElement>(null);
  const wasPresenting = useRef(false);
  const feature = roadmap.features.find((f) => f.id === selected);
  const exit = () => navigate('project', project.id, 'roadmap');
  useEffect(() => {
    if (presenting) exitButton.current?.focus();
    else if (wasPresenting.current) presentButton.current?.focus();
    wasPresenting.current = presenting;
  }, [presenting]);
  useEffect(() => {
    if (!presenting) return;
    const fn = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('[role="dialog"]')) exit();
    };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  }, [presenting, project.id]);
  async function save(next: Roadmap, message = 'Roadmap saved') {
    await patch(`/projects/${project.id}/roadmap`, {
      expectedRevision: next.revision,
      headline: next.headline,
      reviewNote: next.reviewNote,
      reviewedAt: next.reviewedAt,
      features: next.features,
      release: next.release && releaseFor(next.features, next.release),
    });
    setEditor(null);
    try {
      await refresh();
      toast(message);
    } catch {
      toast('Roadmap saved. Refresh the page to see the latest version.', 'error');
    }
  }
  async function savePlan() {
    if (moving || stale) return;
    setMoving(true);
    try {
      await save({ ...roadmap, release: plan }, 'Plan saved');
      setProposal(null);
    } catch (error) {
      toast((error as Error).message, 'error');
      if (error instanceof ApiError && error.status === 409)
        await refresh().catch(() => toast('Could not refresh the roadmap.', 'error'));
    } finally {
      setMoving(false);
    }
  }
  async function move(entry: RoadmapFeature, horizon: RoadmapHorizon, beforeId: string | null) {
    if (moving || presenting) return;
    const features = moveRoadmapFeature(roadmap.features, entry.id, horizon, beforeId);
    if (features === roadmap.features) return;
    if (entry.horizon !== horizon && needsRationale(entry, horizon)) {
      setEditor({
        base: roadmap,
        feature: { ...entry, horizon },
        initialOrder: features.map((f) => f.id),
      });
      return;
    }
    setMoving(true);
    try {
      await save(
        { ...roadmap, features },
        entry.horizon === horizon ? 'Initiative reordered' : 'Initiative moved',
      );
    } catch (error) {
      toast((error as Error).message, 'error');
      if (error instanceof ApiError && error.status === 409)
        await refresh().catch(() => toast('Could not refresh the roadmap.', 'error'));
    } finally {
      setMoving(false);
    }
  }
  const fromMilestone =
    presenting || moving
      ? undefined
      : (milestone: Milestone) => setEditor({ base: roadmap, milestone });
  async function copyLink() {
    const url = new URL(location.href);
    url.hash = `/project/${project.id}?tab=roadmap-present`;
    try {
      await navigator.clipboard.writeText(url.href);
      toast('Presentation link copied. Workspace access required.');
    } catch {
      toast(
        'Could not copy the link. Open Present and copy the address from your browser.',
        'error',
      );
    }
  }
  return (
    <section
      className={`roadmap ${presenting ? 'is-presenting' : ''}`}
      aria-label={`${project.name} roadmap`}
    >
      <div
        className="roadmap-brandbar"
        data-tauri-drag-region={
          import.meta.env.VITE_TRESTL_DESKTOP_PLATFORM === 'darwin' ? 'deep' : undefined
        }
      >
        <div className="roadmap-brand">
          <Brand small />
        </div>
        <button ref={exitButton} className="button" onClick={exit}>
          <LogOut size={17} />
          Exit presentation
        </button>
      </div>
      <header className="roadmap-heading" style={{ '--map-color': project.color } as CSSProperties}>
        <RoadmapTerrain />
        <div className="roadmap-heading-copy">
          <h2>{project.name} roadmap</h2>
          {roadmap.headline && <p className="roadmap-headline">{roadmap.headline}</p>}
          <div className="roadmap-review">
            {roadmap.reviewedAt && (
              <span>
                <CalendarCheck size={14} /> Reviewed {roadmapDate(roadmap.reviewedAt)}
              </span>
            )}
            {!presenting && (
              <button
                className="text-button"
                disabled={moving}
                onClick={() => setEditor({ base: roadmap, settings: true })}
              >
                <Pencil size={13} /> Edit summary
              </button>
            )}
          </div>
          {roadmap.reviewNote && (
            <p className="roadmap-note">
              <span>Since last review</span> {roadmap.reviewNote}
            </p>
          )}
        </div>
      </header>
      {!presenting && (
        <div className="roadmap-toolbar">
          <Segmented label="Roadmap layout" value={layout} options={layouts} onChange={setLayout} />
          {!planning && areas.length > 0 && (
            <div className="roadmap-filter">
              <Select
                className="toolbar"
                aria-label="Filter initiatives by area"
                icon={<Layers />}
                value={activeArea}
                onChange={(e) => setArea(e.target.value)}
              >
                <option value="">All areas</option>
                {areas.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </Select>
              {activeArea && (
                <button
                  className="icon-button sm"
                  aria-label="Clear area filter"
                  onClick={() => setArea('')}
                >
                  <X size={14} />
                </button>
              )}
            </div>
          )}
          <div className="roadmap-actions">
            <Menu
              label="Roadmap options"
              trigger={(props) => (
                <button
                  {...props}
                  className="icon-button"
                  aria-label="Roadmap options"
                  title="Roadmap options"
                >
                  <Ellipsis size={17} />
                </button>
              )}
              items={[
                { label: 'Copy link', icon: <Link2 size={15} />, onSelect: copyLink },
                {
                  label: 'Print / PDF',
                  icon: <Printer size={15} />,
                  onSelect: () => window.print(),
                },
              ]}
            />
            <button
              className="button ghost"
              title="Present the full Horizons board"
              aria-label="Present"
              ref={presentButton}
              onClick={() => navigate('project', project.id, 'roadmap-present')}
            >
              <Monitor size={15} />
              <span>Present</span>
            </button>
            <button
              className="button primary"
              disabled={moving}
              title="Add initiative"
              aria-label="Add initiative"
              onClick={() => setEditor({ base: roadmap })}
            >
              <Plus size={15} />
              <span>Add initiative</span>
            </button>
          </div>
        </div>
      )}
      {!presenting && planning ? (
        <ReleasePlanner
          layout={layout}
          plan={plan}
          focus={focus}
          features={roadmap.features}
          deliveries={deliveries}
          busy={moving}
          saved={!!roadmap.release}
          dirty={!!proposal}
          stale={stale}
          change={(next) =>
            setProposal(
              next && JSON.stringify(saved) !== JSON.stringify(next)
                ? { base: saved, plan: next }
                : null,
            )
          }
          commit={savePlan}
          trace={(id) => {
            setFocus(id);
            setLayout('dependencies');
          }}
          open={setSelected}
          edit={(feature, dependencies) => setEditor({ base: roadmap, feature, dependencies })}
          add={() => setEditor({ base: roadmap })}
        />
      ) : presenting || layout === 'board' ? (
        <>
          <RoadmapBoard
            features={visible}
            deliveries={deliveries}
            presenting={presenting}
            busy={moving}
            filtered={!!activeArea}
            move={move}
            open={setSelected}
            edit={(feature) => setEditor({ base: roadmap, feature })}
            add={(horizon) => setEditor({ base: roadmap, horizon })}
          />
          <RoadmapMilestones milestones={milestones} fromMilestone={fromMilestone} />
        </>
      ) : (
        <RoadmapTimeline
          features={visible}
          milestones={milestones}
          open={setSelected}
          fromMilestone={fromMilestone}
        />
      )}
      {feature && (
        <Modal title={feature.title} onClose={() => setSelected(null)}>
          <div className="simple-form roadmap-detail">
            <HorizonLabel horizon={feature.horizon} />
            {feature.summary && <p>{feature.summary}</p>}
            <dl>
              <dt>Area</dt>
              <dd>{feature.area || 'Not specified'}</dd>
              <dt>Status</dt>
              <dd>{feature.status || 'Not specified'}</dd>
              {!!feature.prerequisiteIds?.length && (
                <>
                  <dt>Prerequisites</dt>
                  <dd>
                    {feature.prerequisiteIds
                      .map((id) => roadmap.features.find((f) => f.id === id)?.title)
                      .join(', ')}
                  </dd>
                </>
              )}
              <dt>Target date</dt>
              <dd>{feature.targetDate ? roadmapDate(feature.targetDate) : 'No date committed'}</dd>
            </dl>
            <h3>Scope</h3>
            <p className="roadmap-prose">{feature.scope || 'Scope has not been added yet.'}</p>
            <h3>
              {feature.horizon === 'deferred'
                ? 'Why this is not prioritized'
                : 'Priority rationale'}
            </h3>
            <p className="roadmap-prose">{feature.rationale || 'No rationale added yet.'}</p>
            <DeliveryLinks
              feature={feature}
              delivery={deliveries.get(feature.id)!}
              close={() => setSelected(null)}
            />
            {!presenting && !moving && (
              <div className="form-actions">
                <button
                  className="button primary"
                  onClick={() => {
                    setSelected(null);
                    setEditor({ base: roadmap, feature });
                  }}
                >
                  <Pencil size={14} />
                  Edit initiative
                </button>
              </div>
            )}
          </div>
        </Modal>
      )}
      {editor && !presenting && (
        <RoadmapEditor
          key={`${editor.base.revision}-${editor.feature?.id ?? 'new'}-${editor.settings}`}
          {...editor}
          data={data}
          projectId={project.id}
          save={async (next) => {
            await save(next);
            if (!editor.settings && activeArea) setArea('');
          }}
          reload={async () => {
            const latest = await api<Project>(`/projects/${project.id}`);
            return latest.roadmap ?? emptyRoadmap;
          }}
          close={() => setEditor(null)}
        />
      )}
    </section>
  );
}
function isRoadmapDraft(value: unknown): value is RoadmapDraft {
  if (!value || typeof value !== 'object') return false;
  const saved = value as RoadmapDraft;
  const validSummary = (summary: RoadmapDraft['summary']) =>
    !!summary &&
    typeof summary.headline === 'string' &&
    typeof summary.reviewNote === 'string' &&
    (summary.reviewedAt === null || typeof summary.reviewedAt === 'string');
  const validFeature = (entry: RoadmapFeature) =>
    !!entry &&
    ['id', 'title', 'summary', 'area', 'status', 'scope', 'rationale'].every(
      (key) => typeof entry[key as keyof RoadmapFeature] === 'string',
    ) &&
    horizons.some((horizon) => horizon.id === entry.horizon) &&
    (entry.targetDate === null || typeof entry.targetDate === 'string') &&
    ['projectIds', 'milestoneIds', 'itemIds', 'prerequisiteIds'].every((key) => {
      const refs = entry[key as 'projectIds' | 'milestoneIds' | 'itemIds' | 'prerequisiteIds'];
      return (
        refs === undefined || (Array.isArray(refs) && refs.every((ref) => typeof ref === 'string'))
      );
    });
  return (
    validSummary(saved.base) &&
    Number.isInteger(saved.base.revision) &&
    saved.base.revision >= 0 &&
    (saved.base.release === undefined ||
      (!!saved.base.release &&
        Array.isArray(saved.base.release.order) &&
        saved.base.release.order.every((id) => typeof id === 'string') &&
        Number.isInteger(saved.base.release.cut))) &&
    Array.isArray(saved.base.features) &&
    saved.base.features.every(validFeature) &&
    validFeature(saved.draft) &&
    validSummary(saved.summary) &&
    Array.isArray(saved.order) &&
    saved.order.every((id) => typeof id === 'string')
  );
}
function RoadmapEditor({
  base: initialBase,
  feature,
  milestone,
  initialOrder,
  dependencies,
  settings,
  horizon,
  save,
  reload,
  close,
  data,
  projectId,
}: {
  base: Roadmap;
  feature?: RoadmapFeature;
  milestone?: Milestone;
  initialOrder?: string[];
  dependencies?: boolean;
  settings?: boolean;
  horizon?: RoadmapHorizon;
  save: (next: Roadmap) => Promise<void>;
  reload: () => Promise<Roadmap>;
  close: () => void;
  data: Bootstrap;
  projectId: string;
}) {
  const draftId = milestone ? `milestone:${milestone.id}` : `new:${horizon ?? 'current'}`;
  const storageKey = draftKey(
    data.user,
    `roadmap:${projectId}:${settings ? 'summary' : (feature?.id ?? draftId)}`,
  );
  const [recovered] = useState(() => {
    const saved = readDraft(storageKey, isRoadmapDraft);
    if (saved && shouldRecoverRoadmapDraft(saved, initialBase, !!settings, horizon ?? 'current'))
      return saved;
    clearDraft(storageKey);
    return null;
  });
  const [base, setBase] = useState(recovered?.base ?? initialBase);
  const [draft, setDraft] = useState<RoadmapFeature>(
    recovered?.draft ??
      feature ?? {
        id: crypto.randomUUID(),
        title: milestone?.title.slice(0, 120) ?? '',
        summary: '',
        area: '',
        horizon: horizon ?? 'current',
        status: '',
        scope: '',
        rationale: '',
        targetDate: milestone?.dueDate ?? null,
        milestoneIds: milestone ? [milestone.id] : undefined,
      },
  );
  const [summary, setSummary] = useState(
    recovered?.summary ?? {
      headline: base.headline,
      reviewNote: base.reviewNote,
      reviewedAt: base.reviewedAt,
    },
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [order, setOrder] = useState(
    recovered?.order ?? initialOrder ?? base.features.map((f) => f.id),
  );
  const linkCount =
    (draft.projectIds?.length ?? 0) +
    (draft.milestoneIds?.length ?? 0) +
    (draft.itemIds?.length ?? 0);
  const [showLinks, setShowLinks] = useState(!!milestone);
  const [showDependencies, setShowDependencies] = useState(!!dependencies);
  const graph = useMemo(() => dependencyGraph(base.features), [base.features]);
  const choices = base.features.filter(
    (entry) =>
      entry.id !== draft.id &&
      !graph?.upstream.get(entry.id)?.has(draft.id) &&
      !draft.prerequisiteIds?.includes(entry.id),
  );
  const [showScope, setShowScope] = useState(false);
  const nameId = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const work = useMemo(() => {
    if (settings || feature || milestone) return [];
    const ids = descendants(data.projects, projectId);
    return data.items.filter(
      (item) => item.projectId && ids.has(item.projectId) && item.status !== 'canceled',
    );
  }, [data, projectId, settings, feature, milestone]);
  // Opening a prefilled form and dismissing it is not an edit.
  const [initial] = useState({ draft, order });
  const untouched = !recovered && !settings && draft === initial.draft && order === initial.order;
  useEffect(() => {
    const snapshot = { base, draft, summary, order };
    if (!untouched && isRoadmapDraftDirty(snapshot, !!settings, horizon ?? 'current'))
      saveDraft(storageKey, snapshot);
    else clearDraft(storageKey);
  }, [storageKey, base, draft, summary, order, settings, horizon, untouched]);
  function closeEditor() {
    if (busy) return;
    close();
  }
  const field = <K extends keyof RoadmapFeature>(key: K, value: RoadmapFeature[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));
  async function persist(next: Roadmap) {
    setBusy(true);
    setError('');
    try {
      await save(next);
      clearDraft(storageKey);
    } catch (e) {
      setError((e as Error).message);
      setConflict(e instanceof ApiError && e.status === 409);
    } finally {
      setBusy(false);
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!settings && needsRationale(draft)) {
      setError('Add a reason for deferring this initiative.');
      return;
    }
    const features = order
      .map((id) => (id === draft.id ? draft : base.features.find((f) => f.id === id)!))
      .filter(Boolean);
    if (!features.some((entry) => entry.id === draft.id)) features.push(draft);
    if (!settings && !dependencyGraph(features)) {
      setError('Remove unavailable prerequisites or circular links before saving.');
      setShowDependencies(true);
      return;
    }
    void persist(settings ? { ...base, ...summary } : { ...base, features });
  }
  const peers = order.filter(
    (id) => id === draft.id || base.features.find((f) => f.id === id)?.horizon === draft.horizon,
  );
  const position = peers.indexOf(draft.id);
  function move(direction: number) {
    const neighbor = peers[position + direction];
    if (!neighbor) return;
    const next = [...order],
      a = next.indexOf(draft.id),
      b = next.indexOf(neighbor);
    [next[a], next[b]] = [next[b], next[a]];
    setOrder(next);
  }
  return (
    <Modal
      title={settings ? 'Roadmap summary' : feature ? 'Edit initiative' : 'Add initiative'}
      className="roadmap-editor-modal"
      onClose={closeEditor}
    >
      <form className="simple-form roadmap-editor" onSubmit={submit}>
        {recovered && <p className="muted">Recovered your unfinished roadmap draft.</p>}
        <fieldset disabled={busy || conflict}>
          {settings ? (
            <>
              <label className="field">
                Roadmap headline
                <input
                  className="input"
                  autoFocus
                  maxLength={240}
                  value={summary.headline}
                  onChange={(e) => setSummary({ ...summary, headline: e.target.value })}
                  placeholder="What are we focusing on, and why?"
                />
              </label>
              <label className="field">
                Since last review
                <textarea
                  className="input"
                  rows={3}
                  maxLength={500}
                  value={summary.reviewNote}
                  onChange={(e) => setSummary({ ...summary, reviewNote: e.target.value })}
                  placeholder="What changed since the last meeting?"
                />
              </label>
              <div className="field">
                <span>Reviewed on</span>
                <DateField
                  variant="field"
                  aria-label="Reviewed on"
                  placeholder="Not reviewed"
                  value={summary.reviewedAt ?? ''}
                  onChange={(value) => setSummary({ ...summary, reviewedAt: value || null })}
                />
              </div>
              <button
                className="text-button"
                type="button"
                onClick={() => setSummary({ ...summary, reviewedAt: today() })}
              >
                Mark reviewed today
              </button>
            </>
          ) : (
            <>
              <div className="field">
                <div className="roadmap-name-label">
                  <label htmlFor={nameId}>Initiative name</label>
                  {work.length > 0 && !draft.title && linkCount === 0 && (
                    <Select
                      className="toolbar"
                      aria-label="Project work"
                      icon={<ListPlus />}
                      searchable
                      value=""
                      onChange={(event) => {
                        const item = work.find((i) => i.id === event.target.value);
                        if (!item) return;
                        setDraft((d) => ({
                          ...d,
                          title: item.title.slice(0, 120),
                          targetDate: d.targetDate ?? item.dueDate,
                          itemIds: [item.id],
                        }));
                        nameInput.current?.focus();
                      }}
                    >
                      <option value="" disabled>
                        Start from work
                      </option>
                      {work.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.identifier} · {item.title}
                        </option>
                      ))}
                    </Select>
                  )}
                </div>
                <input
                  ref={nameInput}
                  id={nameId}
                  className="input"
                  autoFocus={!initialOrder}
                  required
                  maxLength={120}
                  value={draft.title}
                  onChange={(e) => field('title', e.target.value)}
                />
              </div>
              <label className="field">
                Purpose
                <textarea
                  className="input"
                  rows={2}
                  maxLength={240}
                  value={draft.summary}
                  onChange={(e) => field('summary', e.target.value)}
                  placeholder="What will this make better?"
                />
              </label>
              <div className="roadmap-form-row">
                <label className="field">
                  Horizon
                  <Select
                    className="input"
                    value={draft.horizon}
                    onChange={(e) => field('horizon', e.target.value as RoadmapHorizon)}
                  >
                    {horizons.map((h) => (
                      <option key={h.id} value={h.id}>
                        {h.title}
                      </option>
                    ))}
                  </Select>
                </label>
                <label className="field">
                  Area
                  <input
                    className="input"
                    maxLength={60}
                    list="roadmap-area-options"
                    value={draft.area}
                    onChange={(e) => field('area', e.target.value)}
                    placeholder="e.g. Operations"
                  />
                  <datalist id="roadmap-area-options">
                    {[...new Set(base.features.map((f) => f.area).filter(Boolean))].map((area) => (
                      <option key={area} value={area} />
                    ))}
                  </datalist>
                </label>
              </div>
              <div className="roadmap-form-row">
                <label className="field">
                  Status or short update
                  <input
                    className="input"
                    list="roadmap-status-options"
                    maxLength={80}
                    value={draft.status}
                    onChange={(e) => field('status', e.target.value)}
                    placeholder="e.g. Waiting for approval"
                  />
                </label>
                <div className="field">
                  <span>Target date (optional)</span>
                  <DateField
                    variant="field"
                    aria-label="Target date"
                    placeholder="No date committed"
                    value={draft.targetDate ?? ''}
                    onChange={(value) => field('targetDate', value || null)}
                  />
                </div>
              </div>
              <datalist id="roadmap-status-options">
                {[
                  'In progress',
                  'Needs a decision',
                  'Waiting for approval',
                  'Planning',
                  'Exploring',
                  'On hold',
                  'Completed',
                ].map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
              {(base.features.length > (feature ? 1 : 0) || !!draft.prerequisiteIds?.length) && (
                <details
                  className="roadmap-options"
                  open={showDependencies}
                  onToggle={(e) => setShowDependencies(e.currentTarget.open)}
                >
                  <summary>
                    <Workflow size={15} /> Dependencies{' '}
                    {Boolean(draft.prerequisiteIds?.length) && (
                      <span className="roadmap-count">{draft.prerequisiteIds?.length}</span>
                    )}{' '}
                    <ChevronDown size={15} />
                  </summary>
                  <label className="field">
                    What has to come first?
                    <Select
                      className="input"
                      value=""
                      searchable
                      disabled={!choices.length}
                      onChange={(e) =>
                        field('prerequisiteIds', [...(draft.prerequisiteIds ?? []), e.target.value])
                      }
                    >
                      <option disabled value="">
                        {choices.length ? 'Add prerequisite…' : 'No other eligible initiatives'}
                      </option>
                      {choices.map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {entry.title}
                        </option>
                      ))}
                    </Select>
                  </label>
                  <ul className="roadmap-reference-list">
                    {draft.prerequisiteIds?.map((id) => {
                      const name =
                        base.features.find((entry) => entry.id === id)?.title ??
                        'Unavailable initiative';
                      return (
                        <li key={id}>
                          <span>{name}</span>
                          <button
                            className="icon-button"
                            type="button"
                            aria-label={'Remove prerequisite ' + name}
                            onClick={() =>
                              field(
                                'prerequisiteIds',
                                draft.prerequisiteIds!.filter((key) => key !== id),
                              )
                            }
                          >
                            <X size={14} />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </details>
              )}
              <details
                className="roadmap-options"
                open={showScope || draft.horizon === 'deferred'}
                onToggle={(event) => setShowScope(event.currentTarget.open)}
              >
                <summary>
                  <AlignLeft size={15} /> Rationale and scope <ChevronDown size={15} />
                </summary>
                <label className="field">
                  {draft.horizon === 'deferred'
                    ? 'Why is this not prioritized?'
                    : 'Priority rationale'}
                  <textarea
                    className="input"
                    rows={2}
                    maxLength={500}
                    value={draft.rationale}
                    onChange={(e) => field('rationale', e.target.value)}
                    placeholder="Explain the tradeoff or when to revisit."
                    autoFocus={!!initialOrder}
                    required={draft.horizon === 'deferred'}
                  />
                </label>
                <label className="field">
                  Scope
                  <textarea
                    className="input"
                    rows={3}
                    maxLength={10000}
                    value={draft.scope}
                    onChange={(e) => field('scope', e.target.value)}
                    placeholder="What is included, and what is outside the scope?"
                  />
                </label>
              </details>
              <details
                className="roadmap-options"
                open={showLinks}
                onToggle={(event) => setShowLinks(event.currentTarget.open)}
              >
                <summary>
                  <Link2 size={15} /> Link work{' '}
                  {linkCount > 0 && <span className="roadmap-count">{linkCount}</span>}{' '}
                  <ChevronDown size={15} />
                </summary>
                {showLinks && (
                  <fieldset className="roadmap-reference-picker">
                    <legend className="sr-only">Link work</legend>
                    <p className="muted">
                      Link projects, milestones or work items to show progress, overdue work and
                      blockers.
                    </p>
                    {(
                      [
                        {
                          key: 'projectIds',
                          label: 'Projects',
                          options: data.projects.map((p) => ({ id: p.id, label: p.name })),
                        },
                        {
                          key: 'milestoneIds',
                          label: 'Milestones',
                          options: data.milestones.map((m) => ({
                            id: m.id,
                            label: `${data.projects.find((p) => p.id === m.projectId)?.name ?? 'Project'} · ${m.title}`,
                          })),
                        },
                        {
                          key: 'itemIds',
                          label: 'Work items',
                          options: data.items.map((i) => ({
                            id: i.id,
                            label: `${i.identifier} · ${i.title}`,
                          })),
                        },
                      ] as const
                    ).map(({ key, label, options }) => (
                      <div key={key}>
                        <label className="field">
                          {label}
                          <Select
                            className="input"
                            value=""
                            disabled={(draft[key]?.length ?? 0) >= 100}
                            onChange={(e) => {
                              if (e.target.value && !draft[key]?.includes(e.target.value))
                                field(key, [...(draft[key] ?? []), e.target.value]);
                            }}
                          >
                            <option value="">Add {label.toLowerCase().replace(/s$/, '')}…</option>
                            {options
                              .filter((option) => !draft[key]?.includes(option.id))
                              .map((option) => (
                                <option key={option.id} value={option.id}>
                                  {option.label}
                                </option>
                              ))}
                          </Select>
                        </label>
                        <ul className="roadmap-reference-list">
                          {(draft[key] ?? []).map((id) => (
                            <li key={id}>
                              <span>
                                {options.find((option) => option.id === id)?.label ??
                                  'Unavailable record'}
                              </span>
                              <button
                                type="button"
                                className="icon-button"
                                aria-label={`Remove ${options.find((option) => option.id === id)?.label ?? 'unavailable reference'}`}
                                onClick={() =>
                                  field(
                                    key,
                                    draft[key]!.filter((value) => value !== id),
                                  )
                                }
                              >
                                <X size={14} />
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </fieldset>
                )}
              </details>
              {feature && (
                <div className="roadmap-order">
                  <span>
                    Position in horizon {position + 1} of {peers.length}
                  </span>
                  <button
                    type="button"
                    className="button"
                    disabled={position <= 0}
                    onClick={() => move(-1)}
                  >
                    <ChevronUp size={14} />
                    Move up
                  </button>
                  <button
                    type="button"
                    className="button"
                    disabled={position >= peers.length - 1}
                    onClick={() => move(1)}
                  >
                    <ChevronDown size={14} />
                    Move down
                  </button>
                </div>
              )}
            </>
          )}
        </fieldset>
        <button
          type="button"
          className="text-button"
          disabled={busy}
          onClick={() => {
            clearDraft(storageKey);
            close();
          }}
        >
          Discard draft
        </button>
        <div className="roadmap-editor-footer">
          {error && (
            <p className="roadmap-error" role="alert">
              {error}
            </p>
          )}
          {conflict && (
            <button
              type="button"
              className="button"
              onClick={() => {
                setBusy(true);
                void reload()
                  .then((latest) => {
                    setBase(latest);
                    setOrder(latest.features.map((entry) => entry.id));
                    setConflict(false);
                    setError(
                      'Latest roadmap loaded. Your draft is kept; review it before saving again.',
                    );
                  })
                  .catch((e) => setError((e as Error).message))
                  .finally(() => setBusy(false));
              }}
              disabled={busy}
            >
              Load latest and keep draft
            </button>
          )}
          {removing ? (
            <div className="roadmap-remove">
              <p>Remove “{feature?.title}” from the roadmap?</p>
              <button
                className="button danger"
                type="button"
                disabled={busy || conflict}
                onClick={() =>
                  void persist({
                    ...base,
                    features: base.features
                      .filter((f) => f.id !== feature?.id)
                      .map((entry) =>
                        entry.prerequisiteIds
                          ? {
                              ...entry,
                              prerequisiteIds: entry.prerequisiteIds.filter(
                                (id) => id !== feature?.id,
                              ),
                            }
                          : entry,
                      ),
                  })
                }
              >
                Remove initiative
              </button>
              <button
                className="button"
                type="button"
                disabled={busy}
                onClick={() => setRemoving(false)}
              >
                Keep initiative
              </button>
            </div>
          ) : (
            <div className="form-actions">
              {feature && !settings && (
                <button
                  type="button"
                  className="text-button danger-text roadmap-remove-trigger"
                  disabled={busy || conflict}
                  onClick={() => setRemoving(true)}
                >
                  Remove from roadmap
                </button>
              )}
              <button className="button" type="button" disabled={busy} onClick={closeEditor}>
                Cancel
              </button>
              <button className="button primary" disabled={busy || conflict}>
                {busy ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          )}
        </div>
      </form>
    </Modal>
  );
}
