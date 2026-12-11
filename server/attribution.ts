/**
 * Which app or personal API token a request acts through, so the changes it makes can say
 * "Ada Admin via Claude Code". The `/api` guard records it for the request's user object
 * (a fresh object per request); the code that writes activity, items and notifications
 * copies it onto what it writes. Never a token or a hash: only a name and a short ID.
 */
import type { User, Via } from '../shared/types.ts';
import type { Bearer } from './bearer.ts';

const through = new WeakMap<User, Via>();

/** What a resolved bearer token says about the connection, or undefined for none. */
export function viaOf(bearer: Bearer | null): Via | undefined {
  if (!bearer?.name) return undefined;
  if (bearer.kind === 'oauth' && bearer.grantId)
    return { kind: 'app', name: bearer.name, connectionId: bearer.grantId.slice(0, 8) };
  if (bearer.kind === 'api') return { kind: 'token', name: bearer.name };
  return undefined;
}

/** Remember that this request's user acts through `via`. */
export function actsThrough(user: User, via: Via | undefined) {
  if (via) through.set(user, via);
}

/** The app or token this request's user acts through, or undefined in the web app. */
export const viaFor = (user: User) => through.get(user);

/** `{ via }` when the user acts through an app or token, else nothing, to spread into a record. */
export const viaFields = (user: User): { via?: Via } => {
  const via = viaFor(user);
  return via ? { via } : {};
};
