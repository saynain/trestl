import { useEffect, useState } from 'react';
import { ExternalLink, RefreshCw } from 'lucide-react';
import type { ServerVersion } from '../../shared/server-version';
import { api } from '../lib/api';
import { fullDateTime, shortDateTime } from '../lib/model';

const labels: Record<ServerVersion['status'], string> = {
  'up-to-date': 'Up to date',
  'update-available': 'Update available',
  unreleased: 'Development or unreleased build',
  unknown: 'Update status unknown',
};
const date = (value: string | null) => shortDateTime(value) || 'Not available';

export default function ServerVersionSettings() {
  const [version, setVersion] = useState<ServerVersion | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    api<ServerVersion>('/admin/version')
      .then((result) => {
        if (active) setVersion(result);
      })
      .catch(() => {
        if (active) setError('Could not load the server version. Try again.');
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, []);
  async function refresh() {
    setBusy(true);
    setError('');
    try {
      setVersion(await api<ServerVersion>('/admin/version?refresh=true'));
    } catch {
      setError('Could not refresh the server version. Try again.');
    } finally {
      setBusy(false);
    }
  }
  const rows: [string, string, boolean?][] = version
    ? [
        ['Running version', version.running.version],
        ['Build', version.running.buildId ?? 'Not available', true],
        ['Commit', version.running.commit ?? 'Not available', true],
        ['Built', date(version.running.builtAt)],
      ]
    : [];
  return (
    <>
      <header className="settings-page-header">
        <div>
          <h1>Server version</h1>
          <p>The running version and the latest stable release.</p>
        </div>
        <button
          className="button"
          disabled={busy}
          title="Checks GitHub Releases. Results are cached for 15 minutes; manual checks refresh at most once per minute. Updates are installed by your administrator."
          onClick={() => void refresh()}
        >
          <RefreshCw size={15} aria-hidden="true" className={busy ? 'settings-spin' : ''} />
          {busy ? 'Checking…' : 'Check for updates'}
        </button>
      </header>
      <section className="settings-section" aria-busy={busy}>
        {version && (
          <>
            <dl className="settings-rows">
              {rows.map(([label, value, mono]) => (
                <div className="settings-row" key={label}>
                  <dt className="settings-row-label">
                    <strong>{label}</strong>
                  </dt>
                  <dd className={`settings-row-value ${mono ? 'settings-mono' : ''}`}>{value}</dd>
                </div>
              ))}
              <div className="settings-row">
                <dt className="settings-row-label">
                  <strong>Latest stable version</strong>
                </dt>
                <dd className="settings-row-value settings-version-latest">
                  {version.latest ? (
                    <>
                      {version.latest.version}
                      <a
                        className="settings-link"
                        href={version.latest.url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Release notes <ExternalLink size={12} aria-hidden="true" />
                      </a>
                    </>
                  ) : (
                    'Unavailable'
                  )}
                </dd>
              </div>
              <div className="settings-row">
                <dt className="settings-row-label">
                  <strong>Status</strong>
                </dt>
                <dd
                  className={`settings-row-value settings-status ${version.status}`}
                  role="status"
                  title={
                    version.status === 'unreleased'
                      ? 'This build is newer than the latest stable release or is not identified as an official release build.'
                      : undefined
                  }
                >
                  {labels[version.status]}
                </dd>
              </div>
              <div className="settings-row">
                <dt className="settings-row-label">
                  <strong>Last checked</strong>
                </dt>
                <dd className="settings-row-value" title={fullDateTime(version.checkedAt)}>
                  {date(version.checkedAt)}
                </dd>
              </div>
            </dl>
            {version.message && (
              <p className="settings-helper" role="status">
                {version.message}
              </p>
            )}
          </>
        )}
        {error && (
          <p className="settings-error" role="alert">
            {error}
          </p>
        )}
      </section>
    </>
  );
}
