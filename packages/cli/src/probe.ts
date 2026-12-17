import type { Deps } from './deps.ts';
import { VERSION } from './version.ts';

export const VERIFY_USER_AGENT = `SlingshotVerifyBot/${VERSION} (+https://github.com/andrewconnell/slingshot)`;
export const VERIFY_TIMEOUT_MS = 15000;

/** What one request answered: a status and Location, or why it failed. */
export type Observed =
  | { status: number; location: string | null }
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

/**
 * The status and Location of one GET, so one dead slug never stops
 * a run.
 */
export async function probeUrl(
  deps: Deps,
  url: string,
  headers: Record<string, string> = {},
): Promise<Observed> {
  const res = await probeRequest(deps, url, headers);
  if (!(res instanceof Response)) return res;
  const observed = { status: res.status, location: res.headers.get('location') };
  // the answer is in; a body that will not close does not undo it
  await discardBody(res);
  return observed;
}
