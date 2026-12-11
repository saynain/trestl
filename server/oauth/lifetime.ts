/**
 * How long a connection (an OAuth grant) lasts. Kept free of imports so `server/db.ts` can
 * use it when it gives existing connections an end.
 */

export const defaultConnectionDays = 30;

/**
 * `OAUTH_CONNECTION_DAYS`: whole days from approval until the app must sign in again,
 * 1 to 365, default 30. A wrong value stops the server at start-up rather than being
 * replaced by a guess.
 */
export function connectionDays(value = process.env.OAUTH_CONNECTION_DAYS): number {
  if (value === undefined || value.trim() === '') return defaultConnectionDays;
  const days = Number(value.trim());
  if (!/^\d+$/.test(value.trim()) || days < 1 || days > 365)
    throw new Error(
      `OAUTH_CONNECTION_DAYS must be a whole number of days from 1 to 365 (it is "${value}").`,
    );
  return days;
}

export const connectionLifetimeMs = (days = connectionDays()) => days * 86400_000;
