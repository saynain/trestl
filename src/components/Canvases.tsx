import { Component, lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowDownUp, Pencil, PencilRuler, Plus, Search, Trash2, Upload } from 'lucide-react';
import type { CanvasCollection, CanvasSummary, Project, ProjectCanvas } from '../../shared/types';
import { api, post } from '../lib/api';
import { navigate } from '../lib/model';
import { useApp } from '../lib/context';
import { EmptyState, Modal } from './ui';
import { Select } from './Select';
import CanvasCard from './CanvasCard';
import CanvasCollectionDialog from './CanvasCollectionDialog';
import { organizeCanvases, type CanvasSort } from '../lib/canvas-organization';
import './canvases.css';
import { importCanvas, readCanvasImport } from '../lib/canvas-import';

const CanvasEditor = lazy(() => import('./CanvasEditor'));
class EditorBoundary extends Component<
  { children: ReactNode; onClose: () => void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed)
      return (
        <div className="canvas-notice" role="alert">
          <span>The canvas editor could not open. Reload the page to try again.</span>
          <button className="button" onClick={() => window.location.reload()}>
            Reload page
          </button>
          <button className="button" onClick={this.props.onClose}>
            All canvases
          </button>
        </div>
      );
    return this.props.children;
  }
}

export default function Canvases({
  project,
  canvasId,
  mapRoute,
}: {
  project: Project;
  canvasId?: string;
  mapRoute?: string;
}) {
  const { data, refresh } = useApp();
  const [canvases, setCanvases] = useState<CanvasSummary[]>([]);
  const [collections, setCollections] = useState<CanvasCollection[]>([]);
  const [collectionFilter, setCollectionFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<CanvasSort>('updated');
  const [collectionDialog, setCollectionDialog] = useState<'create' | 'rename' | 'delete'>();
  const [newCollectionId, setNewCollectionId] = useState('');
  const [canvas, setCanvas] = useState<ProjectCanvas>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [mindMap, setMindMap] = useState(false);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');
  const importInput = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const base = `/projects/${project.id}/canvases`;
  const open = (id?: string) => navigate('project', project.id, id ? `canvases/${id}` : 'canvases');
  useEffect(() => {
    setCollectionFilter('all');
    setQuery('');
    setCollectionDialog(undefined);
  }, [project.id]);
  const selectedCollection = collections.find((item) => item.id === collectionFilter);
  const visibleCanvases = organizeCanvases(canvases, collectionFilter, query, sort);
  const beginCreate = () => {
    setError('');
    setTitle('');
    setNewCollectionId(selectedCollection?.id || '');
    setMindMap(false);
    setCreating(true);
  };
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setCanvas(undefined);
    const load = async () => {
      try {
        if (canvasId) {
          const result = await api<ProjectCanvas>(`${base}/${encodeURIComponent(canvasId)}`);
          if (active) setCanvas(result);
        } else {
          const [result, groups] = await Promise.all([
            api<{ data: CanvasSummary[] }>(base),
            api<{ data: CanvasCollection[] }>(`/projects/${project.id}/canvas-collections`),
          ]);
          if (active) {
            setCanvases(result.data);
            setCollections(groups.data);
            setCollectionFilter((current) =>
              current === 'all' ||
              current === 'unsorted' ||
              groups.data.some((c) => c.id === current)
                ? current
                : 'unsorted',
            );
          }
        }
        if (active) void refresh();
      } catch (e) {
        if (active) setError((e as Error).message);
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [base, canvasId, retry, refresh]);
  if (loading)
    return (
      <div className="canvas-loading" role="status">
        Loading canvases…
      </div>
    );
  if (canvas)
    return (
      <EditorBoundary key={canvas.id} onClose={() => open()}>
        <Suspense
          fallback={
            <div className="canvas-loading" role="status">
              Opening canvas editor…
            </div>
          }
        >
          <CanvasEditor
            key={canvas.id}
            canvas={canvas}
            mapRoute={mapRoute}
            project={project}
            onClose={() => open()}
            onOpen={open}
            onReload={() => setRetry((n) => n + 1)}
          />
        </Suspense>
      </EditorBoundary>
    );
  return (
    <section className="canvases-page">
      <h2 className="sr-only">Canvases</h2>
      <input
        ref={importInput}
        type="file"
        hidden
        accept=".excalidraw,application/vnd.excalidraw+json"
        aria-label="Import .excalidraw file"
        onChange={async (event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file || importing) return;
          setImporting(true);
          setError('');
          try {
            const document = await readCanvasImport(file);
            const result = await importCanvas(base, file, document, selectedCollection?.id);
            open(result.id);
          } catch (e) {
            setError(`Import failed: ${(e as Error).message}`);
          } finally {
            setImporting(false);
          }
        }}
      />
      <div className="canvas-toolbar">
        <div className="canvas-collection-filters">
          <div className="segmented" role="group" aria-label="Filter by collection">
            {[
              { id: 'all', name: 'All canvases' },
              { id: 'unsorted', name: 'Unsorted' },
              ...collections,
            ].map((group) => {
              const count =
                group.id === 'all'
                  ? canvases.length
                  : canvases.filter((c) => (c.collectionId || 'unsorted') === group.id).length;
              return (
                <button
                  key={group.id}
                  type="button"
                  aria-pressed={collectionFilter === group.id}
                  onClick={() => setCollectionFilter(group.id)}
                >
                  {group.name}
                  <span className={count ? undefined : 'is-zero'}>{count}</span>
                </button>
              );
            })}
          </div>
          <button
            className="icon-button"
            aria-label="New collection"
            title="New collection"
            onClick={() => setCollectionDialog('create')}
          >
            <Plus size={16} />
          </button>
        </div>
        {selectedCollection && (
          <div className="canvas-collection-actions">
            <button
              className="icon-button"
              aria-label="Rename collection"
              title="Rename collection"
              onClick={() => setCollectionDialog('rename')}
            >
              <Pencil size={15} />
            </button>
            <button
              className="icon-button"
              aria-label="Remove collection"
              title="Remove collection"
              onClick={() => setCollectionDialog('delete')}
            >
              <Trash2 size={15} />
            </button>
          </div>
        )}
        <label className="canvas-overview-search">
          <Search size={14} />
          <input
            type="search"
            aria-label="Search canvases"
            placeholder="Search canvases…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="canvas-toolbar-actions">
          <Select
            className="toolbar"
            icon={<ArrowDownUp size={15} />}
            aria-label="Sort canvases"
            title="Sort canvases"
            value={sort}
            onChange={(event) => setSort(event.target.value as CanvasSort)}
          >
            <option value="updated">Recently edited</option>
            <option value="newest">Newest first</option>
            <option value="alphabetical">Alphabetical</option>
          </Select>
          <button
            className="button ghost"
            disabled={importing}
            title="Import an .excalidraw file"
            onClick={() => importInput.current?.click()}
          >
            <Upload size={15} />
            <span>{importing ? 'Importing…' : 'Import'}</span>
          </button>
          <button
            className="button primary"
            aria-label="New canvas"
            onClick={beginCreate}
            disabled={importing}
          >
            <Plus size={15} />
            <span>New canvas</span>
          </button>
        </div>
      </div>
      {error && (
        <div className="canvas-notice" role="alert">
          {error}
          <button className="button" onClick={() => setRetry((n) => n + 1)}>
            Try again
          </button>
          {canvasId && (
            <button className="button" onClick={() => open()}>
              All canvases
            </button>
          )}
        </div>
      )}
      {!error && !canvases.length && (
        <EmptyState
          icon={<PencilRuler size={28} />}
          title="No canvases yet"
          description="Diagrams, workflows and sketches for this project."
          action={
            <button className="button" onClick={beginCreate}>
              <Plus size={15} />
              New canvas
            </button>
          }
        />
      )}
      {!error && canvases.length > 0 && visibleCanvases.length === 0 && (
        <EmptyState
          icon={<PencilRuler size={28} />}
          title={query.trim() ? 'No matching canvases' : 'This collection is empty'}
          description={
            query.trim()
              ? 'Try a different name or collection.'
              : 'Create a canvas here, or move one from its card menu.'
          }
          action={
            query.trim() ? (
              <button className="button" onClick={() => setQuery('')}>
                Clear search
              </button>
            ) : (
              <button className="button" onClick={beginCreate}>
                New canvas
              </button>
            )
          }
        />
      )}
      <div className="canvas-grid">
        {visibleCanvases.map((item) => (
          <CanvasCard
            key={item.id}
            item={item}
            collections={collections}
            onOpen={() => open(item.id)}
            onChange={() => setRetry((n) => n + 1)}
          />
        ))}
      </div>
      {collectionDialog && (
        <CanvasCollectionDialog
          projectId={project.id}
          collection={collectionDialog === 'create' ? undefined : selectedCollection}
          deleting={collectionDialog === 'delete'}
          onClose={() => {
            setCollectionDialog(undefined);
            setRetry((n) => n + 1);
          }}
          onDone={(id) => {
            setCollectionDialog(undefined);
            setCollectionFilter(id);
            setRetry((n) => n + 1);
          }}
        />
      )}
      {creating && (
        <Modal
          title="New canvas"
          onClose={() => {
            if (!busy) setCreating(false);
          }}
        >
          <form
            className="canvas-create"
            onSubmit={async (event) => {
              event.preventDefault();
              if (busy) return;
              setBusy(true);
              setError('');
              try {
                const result = await post<ProjectCanvas>(base, {
                  title: title.trim(),
                  ...(mindMap ? { defaultView: 'map' } : {}),
                  collectionId: newCollectionId || null,
                });
                setCreating(false);
                open(result.id);
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {data.canvasLinks && (
              <div className="segmented" role="group" aria-label="Start in">
                <button type="button" aria-pressed={!mindMap} onClick={() => setMindMap(false)}>
                  Drawing
                </button>
                <button type="button" aria-pressed={mindMap} onClick={() => setMindMap(true)}>
                  Mind map
                </button>
              </div>
            )}
            <label className="field">
              Canvas name
              <input
                autoFocus
                className="input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={mindMap ? 'Launch plan' : 'System architecture'}
                maxLength={240}
                required
              />
            </label>
            <label className="field">
              Collection
              <Select
                className="input"
                aria-label="Collection"
                value={newCollectionId}
                onChange={(event) => setNewCollectionId(event.target.value)}
              >
                <option value="">Unsorted</option>
                {collections.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
              </Select>
            </label>
            <p className="canvas-create-note">
              Saved in {project.name}. Access follows this project.
            </p>
            {error && <p role="alert">{error}</p>}
            <div className="canvas-form-actions">
              <button
                type="button"
                className="button"
                onClick={() => setCreating(false)}
                disabled={busy}
              >
                Cancel
              </button>
              <button className="button primary" disabled={busy || !title.trim()}>
                {busy ? 'Creating…' : 'Create canvas'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}
