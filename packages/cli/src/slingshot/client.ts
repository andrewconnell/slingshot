import { parseApiOrigin, readSecret, readSetting } from '../config.ts';
import type { Deps } from '../deps.ts';
import {
  HttpError,
  fetchJson,
  sendWithRetry,
  type RetryPolicy,
} from '../http.ts';
import { isObj } from '../json.ts';
import {
  parseApiLink,
  parseBulkResult,
  parseCsvPlan,
  type ApiLink,
  type BulkResultView,
  type CsvPlanView,
} from './types.ts';

/** A non-2xx answer from the Slingshot API. */
export class ApiError extends HttpError {}

const RETRY: RetryPolicy = { maxAttempts: 3, retryOn403: false };
// A create whose response was lost would fail with 409 shortio_id_taken
// on a retry, so a POST is sent once.
const ONCE: RetryPolicy = { maxAttempts: 1, retryOn403: false };

// A confirm can take about two minutes (it fetches OpenGraph data).
const CONFIRM_TIMEOUT_MS = 180000;

const UNEXPECTED_ANSWER = 'The API sent an answer in an unexpected shape.';

/** An ApiError from a status and the parsed body, when there is one. */
function apiErrorFrom(status: number, body: unknown): ApiError {
  let code: string | null = null;
  let message = `The API answered ${status}.`;
  const error = isObj(body) ? body.error : undefined;
  if (isObj(error)) {
    if (typeof error.code === 'string') code = error.code;
    if (typeof error.message === 'string') message = error.message;
  }
  return new ApiError(status, message, code);
}

export class SlingshotClient {
  readonly apiUrl: string;
  private readonly token: string;
  private readonly deps: Deps;

  constructor(opts: { apiUrl: string; token: string; deps: Deps }) {
    this.apiUrl = opts.apiUrl;
    this.token = opts.token;
    this.deps = opts.deps;
  }

