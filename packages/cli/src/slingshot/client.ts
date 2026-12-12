import { parseApiOrigin, readSecret, readSetting } from '../config.ts';
import type { Deps } from '../deps.ts';
import {
  HttpError,
  readJson,
  sendWithRetry,
  type RetryPolicy,
} from '../http.ts';
import { parseApiLink, type ApiLink } from './types.ts';

/** A non-2xx answer from the Slingshot API. */
export class ApiError extends HttpError {}

const RETRY: RetryPolicy = { maxAttempts: 3, retryOn403: false };
// A create whose response was lost would fail with 409 shortio_id_taken
// on a retry, so a POST is sent once.
const ONCE: RetryPolicy = { maxAttempts: 1, retryOn403: false };

const UNEXPECTED_ANSWER = 'The API sent an answer in an unexpected shape.';

function isObj(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

async function apiErrorFrom(res: Response): Promise<ApiError> {
  let code: string | null = null;
  let message = `The API answered ${res.status}.`;
  try {
    const body = (await res.json()) as unknown;
    const error = isObj(body) ? body.error : undefined;
    if (isObj(error)) {
      if (typeof error.code === 'string') code = error.code;
      if (typeof error.message === 'string') message = error.message;
    }
  } catch {
    // not JSON: keep the generic message
  }
  return new ApiError(res.status, message, code);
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
  ): Promise<Response> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.token}`,
      accept: 'application/json',
    };
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    try {
      return await sendWithRetry(this.deps, `${this.apiUrl}${path}`, init, policy);
    } catch (error) {
      // a 5xx that outlasted its retries is still an API answer
      if (error instanceof HttpError && error.status !== 0) {
        throw new ApiError(error.status, `The API answered ${error.status}.`);
      }
      throw error;
    }
  }

  private async json(
    method: string,
    path: string,
    body?: unknown,
    policy: RetryPolicy = RETRY,
  ): Promise<unknown> {
    const res = await this.send(method, path, body, policy);
    if (!res.ok) throw await apiErrorFrom(res);
    return readJson(res);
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
    const res = await this.send(
      'GET',
      `/api/domains/${encodeURIComponent(hostname)}`,
      undefined,
      RETRY,
    );
    if (res.status === 404) return null;
    if (!res.ok) throw await apiErrorFrom(res);
    const body = await readJson(res);
    if (!isObj(body) || typeof body.hostname !== 'string') {
      throw new Error(UNEXPECTED_ANSWER);
    }
    return { hostname: body.hostname };
  }

  async *listLinks(domain: string): AsyncGenerator<ApiLink> {
    let cursor: string | null = null;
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
