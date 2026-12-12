import {
  isHostname,
  normalizeHostname,
  VERIFY_HOST_HEADER,
} from '@andrewconnell/slingshot-core';

/** The hostname a request is answered for. */
export interface ServedHost {
  host: string;
  /** True when the request came through the verify hostname. */
  verifying: boolean;
}

// The hostname to serve. The x-slingshot-host header counts only on the
// configured verify hostname, so a real shortlink hostname ignores it.
// On the verify hostname, a missing or invalid header, or one naming the
// verify hostname itself, gives null (a plain 404).
export function servedHost(
  request: Request,
  url: URL,
  env: Env,
): ServedHost | null {
  const requestHost = normalizeHostname(url.hostname);
  const verifyHost = normalizeHostname(
    env.CLOUDFLARE_WORKER_REDIRECT_VERIFY_HOSTNAME.trim(),
  );
  if (!isHostname(verifyHost) || verifyHost !== requestHost) {
    return { host: requestHost, verifying: false };
  }
  const target = normalizeHostname(
    (request.headers.get(VERIFY_HOST_HEADER) ?? '').trim(),
  );
  if (!isHostname(target) || target === verifyHost) return null;
  return { host: target, verifying: true };
}

// A verification answer must never be shared: the same URL on the verify
// hostname answers differently per header value.
export function forVerification(res: Response): Response {
  res.headers.set('cache-control', 'no-store');
  res.headers.append('vary', VERIFY_HOST_HEADER);
  return res;
}
