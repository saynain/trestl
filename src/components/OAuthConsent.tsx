import { useEffect, useRef, useState } from 'react';
import { CornerDownLeft, Eye, LoaderCircle, PencilLine, TriangleAlert } from 'lucide-react';
import { post } from '../lib/api';
import {
  connectionLength,
  consentNotes,
  destination,
  requestOutcome,
  sentMessage,
  type ConsentClient,
  type RedirectKind,
} from '../lib/consent';
import { Logo } from './ui';
import './auth.css';
import './oauth-consent.css';

/** `GET /api/v1/oauth/authorize-request`. */
type AuthorizeRequest = {
  client: ConsentClient;
  scopes: string[];
  resource?: string;
  user: { name: string; email: string };
  installationName: string;
  /** Days from approval until the app must sign in again (`OAUTH_CONNECTION_DAYS`). */
  connectionDays?: number;
};

type State =
  | { kind: 'loading' }
  | { kind: 'invalid'; message: string; returnTo?: { url: string; host: string } }
  | { kind: 'ready'; request: AuthorizeRequest }
  | {
      kind: 'sent';
      approved: boolean;
      host: string;
      target: RedirectKind | null;
      appName: string;
      closeHint: boolean;
    };

const hostOf = (value: string) => {
  try {
    return new URL(value).host;
  } catch {
    return '';
  }
};

/**
 * The OAuth consent screen at `/oauth/authorize`: a person decides whether an app gets access to
 * their work. The server validates the request; this page never redirects anywhere the server did
 * not return, never loads the client's logo and never follows its address. It leaves for the
 * app only after a click: Approve, Deny, or "Return to <host>" after an error.
 */
