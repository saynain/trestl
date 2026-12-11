import { MilestoneItems, MilestoneList } from './MilestoneItems';
import { useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { Diamond } from 'lucide-react';
import type { Milestone } from '../../shared/types';
import { patch } from '../lib/api';
import { useApp } from '../lib/context';
import { dateAt, dayNumber } from '../lib/gantt';
import { shortDate } from '../lib/model';
import { Modal } from './ui';
import { DateField } from './DateField';

/** Height of one milestone lane; keep in sync with gantt.css. */
const LANE = 24;

export default function GanttMilestones({
  milestones,
  origin,
  cell,
  count,
  viewport,
  onHeight,
}: {
  milestones: Milestone[];
  origin: number;
  cell: number;
  count: number;
  viewport: RefObject<HTMLDivElement | null>;
  onHeight: (height: number) => void;
}) {
  const { refresh, toast } = useApp();
  const [editing, setEditing] = useState<Milestone | null>(null);
  const [listing, setListing] = useState(false);
  const [draft, setDraft] = useState({ title: '', dueDate: '', completed: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{ id: string; dueDate: string } | null>(null);
  const drag = useRef<{
    milestone: Milestone;
    x: number;
    scroll: number;
    days: number;
    moved: boolean;
  } | null>(null);
  const suppress = useRef(false);
  const ends: number[] = [];
  const markers = milestones
    .map((m) => (preview?.id === m.id ? { ...m, dueDate: preview.dueDate } : m))
    .filter(
      (m) => m.dueDate && dayNumber(m.dueDate) >= origin && dayNumber(m.dueDate) < origin + count,
    )
    .sort((a, b) => a.dueDate!.localeCompare(b.dueDate!) || a.id.localeCompare(b.id))
    .map((m) => {
      const x = (dayNumber(m.dueDate!) - origin + 0.5) * cell;
      let lane = ends.findIndex((end) => end < x - 12);
      if (lane < 0) lane = ends.length;
      ends[lane] = x + Math.min(196, m.title.length * 6.5 + 56);
      return { milestone: m, x, lane };
    })
    // Keep DOM order stable while dragging past another marker.
    .sort((a, b) => a.milestone.id.localeCompare(b.milestone.id));
  const height = Math.max(LANE + 12, ends.length * LANE + 12);
  useLayoutEffect(() => {
    onHeight(height);
  }, [height, onHeight]);
  function edit(m: Milestone) {
    setError('');
    setListing(false);
    setEditing(m);
    setDraft({ title: m.title, dueDate: m.dueDate || '', completed: m.completed });
  }
  async function save(
    m: Milestone,
    changes: Partial<Pick<Milestone, 'title' | 'dueDate' | 'completed'>>,
  ) {
    setBusy(true);
    setError('');
    try {
      await patch(`/milestones/${m.id}`, { ...changes, expectedRevision: m.revision ?? 0 });
      await refresh();
      setEditing(null);
      toast('Milestone updated');
    } catch (e) {
      setError((e as Error).message);
      toast((e as Error).message, 'error');
      await refresh().catch(() => {});
    } finally {
      setBusy(false);
      setPreview(null);
    }
  }
  function begin(e: PointerEvent<HTMLButtonElement>, m: Milestone) {
    if (busy || e.button !== 0) return;
    drag.current = {
      milestone: m,
      x: e.clientX,
      scroll: viewport.current?.scrollLeft || 0,
      days: 0,
      moved: false,
    };
    suppress.current = false;
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    if (!active) return;
    const distance = e.clientX - active.x + (viewport.current?.scrollLeft || 0) - active.scroll;
    if (Math.abs(distance) > 5) {
      active.moved = true;
      suppress.current = true;
    }
    active.days = Math.round(distance / cell);
    if (active.moved)
      setPreview({
        id: active.milestone.id,
        dueDate: dateAt(dayNumber(active.milestone.dueDate!) + active.days),
      });
  }
  function finish() {
    const active = drag.current;
    drag.current = null;
    if (active?.moved && active.days)
      void save(active.milestone, {
        dueDate: dateAt(dayNumber(active.milestone.dueDate!) + active.days),
      });
    else setPreview(null);
  }
  return (
    <>
      <div className="gantt-pair gantt-milestones" style={{ height }}>
        <button
          className="gantt-label gantt-milestones-manage"
          onClick={() => setListing(true)}
          aria-label="Manage milestones"
        >
          <Diamond size={14} className="gantt-group-icon" />
          <strong>Milestones</strong>
          <small>{milestones.length}</small>
        </button>
        <div className="gantt-track">
          {markers.map(({ milestone: m, x, lane }) => (
            <button
              key={m.id}
              disabled={busy}
              className={`gantt-milestone ${m.completed ? 'is-complete' : ''} ${preview?.id === m.id ? 'is-dragging' : ''}`}
              style={{ left: x, top: 6 + lane * LANE }}
              aria-label={`Milestone ${m.title}, ${shortDate(m.dueDate)}${m.completed ? ', completed' : ''}`}
              title={`${m.title} · ${shortDate(m.dueDate)}\nDrag to move · Click to edit`}
              onPointerDown={(e) => begin(e, m)}
              onPointerMove={move}
              onPointerUp={finish}
              onPointerCancel={() => {
                drag.current = null;
                suppress.current = true;
                setPreview(null);
              }}
              onClick={() => {
                if (!suppress.current) edit(m);
                suppress.current = false;
              }}
            >
              <i className="gantt-milestone-diamond" aria-hidden="true" />
              <span className="gantt-milestone-label">
                {m.title}
                {preview?.id === m.id ? (
                  <small>{shortDate(m.dueDate)}</small>
                ) : (
                  // A milestone with no items has no progress to show.
                  !!m.progress?.total && (
                    <small>
                      {m.progress.done}/{m.progress.total}
                    </small>
                  )
                )}
              </span>
            </button>
          ))}
          {!markers.length && (
            <button className="gantt-schedule-button" onClick={() => setListing(true)}>
              View {milestones.length} milestones
            </button>
          )}
        </div>
      </div>
      {listing && (
        <Modal
          title="Project milestones"
          className="gantt-milestones-dialog"
          onClose={() => setListing(false)}
        >
          <MilestoneList milestones={milestones} onEdit={edit} />
        </Modal>
      )}
      {editing && (
        <Modal
          title="Edit milestone"
          onClose={() => {
            if (!busy) setEditing(null);
          }}
        >
          <MilestoneItems milestone={editing} />
          <form
            className="gantt-schedule-form"
            onSubmit={(e) => {
              e.preventDefault();
              void save(editing, {
                title: draft.title.trim(),
                dueDate: draft.dueDate || null,
                completed: draft.completed,
              });
            }}
          >
            <div className="gantt-form-body">
              <label className="field">
                Milestone name
                <input
                  className="input"
                  value={draft.title}
                  required
                  maxLength={240}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                />
              </label>
              <div className="gantt-date-fields">
                <div className="field">
                  <span>Milestone date</span>
                  <DateField
                    variant="field"
                    aria-label="Milestone date"
                    placeholder="No date"
                    value={draft.dueDate}
                    onChange={(value) => setDraft({ ...draft, dueDate: value })}
                  />
                </div>
                <label className="check-field gantt-milestone-completed">
                  <input
                    type="checkbox"
                    checked={draft.completed}
                    onChange={(e) => setDraft({ ...draft, completed: e.target.checked })}
                  />
                  Completed
                </label>
              </div>
              {error && (
                <p role="alert" className="form-error">
                  {error} Close and reopen this milestone to load its latest version.
                </p>
              )}
            </div>
            <div className="modal-footer gantt-schedule-actions">
              <button
                type="button"
                className="button ghost lg"
                disabled={busy}
                onClick={() => setDraft({ ...draft, dueDate: '' })}
              >
                Clear date
              </button>
              <button
                type="button"
                className="button lg"
                disabled={busy}
                onClick={() => setEditing(null)}
              >
                Cancel
              </button>
              <button className="button primary lg" disabled={busy || !draft.title.trim()}>
                {busy ? 'Saving…' : 'Save milestone'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
