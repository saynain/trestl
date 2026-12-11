import { useEffect, useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { api, post } from '../lib/api';
import { cliLoginCode, normalizeCliCode } from '../lib/cli-login';
import { Brand, Modal } from './ui';
import './auth.css';
import './oauth-consent.css';

type Pending = { code: string; name: string; scope: 'read' | 'write'; expiresAt: string };

/** The approval itself, shared by the browser page and the desktop window's dialog. */
function Approval({
  code,
  typed = false,
  email,
  onApproved,
  exit,
}: {
  code: string;
  /** The person typed the code (desktop): no need to ask them to compare it. */
  typed?: boolean;
  email: string;
  onApproved?: () => void;
  /** The buttons: stacked links on the browser page, a button row in the dialog. */
  exit: (approved: boolean, approve: ((className: string) => ReactNode) | null) => ReactNode;
}) {
  const [pending, setPending] = useState<Pending>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [approved, setApproved] = useState(false);
  useEffect(() => {
    if (!cliLoginCode.test(code)) {
      setError('Invalid sign-in code. Start again from your terminal.');
      return;
    }
    let current = true;
    api<Pending>(`/auth/cli/${code}`)
      .then((value) => {
        if (current) setPending(value);
      })
      .catch((e: Error) => {
        if (current) setError(e.message);
      });
    return () => {
      current = false;
    };
  }, [code]);
  async function approve() {
    setBusy(true);
    setError('');
    try {
      await post('/auth/cli/approve', { code });
      setApproved(true);
      onApproved?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (approved)
    return (
      <>
        <p>
          Return to your terminal to finish signing in. You can revoke this token in Account
          settings → API tokens.
        </p>
        {exit(true, null)}
      </>
    );
  return (
    <>
      <p>
        Signed in as <strong>{email}</strong>.
      </p>
      {pending ? (
        <>
          {!typed && (
            <>
              <p>Check that this code matches the one in your terminal:</p>
              <p className="auth-code">
                <strong>{pending.code}</strong>
              </p>
            </>
          )}
          <p>
            <strong>{pending.name}</strong> is requesting{' '}
            {pending.scope === 'read'
              ? 'read-only access to your accessible work.'
              : 'permission to read and change your accessible work.'}{' '}
            The program asking chose this name itself; Trestl has not checked it.
          </p>
          <p>
            Only approve a sign-in you started. This access stays active until you revoke the token
            or your account is disabled.
          </p>
        </>
      ) : (
        !error && <p>Checking your sign-in request…</p>
      )}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {exit(
        false,
        pending
          ? (className) => (
              <button className={className} disabled={busy} onClick={() => void approve()}>
                {busy ? 'Approving…' : 'Approve CLI access'}
              </button>
            )
          : null,
      )}
    </>
  );
}

/** Browser flow: the CLI opened /cli-login?code=… in a signed-in browser. */
export default function CliLoginApproval({ email }: { email: string }) {
  const code = new URLSearchParams(window.location.search).get('code') ?? '';
  const [approved, setApproved] = useState(false);
  return (
    <div className="auth-page">
      <main className="auth-card" aria-labelledby="cli-login-title">
        <div className="auth-brand">
          <Brand small />
        </div>
        <h1 id="cli-login-title">
          {approved && <Check className="auth-title-icon" size={18} aria-hidden="true" />}
          {approved ? 'CLI approved' : 'Connect your terminal'}
        </h1>
        <Approval
          code={code}
          email={email}
          onApproved={() => setApproved(true)}
          exit={(done, approve) => (
            <>
              {approve?.('button primary auth-submit')}
              <a className={`button ${done ? 'primary ' : ''}auth-submit`} href="/">
                {done ? 'Open Trestl' : 'Cancel'}
              </a>
            </>
          )}
        />
      </main>
    </div>
  );
}

/**
 * Trestl Desktop: a program on this computer asked to sign in (the `trestl:cli-login` event,
 * see App.tsx). The window is not told which request: the person types the code their
 * terminal shows, so a request they did not start cannot be approved with one click.
 */
export function CliLoginDialog({ email, onClose }: { email: string; onClose: () => void }) {
  const [typed, setTyped] = useState('');
  const [code, setCode] = useState('');
  const [approved, setApproved] = useState(false);
  const normalized = normalizeCliCode(typed);
  return (
    <Modal title={approved ? 'CLI approved' : 'Connect your terminal'} onClose={onClose}>
      {code ? (
        <div className="simple-form cli-login-dialog">
          <Approval
            key={code}
            code={code}
            typed
            email={email}
            onApproved={() => setApproved(true)}
            exit={(done, approve) => (
              <div className="form-actions">
                <button
                  type="button"
                  className={`button${done ? ' primary' : ''}`}
                  onClick={done ? onClose : () => setCode('')}
                >
                  {done ? 'Done' : 'Back'}
                </button>
                {approve?.('button primary')}
              </div>
            )}
          />
        </div>
      ) : (
        <form
          className="simple-form cli-login-dialog"
          onSubmit={(event) => {
            event.preventDefault();
            if (cliLoginCode.test(normalized)) setCode(normalized);
          }}
        >
          <p>A program on this computer asked to sign in to Trestl as you.</p>
          <p>
            If you started <code>trestl login --desktop</code>, type the code your terminal shows.
            Otherwise, cancel.
          </p>
          <label className="field">
            Code from your terminal
            <input
              className="auth-code"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              autoFocus
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={12}
              placeholder="ABCD-EFGH"
              aria-describedby="cli-login-code-hint"
            />
          </label>
          <p id="cli-login-code-hint" className="settings-helper">
            Eight letters and digits, as in ABCD-EFGH.
          </p>
          <div className="form-actions">
            <button type="button" className="button" onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="button primary"
              disabled={!cliLoginCode.test(normalized)}
            >
              Continue
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
