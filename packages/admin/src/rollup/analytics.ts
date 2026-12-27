import { discard, withTimeout } from '../og/fetch';

// Reads events back from Analytics Engine through its SQL API, with an
// Account Analytics Read token (ADR 0025). Every failure is an
// AnalyticsError carrying a code and, for a non-2xx answer, the status:
// never the URL, the SQL, the token or the original error, which can
// carry any of them.

export const ANALYTICS_TIMEOUT_MS = 30000;

export type AnalyticsFailure =
  | 'not_configured'
  | 'network'
  | 'timeout'
  | 'status'
  | 'malformed';

export class AnalyticsError extends Error {
  readonly code: AnalyticsFailure;
  readonly status: number | null;

  constructor(code: AnalyticsFailure, status: number | null = null) {
    super(
      `Analytics Engine query failed: ${code}${status === null ? '' : ` ${status}`}`,
    );
    this.name = 'AnalyticsError';
    this.code = code;
    this.status = status;
  }
}

const ACCOUNT_ID = /^[0-9a-f]{32}$/;

export function analyticsSqlUrl(accountId: string): string {
  return `https://api.cloudflare.com/client/v4/accounts/${accountId}/analytics_engine/sql`;
}

type Outcome =
  | { rows: Array<Record<string, unknown>> }
  | { failure: AnalyticsFailure; status: number | null };

function isRow(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function run(
  url: string,
  token: string,
  sql: string,
  signal: AbortSignal,
): Promise<Outcome> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'text/plain; charset=utf-8',
      },
      body: sql,
      signal,
    });
  } catch {
    return { failure: 'network', status: null };
  }
  if (!res.ok) {
    // a cancel that rejects must not turn this into another failure
    await discard(res);
    return { failure: 'status', status: res.status };
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return { failure: 'malformed', status: null };
  }
  const data = isRow(body) ? body.data : undefined;
  if (!Array.isArray(data) || !data.every(isRow)) {
    return { failure: 'malformed', status: null };
  }
  return { rows: data };
}

/**
 * Runs `sql` against the account's Analytics Engine SQL API and returns
 * the `data` rows. Throws AnalyticsError on any failure.
 */
export async function queryAnalytics(
  env: Pick<
    Env,
    'CLOUDFLARE_ACCOUNT_ID' | 'CLOUDFLARE_WORKER_ADMIN_ANALYTICS_TOKEN'
  >,
  sql: string,
  opts: { timeoutMs?: number } = {},
): Promise<Array<Record<string, unknown>>> {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  // a pasted secret can carry a trailing newline
  const token = env.CLOUDFLARE_WORKER_ADMIN_ANALYTICS_TOKEN.trim();
  if (!ACCOUNT_ID.test(accountId) || token === '') {
    throw new AnalyticsError('not_configured');
  }
  const outcome = await withTimeout(
    (signal) => run(analyticsSqlUrl(accountId), token, sql, signal),
    opts.timeoutMs ?? ANALYTICS_TIMEOUT_MS,
  );
  if (outcome === 'timeout') throw new AnalyticsError('timeout');
  if ('failure' in outcome) {
    throw new AnalyticsError(outcome.failure, outcome.status);
  }
  return outcome.rows;
}

/**
 * Whether the account's Analytics Engine has the dataset `name`.
 * Analytics Engine creates a dataset, and the types of its columns, on
 * its first write, so before then any query naming a column fails with
 * 422 and `SHOW TABLES` does not list it. Throws AnalyticsError on any
 * failure.
 */
export async function datasetExists(
  env: Pick<
    Env,
    'CLOUDFLARE_ACCOUNT_ID' | 'CLOUDFLARE_WORKER_ADMIN_ANALYTICS_TOKEN'
  >,
  name: string,
): Promise<boolean> {
  const rows = await queryAnalytics(env, 'SHOW TABLES');
  return rows.some((row) => row.dataset === name);
}
