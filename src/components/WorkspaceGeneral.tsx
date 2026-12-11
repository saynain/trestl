import { useState, type FormEvent } from 'react';
import { patch } from '../lib/api';
import { useApp } from '../lib/context';

export default function WorkspaceGeneral() {
  const { data, refresh, toast } = useApp();
  const workspace = data.workspace;
  const canRename = data.user.role === 'admin';
  const [name, setName] = useState(workspace?.name ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function rename(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await patch('/workspaces/current', { name: name.trim() });
      await refresh();
      toast('Installation renamed');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not rename workspace');
    } finally {
      setBusy(false);
    }
  }
  const role =
    workspace?.ownerId === data.user.id
      ? 'Owner'
      : data.user.role === 'admin'
        ? 'Administrator'
        : 'Member';
  return (
    <>
      <header className="settings-page-header">
        <div>
          <h1>General</h1>
          <p>The name and details shared with your team.</p>
        </div>
      </header>
      <section className="settings-section">
        <div className="settings-rows">
          {canRename ? (
            <form className="settings-row" onSubmit={rename}>
              <label className="settings-row-label" htmlFor="settings-installation-name">
                <strong>Installation name</strong>
                <span>Changing this name updates it for everyone.</span>
              </label>
              <div className="settings-row-control">
                <input
                  id="settings-installation-name"
                  className="input"
                  value={name}
                  required
                  maxLength={80}
                  disabled={busy}
                  onChange={(e) => setName(e.target.value)}
                />
                <button
                  className="button lg primary"
                  disabled={busy || !name.trim() || name.trim() === workspace?.name}
                >
                  {busy ? 'Saving…' : 'Save name'}
                </button>
              </div>
            </form>
          ) : (
            <div className="settings-row">
              <div className="settings-row-label">
                <strong>Installation name</strong>
                <span>An administrator can change this name.</span>
              </div>
              <span className="settings-row-value">{workspace?.name}</span>
            </div>
          )}
          <div className="settings-row">
            <div className="settings-row-label">
              <strong>Your role</strong>
            </div>
            <span className="settings-row-value">{role}</span>
          </div>
          <div className="settings-row">
            <div className="settings-row-label">
              <strong>Members</strong>
            </div>
            <a className="settings-row-value settings-link" href="#/settings?tab=people">
              {data.users.length} {data.users.length === 1 ? 'member' : 'members'}
            </a>
          </div>
        </div>
        {error && (
          <p className="settings-error" role="alert">
            {error}
          </p>
        )}
      </section>
    </>
  );
}
