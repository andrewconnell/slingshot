import type { Deps } from './deps.ts';
import { retryDelayMs } from './http.ts';
import { metaRefreshUrl } from './meta-refresh.ts';
import { VERSION } from './version.ts';

export const VERIFY_USER_AGENT = `SlingshotVerifyBot/${VERSION} (+https://github.com/andrewconnell/slingshot)`;
export const VERIFY_TIMEOUT_MS = 15000;
export const PROBE_ATTEMPTS = 4;
export const PAGE_LIMIT_BYTES = 512 * 1024;
export const RATE_LIMITED = 'rate limited';
export const UNRECOGNIZED_PAGE = '200 page without a redirect';

/**
 * What one request answered: a status and Location, or why it failed.
 * With `metaRefresh` the location comes from a page's meta refresh.
 */
export type Observed =
  | { status: number; location: string | null; metaRefresh?: true }
  | { error: string };

/** Why a request or the read of its body failed, without its details. */
export function requestFailure(error: unknown): 'timed out' | 'request failed' {
  const timedOut =
    error instanceof DOMException &&
    (error.name === 'TimeoutError' || error.name === 'AbortError');
  return timedOut ? 'timed out' : 'request failed';
}

/**
 * One GET without following redirects. A failure is an answer too
 * (`{ error }`); the error's cause is dropped because it can carry
 * request details.
 */
export async function probeRequest(
  deps: Deps,
  url: string,
  headers: Record<string, string> = {},
): Promise<Response | { error: 'timed out' | 'request failed' }> {
  try {
    return await deps.fetch(url, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'user-agent': VERIFY_USER_AGENT, ...headers },
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    });
  } catch (error) {
    return { error: requestFailure(error) };
  }
}

/** Closes a body nobody reads; one that will not close is no problem. */
export async function discardBody(res: Response): Promise<void> {
  await res.body?.cancel().catch(() => undefined);
}

/** The body as text, cut at `PAGE_LIMIT_BYTES`. */
async function readPage(res: Response): Promise<string> {
  if (res.body === null) return '';
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let left = PAGE_LIMIT_BYTES;
  while (left > 0) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    text += decoder.decode(value.subarray(0, left), { stream: true });
    left -= value.length;
  }
  // not awaited, a cancel can wait on a tee
  void reader.cancel().catch(() => undefined);
  return text;
}

/** Where a 200 page sends the visitor; any other 200 is an error. */
async function observePage(res: Response): Promise<Observed> {
  const type = res.headers.get('content-type') ?? '';
  if (!/^\s*text\/html\s*(?:;|$)/i.test(type)) {
    void discardBody(res);
    return { error: UNRECOGNIZED_PAGE };
  }
  let page: string;
  try {
    page = await readPage(res);
  } catch (error) {
    return { error: requestFailure(error) };
  }
  const location = metaRefreshUrl(page);
  return location === null
    ? { error: UNRECOGNIZED_PAGE }
    : { status: res.status, location, metaRefresh: true };
}

/**
 * The status and Location of one GET, so one dead slug never stops
 * a run. A 429 is retried, then reported as an error. `readRefresh`
 * is for short.io, which answers with a page that redirects by meta
 * refresh when a tracking integration is on.
 */
export async function probeUrl(
  deps: Deps,
  url: string,
  options: { headers?: Record<string, string>; readRefresh?: boolean } = {},
): Promise<Observed> {
  for (let attempt = 1; attempt <= PROBE_ATTEMPTS; attempt += 1) {
    const res = await probeRequest(deps, url, options.headers);
    if (!(res instanceof Response)) return res;
    if (res.status !== 429) {
      if (res.status === 200 && options.readRefresh === true) {
        return observePage(res);
      }
      const observed = {
        status: res.status,
        location: res.headers.get('location'),
      };
      // the answer is in; a body that will not close does not undo it
      await discardBody(res);
      return observed;
    }
    // not awaited, a cancel can wait on a tee
    void discardBody(res);
    if (attempt < PROBE_ATTEMPTS) {
      const retryAfter = res.headers.get('retry-after');
      const delay = retryDelayMs(429, attempt, retryAfter, deps.now());
      // minutes can pass, and a silent run looks like a hung one
      deps.err(
        `${new URL(url).host} answered 429; waiting ${Math.ceil(delay / 1000)} s.`,
      );
      await deps.sleep(delay);
    }
  }
  return { error: RATE_LIMITED };
}
