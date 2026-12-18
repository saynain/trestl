import { useEffect, useState } from 'react';
import { GitBranch, Plus, RefreshCw, Settings2, LockKeyhole, Globe } from 'lucide-react';
import {
  initialPolicy,
  providerNames,
  type ProjectRepository,
  type Provider,
  type RepositoryOption,
  type RepositoryPolicy,
} from '../../shared/git';
import { api, post, patch, remove } from '../lib/api';
import { navigate, shortDateTime } from '../lib/model';
import { useRepositories } from '../lib/repositories';
import { useApp } from '../lib/context';
import { Modal } from './ui';
import { Select } from './Select';
import type { GitConnection } from './GitSettings';
import './repositories.css';

function Policy({
  value,
  change,
  single,
}: {
  value: RepositoryPolicy;
  change: (value: RepositoryPolicy) => void;
  single: boolean;
}) {
  function check(key: Exclude<keyof RepositoryPolicy, 'label'>, label: string) {
    return (
      <label className="git-check">
        <input
          type="checkbox"
          checked={value[key]}
          onChange={(e) => {
            if (key === 'twoWay' && !e.target.checked)
              change({
                ...value,
                twoWay: false,
                syncState: false,
                syncLabels: false,
                syncAssignees: false,
                defaultDestination: false,
              });
            else change({ ...value, [key]: e.target.checked });
          }}
        />
        {label}
      </label>
    );
  }
  return (
    <div className="git-policy">
      {check('twoWay', 'Allow two-way issue sync')}
      <p className="git-help">
        {value.twoWay
          ? 'Title and description edits sync both ways. Notes stay in Trestl unless you choose to reply on the repository.'
          : 'Imported issues follow the repository. All planning and discussion stay local.'}
      </p>
      {value.twoWay &&
        single &&
        check('defaultDestination', 'Default new tasks and bugs to this repository')}
      {value.twoWay && check('syncState', 'Sync completion and reopening both ways')}
      <details>
        <summary>Import filters and automation</summary>
        <label className="field">
          Only import issues with this label
          <input
            className="input"
            maxLength={100}
            placeholder="Any label"
            value={value.label}
            onChange={(e) => change({ ...value, label: e.target.value })}
          />
        </label>
        {check('includeClosed', 'Include closed issues in the import')}
        {value.twoWay && check('syncLabels', 'Sync labels both ways')}
        {value.twoWay && check('syncAssignees', 'Sync assignees with matching connected accounts')}
        {check('development', 'Link branches, commits and pull requests via webhooks')}
        {value.development && (
          <p className="git-help">
            A linked open pull request moves Todo or In progress work to In review.
          </p>
        )}
      </details>
    </div>
  );
}

