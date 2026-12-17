import { RateLimitedError } from '../http.ts';
import type { DnsRecord } from './client.ts';

export const RATE_LIMITED = 'Cloudflare rate limited the request.';
export const RUN_AGAIN_LATER = 'Run the same command again later.';

/** The error's message as one sentence: a rate limit has a fixed text. */
export function errorSentence(error: unknown): string {
  if (error instanceof RateLimitedError) return RATE_LIMITED;
  const message = (error as Error).message.replace(/\.+$/, '');
  return `${message}.`;
}

/** A DNS record as one line: `<type> <name> → <content>`. */
export const describeRecord = (r: DnsRecord): string =>
  `${r.type} ${r.name} → ${r.content}`;
