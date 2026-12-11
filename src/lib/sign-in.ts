/**
 * Where "Continue to sign in" starts Google or OIDC sign-in, so the browser comes back to
 * the page that asked for it: the CLI sign-in approval or the OAuth consent screen.
 * The server accepts `return_to` only for `/oauth/authorize?…` (`consentReturn`).
 */
export function providerStartUrl(pathname: string, search: string) {
  const start = '/api/v1/auth/provider/start';
  if (pathname === '/cli-login')
    return `${start}?cli_code=${encodeURIComponent(new URLSearchParams(search).get('code') ?? '')}`;
  if (pathname === '/oauth/authorize' && search.length > 1)
    return `${start}?return_to=${encodeURIComponent(pathname + search)}`;
  return start;
}

/**
 * The consent page address to come back to, or null. The sign-in page sends it as a form
 * POST to the start address rather than in the query: encoded once more, a long consent
 * address could pass the 16 KB limit on request headers.
 */
export function providerReturnTo(pathname: string, search: string) {
  return pathname === '/oauth/authorize' && search.length > 1 ? pathname + search : null;
}
