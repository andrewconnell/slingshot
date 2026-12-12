import type { Deps } from './deps.ts';

export const REQUEST_TIMEOUT_MS = 30000;

const MIN_RETRY_AFTER_MS = 1000;
const MAX_RETRY_AFTER_MS = 600000;

/** A failed HTTP exchange; `status` is 0 when no response arrived. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: string | null = null,
  ) {
    super(message);
  }
}

/** A host that kept answering 429 (or 403 where that means a limit). */
export class RateLimitedError extends Error {
  constructor(
    readonly host: string,
    readonly status: 403 | 429,
    readonly attempts: number,
  ) {
    super(
      `${host} kept answering ${status} after ${attempts} attempts. Wait, then run the same command again to resume.`,
    );
  }
}

export interface RetryPolicy {
  maxAttempts: number;
  retryOn403: boolean;
}

function retryAfterMs(value: string, now: Date): number | null {
  const trimmed = value.trim();
  let ms: number;
  if (/^\d+$/.test(trimmed)) {
    ms = Number(trimmed) * 1000;
  } else {
    const at = Date.parse(trimmed);
    if (Number.isNaN(at)) return null;
    ms = at - now.getTime();
  }
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, ms));
}

/**
 * How long to wait before the next attempt. A usable `retry-after`
 * wins (clamped to 1 s to 600 s); otherwise exponential backoff.
 */
export function retryDelayMs(
  kind: 429 | 403 | 'server',
  attempt: number,
  retryAfter: string | null,
  now: Date,
): number {
  if (retryAfter !== null) {
    const given = retryAfterMs(retryAfter, now);
    if (given !== null) return given;
  }
  const exponent = 2 ** (attempt - 1);
  return kind === 'server'
    ? Math.min(60000, 2000 * exponent)
    : Math.min(600000, 30000 * exponent);
}

/** Keeps requests at least `intervalMs` apart; the first never waits. */
export class Pacer {
  private last: number | null = null;

  constructor(
    private readonly intervalMs: number,
    private readonly deps: Pick<Deps, 'sleep' | 'now'>,
  ) {}

  async wait(): Promise<void> {
    if (this.last !== null) {
      const elapsed = this.deps.now().getTime() - this.last;
      if (elapsed < this.intervalMs) {
        await this.deps.sleep(this.intervalMs - elapsed);
      }
    }
    this.last = this.deps.now().getTime();
  }
}

const SERVER_STATUSES = new Set([500, 502, 503, 504]);

function hostOf(url: string): string {
  return new URL(url).host;
}

/**
 * Sends a request, retrying 429, 5xx (500, 502, 503, 504), network
 * failures and timeouts, and 403 when the policy says it means a rate
 * limit. Returns the first response that is not retryable. Errors name
 * the host only, never the query string or a header.
 */
export async function sendWithRetry(
  deps: Deps,
  url: string,
  init: RequestInit,
  policy: RetryPolicy,
  pacer?: Pacer,
): Promise<Response> {
  const host = hostOf(url);
  let failure: 'network' | number = 'network';
  for (let attempt = 1; attempt <= policy.maxAttempts; attempt += 1) {
    await pacer?.wait();
    let delay: number;
    try {
      const res = await deps.fetch(url, {
        ...init,
        signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const limited =
        res.status === 429 || (res.status === 403 && policy.retryOn403);
      if (!limited && !SERVER_STATUSES.has(res.status)) return res;
      failure = res.status;
      delay = retryDelayMs(
        limited ? (res.status as 429 | 403) : 'server',
        attempt,
        res.headers.get('retry-after'),
        deps.now(),
      );
      // free the connection; not awaited, a cancel can wait on a tee
      void res.body?.cancel().catch(() => undefined);
    } catch {
      failure = 'network';
      delay = retryDelayMs('server', attempt, null, deps.now());
    }
    if (attempt < policy.maxAttempts) await deps.sleep(delay);
  }
  // 403 is only ever recorded when the policy treats it as a limit
  if (failure === 429 || failure === 403) {
    throw new RateLimitedError(host, failure, policy.maxAttempts);
  }
  if (failure === 'network') {
    throw new HttpError(0, `could not reach ${host}`);
  }
  throw new HttpError(failure, `${host} answered ${failure}`);
}

/** The parsed JSON body; anything else is an HttpError. */
export async function readJson(res: Response): Promise<unknown> {
  try {
    return (await res.json()) as unknown;
  } catch {
    const host = res.url === '' ? 'the server' : hostOf(res.url);
    throw new HttpError(
      res.status,
      `${host} sent a response that is not JSON`,
    );
  }
}
