import type { IdentityKey } from '../config';

// A sign-in upstream (GitHub or Microsoft) failed. The message is fixed
// per failure and never carries a code, token or response body.
export class UpstreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpstreamError';
  }
}

// One fetch that must succeed with a JSON body. The label names the
// step in the error; nothing from the request or response is echoed.
export async function fetchJson(
  label: string,
  url: string,
  init: RequestInit,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new UpstreamError(`${label}: request failed`);
  }
  if (!response.ok) {
    throw new UpstreamError(`${label}: unexpected status ${response.status}`);
  }
  try {
    return await response.json();
  } catch {
    throw new UpstreamError(`${label}: response is not JSON`);
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Who signed in upstream. `subject` is the provider's own id.
export interface UpstreamIdentity {
  provider: 'github' | 'microsoft';
  subject: string;
  key: IdentityKey;
}