function ConnectionDialog({
  projectId,
  rows,
  editing,
  returned,
  close,
  changed,
}: {
  projectId: string;
  rows: ProjectRepository[];
  editing?: ProjectRepository;
  returned?: string | null;
  close: () => void;
  changed: () => void;
}) {
  const { toast, data } = useApp();
  const admin = data.user.role === 'admin';
  const [policy, setPolicy] = useState(editing?.policy ?? { ...initialPolicy, twoWay: !editing });
  const [connections, setConnections] = useState<GitConnection[]>([]);
  const [id, setId] = useState('');
  const [providers, setProviders] = useState<Provider[]>([]);
  const [install, setInstall] = useState('');
  const [choices, setChoices] = useState<RepositoryOption[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(!editing);
  const [error, setError] = useState(
    returned === 'failed' ? 'Authorization failed. Try connecting again.' : '',
  );
  const [confirm, setConfirm] = useState(false);
  const [hook, setHook] = useState<{ path: string; secret: string }>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (editing) return;
    const controller = new AbortController(),
      opts = { signal: controller.signal };
    Promise.all([
      api<GitConnection[]>('/git/connections', opts),
      api<{ enabled: boolean; installUrl?: string }>('/git/github-app/status', opts),
      api<Provider[]>('/git/oauth', opts),
    ])
      .then(([list, github, other]) => {
        if (controller.signal.aborted) return;
        setConnections(list);
        setProviders(github.enabled && data.authMode !== 'proxy' ? ['github', ...other] : other);
        setInstall(github.installUrl ?? '');
        if (admin) setId(list.find((c) => c.id === returned)?.id ?? list[0]?.id ?? '');
        setLoading(false);
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setLoading(false);
          setError(e.message);
        }
      });
    return () => controller.abort();
  }, [editing, returned, admin, data.authMode]);
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    setLoading(true);
    setChoices([]);
    setFilter('');
    setSelected([]);
    api<RepositoryOption[]>('/git/connections/' + encodeURIComponent(id) + '/repositories', {
      signal: controller.signal,
    })
      .then((list) => {
        if (!controller.signal.aborted) setChoices(list);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [id, attempt]);
  const connection = connections.find((c) => c.id === id);
  const filtered = choices.filter((r) =>
    r.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (editing) {
      await patch('/integrations/' + editing.id, { ...policy, label: policy.label.trim() });
      changed();
      close();
      toast('Sync settings saved');
      return;
    }
    const linked: string[] = [];
    try {
      for (const repository of selected) {
        const created = await post<{ id: string }>('/integrations', {
          connectionId: id,
          projectId,
          name: repository.slice(0, 100),
          repository,
          policy: {
            ...policy,
            defaultDestination: policy.defaultDestination && selected.length === 1,
          },
        });
        linked.push(created.id);
        setSelected((current) => current.filter((v) => v !== repository));
      }
    } finally {
      if (linked.length) {
        changed();
        toast(linked.length === 1 ? 'Repository connected' : 'Repositories connected');
      }
    }
    close();
  }
  return (
    <Modal
      title={
        editing ? editing.repository : admin ? 'Connect repositories' : 'Connect a Git account'
      }
      onClose={() => {
        if (!busy) close();
      }}
      className="git-dialog"
    >
      <fieldset className="git-setup" disabled={busy}>
        {!editing && (
          <>
            {admin && connections.length > 0 && (
              <label className="field">
                Connection
                <Select
                  className="select"
                  value={id}
                  onChange={(e) => {
                    setError('');
                    setId(e.target.value);
                  }}
                >
                  {connections.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} · {c.shared ? 'Shared' : 'Personal'}
                    </option>
                  ))}
                </Select>
              </label>
            )}
            <div className="git-actions">
              {providers.map((provider) => (
                <button
                  key={provider}
                  className="button small"
                  onClick={() =>
                    void perform(async () => {
                      const url =
                        provider === 'github'
                          ? '/git/github-app/authorize'
                          : '/git/oauth/authorize';
                      const response = await post<{ authorizationUrl: string }>(
                        url,
                        provider === 'github' ? { projectId } : { projectId, provider },
                      );
                      location.assign(response.authorizationUrl);
                    })
                  }
                >
                  Connect {providerNames[provider]}
                </button>
              ))}
              {admin && (
                <button
                  className="text-button"
                  onClick={() => navigate('settings', undefined, 'integrations')}
                >
                  Manage connections
                </button>
              )}
            </div>
            {!loading && !connections.length && !providers.length && (
              <p className="git-help">
                An administrator can add a GitHub App or service token in Integrations, or configure
                browser sign-in on the server.
              </p>
            )}
            {!admin && (
              <p className="git-help">
                Connect your account to edit linked issues under your own identity. An administrator
                can connect repositories to this project.
              </p>
            )}
            {loading ? (
              <p role="status" className="git-help">
                Loading repositories…
              </p>
            ) : (
              connection && (
                <>
                  <div className="git-search">
                    <input
                      aria-label="Filter repositories"
                      className="input"
                      type="search"
                      placeholder="Find a repository…"
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                    />
                    <button
                      className="icon-button"
                      aria-label="Reload repositories"
                      onClick={() => {
                        setError('');
                        retry((n) => n + 1);
                      }}
                    >
                      <RefreshCw size={15} />
                    </button>
                  </div>
                  {connection.authType === 'github-app' && install && (
                    <a target="_blank" rel="noopener noreferrer" href={install}>
                      Choose repositories on GitHub ↗
                    </a>
                  )}
                  <div className="git-options">
                    {filtered.map((r) => {
                      const linked = rows.some(
                        (row) =>
                          row.host === new URL(connection.baseUrl).host &&
                          row.provider === connection.provider &&
                          row.repository.toLowerCase() === r.name.toLowerCase(),
                      );
                      return (
                        <label key={r.name} className="git-check">
                          <input
                            type="checkbox"
                            disabled={linked || r.archived}
                            checked={linked || selected.includes(r.name)}
                            onChange={(e) => {
                              setSelected(
                                e.target.checked
                                  ? [...selected, r.name]
                                  : selected.filter((name) => name !== r.name),
                              );
                              setPolicy({ ...policy, defaultDestination: false });
                            }}
                          />
                          {r.private ? <LockKeyhole size={14} /> : <Globe size={14} />}
                          <span>{r.name}</span>
                          <small>
                            {linked
                              ? 'Connected'
                              : r.archived
                                ? 'Archived'
                                : r.private
                                  ? 'Private'
                                  : 'Public'}
                          </small>
                        </label>
                      );
                    })}
                    {!filtered.length && (
                      <p className="git-help">
                        {choices.length
                          ? 'No matching repositories.'
                          : 'No repositories with issues available. Check repository access.'}
                      </p>
                    )}
                  </div>
                </>
              )
            )}
          </>
        )}
        {(editing || selected.length > 0) && (
          <>
            <Policy value={policy} change={setPolicy} single={!!editing || selected.length === 1} />
            <p className="git-help">
              Project members can read imported issues and comments.{' '}
              {policy.twoWay &&
                (connection?.shared
                  ? 'Members can publish through this shared connection.'
                  : 'Published work is visible to everyone with repository access.')}
            </p>
          </>
        )}
        {editing && (
          <div className="git-actions">
            {editing.policy && (
              <button
                className="text-button"
                onClick={() =>
                  void perform(async () =>
                    setHook(
                      hook ? undefined : await api('/integrations/' + editing.id + '/webhook'),
                    ),
                  )
                }
              >
                {hook ? 'Hide webhook' : 'Webhook setup'}
              </button>
            )}
            <button className="text-button" onClick={() => setConfirm(!confirm)}>
              {confirm ? 'Keep connected' : 'Disconnect…'}
            </button>
          </div>
        )}
        {hook && (
          <>
            <label className="field">
              Webhook URL
              <input
                className="input"
                readOnly
                value={location.origin + hook.path}
                onFocus={(e) => e.target.select()}
              />
            </label>
            <label className="field">
              Webhook secret
              <input
                className="input"
                readOnly
                type="password"
                value={hook.secret}
                onFocus={(e) => e.target.select()}
              />
            </label>
            <button
              className="button"
              onClick={() =>
                void perform(async () => {
                  await navigator.clipboard.writeText(hook.secret);
                  toast('Webhook secret copied');
                })
              }
            >
              Copy secret
            </button>
            <p className="git-help">
              Choose JSON and subscribe to issues and comments. Include pushes and pull requests for
              development links.
            </p>
          </>
        )}
        {confirm && editing && (
          <>
            <p>Imported work stays in Trestl. Unsent changes will be canceled.</p>
            <button
              className="button"
              onClick={() =>
                void perform(async () => {
                  await remove('/integrations/' + editing.id);
                  changed();
                  close();
                })
              }
            >
              Disconnect repository
            </button>
          </>
        )}
        {error && (
          <div role="alert" className="form-error">
            {error}
          </div>
        )}
      </fieldset>
      <footer className="modal-footer">
        <button className="button ghost" disabled={busy} onClick={close}>
          Cancel
        </button>
        {admin && (
          <button
            className="button primary"
            disabled={busy || confirm || (!editing && (!selected.length || loading))}
            onClick={() => void perform(save)}
          >
            {busy
              ? 'Saving…'
              : editing
                ? 'Save settings'
                : selected.length > 1
                  ? 'Connect ' + selected.length + ' repositories'
                  : 'Connect repository'}
          </button>
        )}
      </footer>
    </Modal>
  );
}
export function ProjectRepositories({ projectId }: { projectId: string }) {
  const { data, refresh, toast } = useApp();
  const { rows, error, reload } = useRepositories(projectId);
  const admin = data.user.role === 'admin';
  const [returned] = useState(() => new URLSearchParams(location.hash.split('?')[1]).get('git'));
  const [dialog, setDialog] = useState<ProjectRepository | 'new' | null>(returned ? 'new' : null);
  const [busy, setBusy] = useState('');
  useEffect(() => {
    if (returned) history.replaceState(null, '', location.hash.split('&git=')[0]);
  }, [returned]);
  const waiting = rows.some(
    (r) => (!r.lastSyncedAt && !r.lastError) || (r.pending && !r.lastError),
  );
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      reload();
      void refresh().catch(() => {});
    }, 4000);
    return () => clearInterval(timer);
  }, [waiting, reload, refresh]);
  async function sync(row: ProjectRepository) {
    setBusy(row.id);
    try {
      const result = await post<{ imported: number; updated: number }>(
        '/integrations/' + row.id + '/sync',
        {},
      );
      await refresh();
      toast(result.imported + ' imported · ' + result.updated + ' updated');
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy('');
      reload();
    }
  }
  if (!admin && !rows.length && !returned) return null;
  return (
    <section className="git-repos" aria-label="Project repositories">
      <div className="resources-toolbar">
        <h2>
          Repositories {rows.length > 0 && <span className="count-badge">{rows.length}</span>}
        </h2>
        <button className="button" onClick={() => setDialog('new')}>
          <Plus size={15} />
          {admin ? 'Connect repository' : 'Connect my account'}
        </button>
      </div>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {rows.map((row) => (
        <div className="git-repo" key={row.id}>
          <GitBranch size={16} />
          <div>
            <strong>{row.repository}</strong>
            <p className="git-help">
              {providerNames[row.provider]} · {row.host} ·{' '}
              {row.policy?.twoWay ? 'Two-way' : 'Inbound only'}
              {row.policy?.defaultDestination ? ' · Default destination' : ''} ·{' '}
              {row.lastSyncedAt
                ? 'Synced ' + shortDateTime(row.lastSyncedAt)
                : 'Awaiting first sync'}
              {row.pending ? ' · ' + row.pending + ' pending' : ''}
            </p>
            {row.lastError && <div className="form-error">{row.lastError}</div>}
          </div>
          {admin && (
            <>
              <button
                className="icon-button"
                disabled={!!busy}
                title="Sync now"
                aria-label={'Sync ' + row.repository}
                onClick={() => void sync(row)}
              >
                <RefreshCw className={busy === row.id ? 'spin' : ''} size={15} />
              </button>
              <button
                className="icon-button"
                title="Sync settings"
                aria-label={'Configure ' + row.repository}
                onClick={() => setDialog(row)}
              >
                <Settings2 size={16} />
              </button>
            </>
          )}
        </div>
      ))}
      {dialog && (
        <ConnectionDialog
          projectId={projectId}
          editing={dialog === 'new' ? undefined : dialog}
          rows={rows}
          returned={returned}
          close={() => setDialog(null)}
          changed={reload}
        />
      )}
    </section>
  );
}
