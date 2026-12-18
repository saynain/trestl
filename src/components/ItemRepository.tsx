import { useEffect, useState } from 'react';
import { providerNames, type ProjectRepository, type SyncNotice } from '../../shared/git';
import type { WorkItem } from '../../shared/types';
import { api } from '../lib/api';
import { Select } from './Select';
import { useApp } from '../lib/context';
import './repositories.css';

type Act = (args: Record<string, string>) => void;
export function SyncChanges({
  item,
  act,
  reload,
}: {
  item: WorkItem;
  act: Act;
  reload: () => Promise<unknown>;
}) {
  const { refresh } = useApp();
  const [notices, setNotices] = useState<SyncNotice[]>([]);
  useEffect(() => {
    let canceled = false;
    let timer: number | undefined;
    let waiting = false;
    async function check() {
      try {
        const list = await api<SyncNotice[]>('/items/' + item.id + '/git');
        if (canceled) return;
        setNotices(list);
        if (waiting && !list.length) {
          await Promise.all([reload(), refresh()]);
          return;
        }
        waiting = !!list.length;
        if (waiting) timer = window.setTimeout(check, list.some((j) => !j.error) ? 2000 : 12000);
      } catch {
        if (!canceled && waiting) timer = window.setTimeout(check, 10000);
      }
    }
    void check();
    return () => {
      canceled = true;
      clearTimeout(timer);
    };
  }, [item, reload, refresh]);
  return (
    <>
      {notices.map((job) => (
        <section key={job.id} className="git-notice" role="status">
          <strong>
            {job.error
              ? 'Sync needs attention'
              : job.kind === 'comment'
                ? 'Sending reply'
                : 'Sync pending'}{' '}
            · {job.repository}
          </strong>
          {job.error && <p>{job.error}</p>}
          {job.body && <pre>{job.body}</pre>}
          {job.conflict &&
            Object.entries(job.conflict).map(([field, value]) => (
              <div key={field}>
                <b>Repository {field}</b>
                <pre>{String(value)}</pre>
              </div>
            ))}
          {job.canResolve && job.error && (
            <div className="git-actions">
              {job.conflict ? (
                <>
                  <button
                    className="button small"
                    onClick={() => act({ action: 'resolve', id: job.id, choice: 'remote' })}
                  >
                    Use repository version
                  </button>
                  <button
                    className="button small"
                    onClick={() => act({ action: 'resolve', id: job.id, choice: 'local' })}
                  >
                    Keep my changes
                  </button>
                </>
              ) : (
                <button
                  className="button small"
                  onClick={() => act({ action: 'resolve', id: job.id, choice: 'retry' })}
                >
                  Retry
                </button>
              )}
              {job.kind !== 'update' && (
                <button
                  className="button small"
                  onClick={() => act({ action: 'resolve', id: job.id, choice: 'cancel' })}
                >
                  Cancel sync
                </button>
              )}
            </div>
          )}
        </section>
      ))}
    </>
  );
}

export function PublishIssue({
  item,
  repositories,
  act,
  saving,
}: {
  item: WorkItem;
  repositories: ProjectRepository[];
  act: Act;
  saving: boolean;
}) {
  const { data } = useApp();
  const [choice, choose] = useState('');
  const writable = repositories.filter((r) => r.canWrite);
  const destination = writable.find((r) => r.id === choice);
  if (item.source) {
    if (item.creatorId !== data.user.id && data.user.role !== 'admin') return null;
    return (
      <details className="git-publish">
        <summary>Unlink issue…</summary>
        <p className="git-help">
          Keep both copies and stop syncing this issue. Pending changes will be canceled.
        </p>
        <button
          disabled={saving}
          className="button small"
          onClick={() => act({ action: 'unlink' })}
        >
          Unlink issue
        </button>
      </details>
    );
  }
  if (!writable.length || item.visibility === 'private' || item.externalUrl) return null;
  return (
    <details className="git-publish">
      <summary>Publish to repository…</summary>
      <Select
        aria-label="Publish destination"
        className="select"
        value={choice}
        onChange={(e) => choose(e.target.value)}
      >
        <option value="">Choose repository</option>
        {writable.map((r) => (
          <option key={r.id} value={r.id}>
            {providerNames[r.provider]} · {r.repository} · {r.host}
          </option>
        ))}
      </Select>
      {destination && (
        <>
          <p className="git-help">
            Share the title and description with everyone who can see {destination.repository}.
            Existing notes stay internal.
          </p>
          <button
            disabled={saving}
            className="button small"
            onClick={() => act({ action: 'publish', repositoryId: destination.id })}
          >
            Publish issue
          </button>
        </>
      )}
    </details>
  );
}