  private async send(
    method: string,
    path: string,
    body: unknown,
    policy: RetryPolicy,
    timeoutMs?: number,
  ): Promise<{ res: Response; body: unknown }> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.token}`,
      accept: 'application/json',
    };
    const init: RequestInit = { method, headers };
    if (timeoutMs !== undefined) init.signal = AbortSignal.timeout(timeoutMs);
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    try {
      return await fetchJson(this.deps, `${this.apiUrl}${path}`, init, policy);
    } catch (error) {
      // a 5xx that outlasted its retries is still an API answer
      if (error instanceof HttpError && error.status >= 500) {
        throw apiErrorFrom(error.status, error.body);
      }
      throw error;
    }
  }

  private async json(
    method: string,
    path: string,
    body?: unknown,
    policy: RetryPolicy = RETRY,
    timeoutMs?: number,
  ): Promise<unknown> {
    const answer = await this.send(method, path, body, policy, timeoutMs);
    if (!answer.res.ok) throw apiErrorFrom(answer.res.status, answer.body);
    return answer.body;
  }

  async me(): Promise<{ accountId: string; via: string }> {
    const body = await this.json('GET', '/api/me');
    if (
      !isObj(body) ||
      typeof body.accountId !== 'string' ||
      typeof body.via !== 'string'
    ) {
      throw new Error(UNEXPECTED_ANSWER);
    }
    return { accountId: body.accountId, via: body.via };
  }

  async getDomain(hostname: string): Promise<{ hostname: string } | null> {
    const { res, body } = await this.send(
      'GET',
      `/api/domains/${encodeURIComponent(hostname)}`,
      undefined,
      RETRY,
    );
    if (res.status === 404) return null;
    if (!res.ok) throw apiErrorFrom(res.status, body);
    if (!isObj(body) || typeof body.hostname !== 'string') {
      throw new Error(UNEXPECTED_ANSWER);
    }
    return { hostname: body.hostname };
  }

  async *listLinks(domain: string): AsyncGenerator<ApiLink> {
    let cursor: string | null = null;
    const seen = new Set<string>();
    do {
      const query: string =
        `domain=${encodeURIComponent(domain)}&limit=200` +
        (cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`);
      const body = await this.json('GET', `/api/links?${query}`);
      if (
        !isObj(body) ||
        !Array.isArray(body.links) ||
        (body.nextCursor !== null && typeof body.nextCursor !== 'string')
      ) {
        throw new Error(UNEXPECTED_ANSWER);
      }
      for (const link of body.links) yield parseApiLink(link);
      cursor = body.nextCursor;
      if (cursor !== null) {
        if (seen.has(cursor)) throw new Error('The API repeated a page cursor.');
        seen.add(cursor);
      }
    } while (cursor !== null);
  }

  async createLink(body: Record<string, unknown>): Promise<ApiLink> {
    return parseApiLink(await this.json('POST', '/api/links', body, ONCE));
  }

  async updateLink(
    id: string,
    body: Record<string, unknown>,
  ): Promise<ApiLink> {
    return parseApiLink(
      await this.json('PATCH', `/api/links/${encodeURIComponent(id)}`, body),
    );
  }

  async putHistory(
    id: string,
    body: unknown,
  ): Promise<{ linkId: string; days: number; clicks: number; breakdowns: number }> {
    const answer = await this.json(
      'PUT',
      `/api/links/${encodeURIComponent(id)}/history`,
      body,
    );
    if (
      !isObj(answer) ||
      typeof answer.linkId !== 'string' ||
      typeof answer.days !== 'number' ||
      typeof answer.clicks !== 'number' ||
      typeof answer.breakdowns !== 'number'
    ) {
      throw new Error(UNEXPECTED_ANSWER);
    }
    return {
      linkId: answer.linkId,
      days: answer.days,
      clicks: answer.clicks,
      breakdowns: answer.breakdowns,
    };
  }

  /**
   * The CSV export of the links a filter matches, byte for byte: the
   * byte order mark stays (`res.text()` would drop it).
   */
  async exportCsv(filter: {
    domain?: string;
    tag?: string;
    q?: string;
  }): Promise<string> {
    const query = new URLSearchParams();
    for (const key of ['domain', 'tag', 'q'] as const) {
      const value = filter[key];
      if (value !== undefined) query.set(key, value);
    }
    const qs = query.size === 0 ? '' : `?${query.toString()}`;
    let res: Response;
    try {
      res = await sendWithRetry(
        this.deps,
        `${this.apiUrl}/api/bulk/export${qs}`,
        {
          method: 'GET',
          headers: {
            authorization: `Bearer ${this.token}`,
            accept: 'text/csv',
          },
        },
        RETRY,
      );
    } catch (error) {
      if (error instanceof HttpError && error.status >= 500) {
        throw apiErrorFrom(error.status, undefined);
      }
      throw error;
    }
    if (!res.ok) {
      throw apiErrorFrom(
        res.status,
        await res.json().catch(() => undefined),
      );
    }
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(
      await res.arrayBuffer(),
    );
  }

  /** Stores a plan for an edited CSV; writes no link. */
  async csvDryRun(csv: string): Promise<CsvPlanView> {
    return parseCsvPlan(await this.json('POST', '/api/bulk/csv/dry-run', { csv }));
  }

  /** Applies a stored plan. Sent once: a retry would get plan_applied. */
  async confirmPlan(planId: string, digest: string): Promise<BulkResultView> {
    return parseBulkResult(
      await this.json(
        'POST',
        `/api/bulk/${encodeURIComponent(planId)}/apply`,
        { digest },
        ONCE,
        CONFIRM_TIMEOUT_MS,
      ),
    );
  }
}

export function slingshotFromEnv(
  deps: Deps,
  apiUrlFlag: string | undefined,
): SlingshotClient {
  const token = readSecret(deps, 'SLINGSHOT_API_TOKEN');
  const apiUrl = parseApiOrigin(
    readSetting(deps, apiUrlFlag, 'SLINGSHOT_API_URL', 'api-url'),
  );
  return new SlingshotClient({ apiUrl, token, deps });
}
