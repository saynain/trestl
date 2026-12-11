/**
 * How a change made through an app or a personal API token is named wherever its author is
 * shown: "Ada Admin via Claude Code". Changes made in the web app carry no `via`.
 */
import type { Via } from './types.ts';

/** "via Claude Code", or an empty string for a change made in the web app. */
export const viaText = (via: Via | undefined) => (via ? `via ${via.name}` : '');

/** A tooltip that tells an app connection from a token: "Claude Code, connection 1a2b3c4d". */
export const viaTitle = (via: Via) =>
  via.kind === 'app'
    ? `${via.name}, connection ${via.connectionId}`
    : `${via.name}, a personal API token`;

/** The author with the app or token: "Ada Admin via Claude Code (1a2b3c4d)". */
export const authorVia = (author: string, via: Via | undefined) =>
  !via
    ? author
    : via.kind === 'app'
      ? `${author} via ${via.name} (${via.connectionId})`
      : `${author} via ${via.name} (personal API token)`;
