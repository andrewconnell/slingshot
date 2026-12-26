import type { Deps } from './deps.ts';

export const REQUEST_TIMEOUT_MS = 30000;

export const UNEXPECTED_ANSWER =
  'The API sent an answer in an unexpected shape.';

const MIN_RETRY_AFTER_MS = 1000;
const MAX_RETRY_AFTER_MS = 600000;

/** A failed HTTP exchange; `status` is 0 when no response arrived. */
export class HttpError extends Error {
  /** The parsed JSON body of a 5xx answer that outlasted its retries. */
  readonly body: unknown;

  constructor(
    readonly status: number,
    message: string,
    readonly code: string | null = null,
    options: { cause?: unknown; body?: unknown } = {},
  ) {
    super(message, 'cause' in options ? { cause: options.cause } : undefined);
    this.body = options.body;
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
      `${host} kept answering ${status} after ${attempts} ${attempts === 1 ? 'attempt' : 'attempts'}. Wait, then run the same command again to resume.`,
    );
  }
}

export interface RetryPolicy {
  maxAttempts: number;
  retryOn403: boolean;
  /**
   * Retry 5xx answers and network failures. Defaults to true; false
   * for a request that must not repeat after a lost response, which
   * then retries a 429 only (Cloudflare did not process those).
   */
  retryServer?: boolean;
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

/** A dropped connection or a timeout, as opposed to a programming error. */
function isNetworkError(error: unknown): boolean {
  return (
    error instanceof TypeError ||
    (error instanceof DOMException &&
      (error.name === 'TimeoutError' || error.name === 'AbortError'))
  );
}

/**
 * The parsed JSON body. A body that is not JSON is an HttpError; a
 * network or timeout error while reading is rethrown as it is, so the
 * caller can tell the two apart.
 */
async function parseBody(res: Response, host: string): Promise<unknown> {
  try {
    return (await res.json()) as unknown;
  } catch (error) {
    if (isNetworkError(error)) throw error;
    throw new HttpError(
      res.status,
      `${host} sent a response that is not JSON`,
    );
  }
}

/**
 * The shared retry loop. With `readBody`, the JSON body is read inside
 * the loop, so a body that fails with a network or timeout error is
 * retried like a failed fetch. A non-2xx answer whose body is not JSON
 * comes back with `body` undefined.
 */
async function exchange(
  deps: Deps,
  url: string,
  init: RequestInit,
  policy: RetryPolicy,
  pacer: Pacer | undefined,
  readBody: boolean,
): Promise<{ res: Response; body: unknown }> {
  const host = hostOf(url);
  const again = policy.retryServer !== false;
  let failure: 'network' | number = 'network';
  let cause: unknown;
  let lastBody: unknown;
  for (let attempt = 1; attempt <= policy.maxAttempts; attempt += 1) {
    await pacer?.wait();
    let res: Response | undefined;
    try {
      res = await deps.fetch(url, {
        ...init,
        signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      if (!again) {
        throw new HttpError(0, `could not reach ${host}`, null, { cause: error });
      }
      cause = error;
    }
    let delay = 0;
    if (res === undefined) {
      delay = retryDelayMs('server', attempt, null, deps.now());
      failure = 'network';
    } else {
      const limited =
        res.status === 429 || (res.status === 403 && policy.retryOn403);
      if (!limited && !(again && SERVER_STATUSES.has(res.status))) {
        if (!readBody) return { res, body: undefined };
        try {
          return { res, body: await parseBody(res, host) };
        } catch (error) {
          if (isNetworkError(error) && !again) {
            throw new HttpError(0, `could not reach ${host}`, null, {
              cause: error,
            });
          } else if (isNetworkError(error)) {
            cause = error;
            failure = 'network';
            delay = retryDelayMs('server', attempt, null, deps.now());
          } else if (!res.ok) {
            return { res, body: undefined };
          } else {
            throw error;
          }
        }
      } else {
        failure = res.status;
        delay = retryDelayMs(
          limited ? (res.status as 429 | 403) : 'server',
          attempt,
          res.headers.get('retry-after'),
          deps.now(),
        );
        if (readBody && !limited && attempt === policy.maxAttempts) {
          // the last answer is the one the caller will report
          lastBody = await parseBody(res, host).catch(() => undefined);
        } else {
          // free the connection; not awaited, a cancel can wait on a tee
          void res.body?.cancel().catch(() => undefined);
        }
      }
    }
    if (attempt < policy.maxAttempts) await deps.sleep(delay);
  }
  // 403 is only ever recorded when the policy treats it as a limit
  if (failure === 429 || failure === 403) {
    throw new RateLimitedError(host, failure, policy.maxAttempts);
  }
  if (failure === 'network') {
    throw new HttpError(0, `could not reach ${host}`, null, { cause });
  }
  throw new HttpError(failure, `${host} answered ${failure}`, null, {
    body: lastBody,
  });
}

/**
 * Sends a request, retrying 429, 5xx (500, 502, 503, 504), network
 * failures and timeouts, and 403 when the policy says it means a rate
 * limit. Returns the first response that is not retryable. Errors name
 * the host only, never the query string or a header.
 */
export function sendWithRetry(
  deps: Deps,
  url: string,
  init: RequestInit,
  policy: RetryPolicy,
  pacer?: Pacer,
): Promise<Response> {
  return exchange(deps, url, init, policy, pacer, false).then((out) => out.res);
}

/**
 * `sendWithRetry` plus the JSON body read. A body read that fails on
 * the network counts as a failed attempt, within the same
 * `maxAttempts`. A 2xx body that is not JSON is an HttpError and is not
 * retried; a non-2xx answer whose body is not JSON comes back with
 * `body` undefined. A 5xx that outlasted its retries carries its parsed
 * body on the HttpError.
 */
export function fetchJson(
  deps: Deps,
  url: string,
  init: RequestInit,
  policy: RetryPolicy,
  pacer?: Pacer,
): Promise<{ res: Response; body: unknown }> {
  return exchange(deps, url, init, policy, pacer, true);
}

/** The parsed JSON body; anything else is an HttpError. */
export async function readJson(res: Response): Promise<unknown> {
  return parseBody(res, res.url === '' ? 'the server' : hostOf(res.url));
}
