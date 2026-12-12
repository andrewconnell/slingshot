import { AuthorizationError, CimdFetchError } from '@cloudflare/workers-oauth-provider';

// Every value that did not come from this file goes through here before
// it reaches a page: client names, hosts, scopes, identity keys.
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

// No script, no framing, no caching, no referrer: the pages carry
// handles and identity keys.
export const PAGE_HEADERS: Readonly<Record<string, string>> = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
};

const STYLE = `body{font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;line-height:1.5}
.warn{background:#fff4ce;padding:.5rem .75rem}
button{font:inherit;padding:.4rem .8rem;margin:0 .5rem .5rem 0}`;

// A whole page. The title is escaped here; `bodyHtml` is trusted HTML
// the caller built with escapeHtml. PAGE_HEADERS win over `extra`.
export function htmlPage(
  title: string,
  bodyHtml: string,
  status: number,
  extra?: Headers,
): Response {
  const headers = new Headers(extra);
  for (const [name, value] of Object.entries(PAGE_HEADERS)) {
    headers.set(name, value);
  }
  const safeTitle = escapeHtml(title);
  const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${safeTitle}</title>
<style>${STYLE}</style>
<main>
<h1>${safeTitle}</h1>
${bodyHtml}
</main>
</html>
`;
  return new Response(html, { status, headers });
}

// The library's authorization errors, answered the way its docs say: a
// redirect only when the library built one (the client and its redirect
// URI are validated), otherwise a local page. Anything else is null and
// the caller lets it become a 500.
export function authorizeErrorResponse(error: unknown, headers?: Headers): Response | null {
  if (error instanceof AuthorizationError) {
    if (error.redirectTo !== undefined) {
      const redirect = new Headers(headers);
      redirect.set('Location', error.redirectTo);
      redirect.set('Cache-Control', 'no-store');
      return new Response(null, { status: 302, headers: redirect });
    }
    return htmlPage(
      'Sign-in failed',
      `<p>${escapeHtml(error.description)} Start signing in again from your app.</p>`,
      400,
      headers,
    );
  }
  if (error instanceof CimdFetchError) {
    return htmlPage('Sign-in failed', '<p>This app could not be verified.</p>', 400, headers);
  }
  return null;
}
