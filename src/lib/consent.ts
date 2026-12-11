/**
 * Decisions behind the OAuth consent page (`src/components/OAuthConsent.tsx`), kept apart
 * from React so they can be tested.
 */

/** Where the app returns: a web address, a loopback address, or an app on this computer. */
export type RedirectKind = 'web' | 'loopback' | 'app';

/** The client part of `GET /api/v1/oauth/authorize-request`. */
export type ConsentClient = {
  id: string;
  name: string;
  uri?: string | null;
  redirectHost: string;
  redirectKind: RedirectKind;
  /** `registered`: dynamic registration, anyone can choose the name. `metadata`: an HTTPS document. */
  kind: 'registered' | 'metadata';
  /** Every address the app registered returns to this computer (loopback or an app scheme). */
  localOnly: boolean;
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
  const target = typeof body?.redirectTo === 'string' ? destination(body.redirectTo) : null;
  const returnTo = target && { url: target.url, host: target.host };
  return { kind: 'invalid', message, ...(returnTo ? { returnTo } : {}) };
}

/** Short app schemes the server accepts besides reverse-domain ones (server/oauth/clients.ts). */
const namedAppSchemes = ['cursor', 'vscode', 'vscode-insiders'];

/**
 * An address the server built for returning to the app, checked again before the page
 * follows it: https, http (the server allows it only on loopback), or an app scheme in the
 * form the server accepts. Anything else, such as `javascript:` or `data:`, is never followed.
 */
export function destination(
  value: string,
): { url: string; host: string; kind: RedirectKind } | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol === 'https:') return { url: url.href, host: url.host, kind: 'web' };
  if (url.protocol === 'http:')
    return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      ? { url: url.href, host: url.hostname, kind: 'loopback' }
      : { url: url.href, host: url.host, kind: 'web' };
  const scheme = url.protocol.slice(0, -1);
  if (
    !/^[a-z][a-z0-9+.-]{0,62}$/.test(scheme) ||
    !(scheme.includes('.') || namedAppSchemes.includes(scheme)) ||
    !url.href.startsWith(`${scheme}:/`) ||
    !/^[\x21-\x7E]+$/.test(url.href) ||
    url.username ||
    url.password ||
    url.hash
  )
    return null;
  return {
    url: url.href,
    host: url.host ? `${url.protocol}//${url.host}` : url.protocol,
    kind: 'app',
  };
}

/** Notes shown under the request. Every name an app supplies is shown as its claim. */
export function consentNotes(client: ConsentClient) {
  return {
    /** A self-registered app chose its own name; nothing checked it. */
    unverifiedName: client.kind === 'registered',
    /** Any app that returns only to this computer, however it identified itself. */
    localApp: client.localOnly,
  };
}

/** The sentence that says how long a connection lasts. */
export function connectionLength(days: number) {
  return `This connection lasts ${days === 1 ? '1 day' : `${days} days`}. After that, the app asks you to sign in again.`;
}

/**
 * What the page says once it has sent the browser back to the app. A web address replaces
 * the page; a loopback app answers on this computer and may leave the tab open; an app
 * scheme makes the browser ask to open the app and leaves the page where it is.
 */
export function sentMessage(kind: RedirectKind | null, host: string, appName: string) {
  if (kind === 'app') return `If your browser asks, open ${appName}. Then you can close this tab.`;
  return host ? `Returning you to ${host}…` : 'Returning you to the app…';
}
