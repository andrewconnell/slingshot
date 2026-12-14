import {
  discard,
  followHops,
  OG_MAX_REDIRECTS,
  withTimeout,
} from '../og/fetch';

// Probes a link's destination for the hourly health check. Follows
// redirects under the same outbound rules as the OpenGraph fetch (ADR
// 0015) and classifies the outcome. Never throws and never logs: a
// thrown fetch error can carry the URL.

export const HEALTH_STATUSES = [
  'ok',
  'not_found',
  'denied',
  'client_error',
  'server_error',
  'dns_error',
  'redirect_loop',
  'too_many_redirects',
  'bad_redirect',
  'blocked_url',
  'timeout',
  'unreachable',
] as const;

export type HealthStatus = (typeof HEALTH_STATUSES)[number];

export const HEALTH_TIMEOUT_MS = 10000;
export const HEALTH_MAX_REDIRECTS = OG_MAX_REDIRECTS;

export interface HealthResult {
  status: HealthStatus;
  httpStatus: number | null;
}

/** Classifies the status of a final, non-redirect response. */
export function classifyStatus(code: number): HealthStatus {
  if (code === 530) return 'dns_error';
  if (code >= 200 && code < 400) return 'ok';
  if (code === 404 || code === 410) return 'not_found';
  if (code === 401 || code === 403 || code === 429) return 'denied';
  if (code >= 400 && code < 500) return 'client_error';
  if (code >= 500 && code < 600) return 'server_error';
  return 'unreachable';
}

async function probe(url: string, signal: AbortSignal): Promise<HealthResult> {
  const out = await followHops(url, signal, '*/*', { detectLoops: true });
  switch (out.kind) {
    case 'response':
      await discard(out.response);
      return { status: classifyStatus(out.status), httpStatus: out.status };
    case 'missing_location':
    case 'bad_location':
      return { status: 'bad_redirect', httpStatus: out.status };
    case 'network':
      return { status: out.dns ? 'dns_error' : 'unreachable', httpStatus: null };
    default:
      return { status: out.kind, httpStatus: out.status };
  }
}

/**
 * Fetches `url` by hand, one hop at a time, and says how healthy it is.
 * One timer covers the whole chain.
 */
export async function probeDestination(
  url: string,
  opts: { timeoutMs?: number } = {},
): Promise<HealthResult> {
  try {
    const outcome = await withTimeout(
      (signal) => probe(url, signal),
      opts.timeoutMs ?? HEALTH_TIMEOUT_MS,
    );
    return outcome === 'timeout'
      ? { status: 'timeout', httpStatus: null }
      : outcome;
  } catch {
    // reason: a discard() failure on the final body; the error is dropped.
    return { status: 'unreachable', httpStatus: null };
  }
}
