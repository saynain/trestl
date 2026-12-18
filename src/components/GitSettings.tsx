import { useEffect, useState, type FormEvent } from 'react';
import { api, post, remove } from '../lib/api';
import { GitBranch, Plus } from 'lucide-react';
import { useApp } from '../lib/context';
import { Select } from './Select';
import { GitHubIcon } from './ui';

export interface GitConnection {
  id: string;
  name: string;
  provider: 'github' | 'gitea' | 'gitlab';
  baseUrl: string;
  authType?: 'token' | 'oauth' | 'github-app' | 'github-installation';
  githubAccount?: string;
  reconnectRequired?: boolean;
  shared?: boolean;
}
export default function GitSettings({
  onChange,
}: {
  onChange?: (connections: GitConnection[]) => void;
}) {
  const { data, toast } = useApp();
  const admin = data.user.role === 'admin';
  const [connections, setConnections] = useState<GitConnection[]>([]);
  const [provider, setProvider] = useState('gitea');
  const [editing, setEditing] = useState<GitConnection | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState('');
  async function load() {
    const result = await api<GitConnection[]>('/git/connections');
    setConnections(result);
    onChange?.(result);
  }
  useEffect(() => {
    void load().catch((e) => setError(e.message));
  }, []);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      if (editing && editing !== 'new') {
        await api(`/git/connections/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify({ name: values.get('name'), token: values.get('token') }),
        });
      } else if (provider === 'github-installation') {
        await post('/admin/github-installation', {
          name: values.get('name'),
          appId: values.get('appId'),
          installationId: values.get('installationId'),
          privateKey: values.get('privateKey'),
        });
      } else {
        await post('/git/connections', {
          provider,
          name: values.get('name'),
          baseUrl: values.get('baseUrl'),
          token: values.get('token'),
          shared: true,
        });
      }
      setEditing(null);
      await load();
      toast('Git connection saved');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function disconnect(id: string) {
    setBusy(true);
    setError('');
    try {
      await remove(`/git/connections/${id}`);
      setConfirmDelete('');
      await load();
      toast('Connection removed');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="settings-section">
      <div className="settings-section-header">
        <div>
          <h2>Git connections</h2>
          <p title="Everyone can use the repositories allowed by these credentials. Choose repository access with that shared audience in mind. Credentials stay on the server.">
            Add a shared service account here, or connect a personal account from project Resources.
          </p>
        </div>
        {admin && connections.length > 0 && !editing && (
          <button
            className="button"
            disabled={busy}
            onClick={() => {
              setEditing('new');
              setError('');
            }}
          >
            <Plus size={15} />
            Add connection
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="settings-error">
          {error}
        </p>
      )}
      {editing && (
        <form
          className="settings-form"
          onSubmit={save}
          key={editing === 'new' ? provider : editing.id}
        >
          {editing === 'new' && (
            <label className="field">
              Provider
              <Select
                className="select"
                searchable={false}
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
              >
                <option value="gitea">Gitea</option>
                <option value="gitlab">GitLab · access token</option>
                <option value="github-installation">GitHub App · organization</option>
                <option value="github">GitHub · access token</option>
              </Select>
            </label>
          )}
          <label className="field">
            Connection name
            <input
              className="input"
              name="name"
              required
              maxLength={100}
              defaultValue={editing === 'new' ? '' : editing.name}
              placeholder="Team repositories"
            />
          </label>
          {editing === 'new' && provider === 'github-installation' ? (
            <>
              <p className="settings-helper">
                Register a GitHub App with Metadata read access and Issues access (read and write
                for two-way sync), then install it on your organization. Select all repositories or
                specific repositories on GitHub. Enter the App ID, installation ID, and generated
                private key below.
              </p>
              <div className="settings-form-grid">
                <label className="field">
                  App ID
                  <input className="input" name="appId" required pattern="[0-9]+" />
                </label>
                <label className="field">
                  Installation ID
                  <input className="input" name="installationId" required pattern="[0-9]+" />
                </label>
              </div>
              <label className="field">
                Private key (PEM)
                <textarea
                  className="input"
                  name="privateKey"
                  required
                  rows={5}
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <p className="settings-helper">
                The connection is verified with GitHub before it is saved. Repository access
                continues to follow the installation settings on GitHub.
              </p>
            </>
          ) : (
            <>
              {editing === 'new' && (
                <label className="field">
                  {provider === 'gitea'
                    ? 'Gitea server URL'
                    : provider === 'gitlab'
                      ? 'GitLab server URL'
                      : 'GitHub API URL'}
                  <input
                    className="input"
                    type="url"
                    name="baseUrl"
                    required
                    key={provider}
                    defaultValue={
                      provider === 'github'
                        ? 'https://api.github.com'
                        : provider === 'gitlab'
                          ? 'https://gitlab.com'
                          : ''
                    }
                    placeholder="https://git.example.com"
                  />
                </label>
              )}
              <label className="field">
                {editing === 'new' ? 'Access token' : 'Replacement access token'}
                <input
                  className="input"
                  name="token"
                  type="password"
                  autoComplete="off"
                  required
                  maxLength={4096}
                />
              </label>
              <p className="settings-helper">
                Grant read access for imports and issue write access for two-way sync. Choose
                repositories appropriate for everyone in the workspace.
              </p>
            </>
          )}
          <div className="settings-form-actions">
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => {
                setEditing(null);
                setError('');
              }}
            >
              Cancel
            </button>
            <button className="button primary" disabled={busy}>
              {busy ? 'Saving…' : 'Save connection'}
            </button>
          </div>
        </form>
      )}
      {!connections.length && !editing && (
        <div className="settings-list">
          <div className="settings-empty-row">
            <span>
              {admin ? 'No Git connections' : 'An administrator can add a shared Git connection.'}
            </span>
            {admin && (
              <button
                className="button sm"
                disabled={busy}
                onClick={() => {
                  setEditing('new');
                  setError('');
                }}
              >
                <Plus size={14} />
                Add connection
              </button>
            )}
          </div>
        </div>
      )}
      {connections.length > 0 && (
        <div className="settings-list">
          {connections.map((c) => (
            <div className="settings-list-entry" key={c.id}>
              <div className="settings-list-row">
                <span className="settings-list-icon" aria-hidden="true">
                  {c.provider === 'github' ? <GitHubIcon size={16} /> : <GitBranch size={16} />}
                </span>
                <div className="settings-list-main">
                  <strong>{c.name}</strong>
                  <span>
                    {c.authType === 'github-installation' ? 'GitHub App installation' : c.baseUrl}
                  </span>
                </div>
                <span className="settings-list-meta">
                  {c.shared ? 'Shared with workspace' : 'Personal connection'}
                </span>
                {(admin || !c.shared) && (
                  <div className="settings-list-actions">
                    {(!c.authType || c.authType === 'token') && (
                      <button className="button sm" disabled={busy} onClick={() => setEditing(c)}>
                        Update token
                      </button>
                    )}
                    <button
                      className="button sm ghost"
                      disabled={busy}
                      onClick={() => setConfirmDelete(c.id)}
                    >
                      Disconnect
                    </button>
                  </div>
                )}
              </div>
              {confirmDelete === c.id && (
                <div className="settings-confirm" role="group" aria-label="Confirm disconnect">
                  <span>
                    Disconnect {c.name}? Repository imports will stop. Existing work and links will
                    remain.
                  </span>
                  <button className="button sm" onClick={() => setConfirmDelete('')}>
                    Cancel
                  </button>
                  <button
                    className="button sm danger solid"
                    disabled={busy}
                    onClick={() => void disconnect(c.id)}
                  >
                    Disconnect connection
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