export default function OAuthConsent({ onSignOut }: { onSignOut: () => void }) {
  const query = window.location.search.replace(/^\?/, '');
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [allowWrite, setAllowWrite] = useState(true);
  const [busy, setBusy] = useState<'approve' | 'deny' | ''>('');
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    let current = true;
    fetch(`/api/v1/oauth/authorize-request?${query}`, { credentials: 'same-origin' })
      .then(async (response) => {
        const body = await response.json().catch(() => ({}));
        if (!current) return;
        const outcome = requestOutcome(response.status, body);
        if (outcome.kind === 'signIn') {
          window.location.reload();
          return;
        }
        if (outcome.kind === 'ready') {
          setState({ kind: 'ready', request: body as AuthorizeRequest });
          setAllowWrite((body as AuthorizeRequest).scopes?.includes('write') ?? false);
          return;
        }
        // An error the app should hear about waits for a click (see requestOutcome).
        setState(outcome);
      })
      .catch(() => {
        if (current) setState({ kind: 'invalid', message: 'Could not reach Trestl. Try again.' });
      });
    return () => {
      current = false;
    };
  }, [query]);
  // Screen readers and keyboards start at the question being asked.
  useEffect(() => {
    heading.current?.focus();
  }, [state.kind]);
  function leave(redirectTo: string, approved: boolean, appName: string) {
    // Follow only the kinds of address the server accepts; never javascript: or data:.
    const target = destination(redirectTo);
    if (!target) {
      setError('Trestl returned an address it cannot open. Start again from the app.');
      setBusy('');
      return;
    }
    setState({
      kind: 'sent',
      approved,
      host: target.host,
      target: target.kind,
      appName,
      closeHint: false,
    });
    window.location.assign(target.url);
    // A local app answers on this computer and may leave this tab open.
    if (target.kind === 'loopback')
      window.setTimeout(
        () => setState((value) => (value.kind === 'sent' ? { ...value, closeHint: true } : value)),
        1500,
      );
  }
  async function decide(decision: 'approve' | 'deny', request: AuthorizeRequest) {
    setBusy(decision);
    setError('');
    try {
      const result = await post<{ redirectTo: string }>('/oauth/authorize-request', {
        query,
        decision,
        scope: request.scopes.includes('write') && allowWrite ? 'write' : 'read',
      });
      leave(result.redirectTo, decision === 'approve', request.client.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong. Try again.');
      setBusy('');
    }
  }
  if (state.kind === 'loading')
    return (
      <div className="auth-page">
        <main className="auth-card consent-card" aria-busy="true">
          <p className="consent-loading">
            <LoaderCircle size={15} className="spin" aria-hidden="true" />
            Checking the request…
          </p>
        </main>
      </div>
    );
  if (state.kind === 'invalid')
    return (
      <div className="auth-page">
        <main className="auth-card consent-card" aria-labelledby="consent-title">
          <ConsentTiles />
          <h1 id="consent-title" ref={heading} tabIndex={-1}>
            This connection request can’t be used
          </h1>
          <p>{state.message}</p>
          {state.returnTo ? (
            <>
              <p>The app can show what went wrong if you go back to it.</p>
              <a className="button primary auth-submit" href={state.returnTo.url} rel="noreferrer">
                Return to {state.returnTo.host}
              </a>
              <a className="button auth-submit" href="/">
                Open Trestl
              </a>
            </>
          ) : (
            <>
              <p>Start again from the app that sent you here.</p>
              <a className="button auth-submit" href="/">
                Open Trestl
              </a>
            </>
          )}
        </main>
      </div>
    );
  if (state.kind === 'sent')
    return (
      <div className="auth-page">
        <main className="auth-card consent-card" aria-labelledby="consent-title">
          <ConsentTiles />
          <h1 id="consent-title" ref={heading} tabIndex={-1}>
            {state.approved ? 'Access approved' : 'Access denied'}
          </h1>
          <p role="status">
            {state.closeHint
              ? 'You can close this tab.'
              : sentMessage(state.target, state.host, state.appName)}
          </p>
        </main>
      </div>
    );
  const { request } = state;
  const { client } = request;
  const canWrite = request.scopes.includes('write');
  const identifiedBy = client.kind === 'metadata' ? hostOf(client.id) : '';
  const notes = consentNotes(client);
  return (
    <div className="auth-page">
      <main className="auth-card consent-card" aria-labelledby="consent-title">
        <ConsentTiles initial={client.name} />
        <h1 id="consent-title" ref={heading} tabIndex={-1}>
          <span>
            <strong>{client.name}</strong> wants to connect to {request.installationName}
          </span>
        </h1>
        {(identifiedBy || client.uri || notes.unverifiedName) && (
          <p className="consent-client">
            {notes.unverifiedName && <>Name supplied by the app, not verified</>}
            {identifiedBy && <>Identified by {identifiedBy}</>}
            {(identifiedBy || notes.unverifiedName) && client.uri && (
              <span aria-hidden="true"> · </span>
            )}
            {client.uri && <span className="consent-uri">{client.uri}</span>}
          </p>
        )}
        <p className="consent-user">
          Signed in as <strong>{request.user.name}</strong> ({request.user.email}).{' '}
          <button type="button" className="consent-link" onClick={onSignOut}>
            Not you? Sign out
          </button>
        </p>
        <section className="consent-access" aria-labelledby="consent-access-title">
          <h2 id="consent-access-title">It will be able to</h2>
          <ul>
            <li>
              <Eye size={16} aria-hidden="true" />
              <span>See your projects, work items and comments</span>
            </li>
            {canWrite && (
              <li className={allowWrite ? '' : 'is-off'}>
                <PencilLine size={16} aria-hidden="true" />
                <label htmlFor="consent-write">Create and change work items and comments</label>
                <button
                  id="consent-write"
                  type="button"
                  role="switch"
                  className="consent-switch"
                  aria-checked={allowWrite}
                  onClick={() => setAllowWrite((value) => !value)}
                >
                  <span className="sr-only">{allowWrite ? 'Allowed' : 'Not allowed'}</span>
                </button>
              </li>
            )}
          </ul>
          <p className="consent-scope-summary">
            {canWrite && allowWrite
              ? 'It acts as you, with your permissions.'
              : 'Read only. It acts as you, but cannot change anything.'}
          </p>
        </section>
        <p className="consent-return">
          <CornerDownLeft size={15} aria-hidden="true" />
          {client.redirectKind === 'app' ? (
            <span>
              After you approve, your browser asks to open the app that handles{' '}
              <strong>{client.redirectHost}</strong> links on this computer.
            </span>
          ) : (
            <span>
              After you approve, you return to <strong>{client.redirectHost}</strong>.
            </span>
          )}
        </p>
        {notes.localApp && (
          <div className="consent-warning" role="note">
            <TriangleAlert size={15} aria-hidden="true" />
            <p>
              This app runs on your computer. Approve only if you started this from {client.name}{' '}
              yourself.
            </p>
          </div>
        )}
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        <div className="consent-actions">
          <button
            type="button"
            className="button"
            disabled={!!busy}
            onClick={() => void decide('deny', request)}
          >
            {busy === 'deny' && <LoaderCircle size={15} className="spin" aria-hidden="true" />}
            Deny
          </button>
          <button
            type="button"
            className="button primary"
            disabled={!!busy}
            onClick={() => void decide('approve', request)}
          >
            {busy === 'approve' && <LoaderCircle size={15} className="spin" aria-hidden="true" />}
            Approve
          </button>
        </div>
        <p className="auth-note">
          {request.connectionDays ? `${connectionLength(request.connectionDays)} ` : ''}You can
          disconnect it at any time from Connect in Trestl.
        </p>
      </main>
    </div>
  );
}

function ConsentTiles({ initial }: { initial?: string }) {
  const letter = initial?.trim().charAt(0).toUpperCase();
  return (
    <div className="consent-tiles" aria-hidden="true">
      {letter && (
        <>
          <span className="consent-tile is-client">{letter}</span>
          <span className="consent-tiles-link" />
        </>
      )}
      <span className="consent-tile">
        <Logo small />
      </span>
    </div>
  );
}
