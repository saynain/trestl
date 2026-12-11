/**
 * Decisions behind the OAuth consent page (`src/components/OAuthConsent.tsx`), kept apart
 * from React so they can be tested.
 */

/** The client part of `GET /api/v1/oauth/authorize-request`. */
export type ConsentClient = {
  id: string;
  name: string;
  uri?: string | null;
  redirectHost: string;
  /** `registered`: dynamic registration, anyone can choose the name. `metadata`: an HTTPS document. */
  kind: 'registered' | 'metadata';
  loopbackOnly: boolean;
};

/**
 * What the page does with the first answer from the server. It never navigates by itself:
 * an error the app should hear about becomes a "Return to <host>" button, because anyone
 * can register an app with any https return address (a click-free redirect from the
 * Trestl origin would be an open redirect).
 */
export type RequestOutcome =
  | { kind: 'ready' }
  | { kind: 'signIn' }
  | { kind: 'invalid'; message: string; returnTo?: { url: string; host: string } };

export function requestOutcome(status: number, body: any): RequestOutcome {
  if (status === 401) return { kind: 'signIn' };
  if (status >= 200 && status < 300) return { kind: 'ready' };
  const message =
    status === 404
      ? 'This Trestl server does not accept app connections.'
      : (typeof body?.message === 'string' && body.message) ||
        (typeof body?.error_description === 'string' && body.error_description) ||
        (typeof body?.error === 'string' && body.error) ||
        'The request is not valid.';
  const returnTo = returnTarget(body?.redirectTo);
  return { kind: 'invalid', message, ...(returnTo ? { returnTo } : {}) };
}

/** An address the server built for returning to the app, with the host to name on the button. */
function returnTarget(value: unknown) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return { url: url.href, host: url.host };
  } catch {
    return null;
  }
}

/** Notes shown under the request. Every name an app supplies is shown as its claim. */
export function consentNotes(client: ConsentClient) {
  return {
    /** A self-registered app chose its own name; nothing checked it. */
    unverifiedName: client.kind === 'registered',
    /** Any app that returns only to this computer, however it identified itself. */
    localApp: client.loopbackOnly,
  };
}
