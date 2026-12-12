import type { LinkRecord } from '@andrewconnell/slingshot-core';

export type Resolution =
  | { kind: 'active' }
  | { kind: 'expired'; url: string }
  | { kind: 'unavailable' };

/**
 * Decide whether a link serves now. It is active from `startsAt`
 * (inclusive) to `expiresAt` (exclusive).
 */
export function resolveLink(record: LinkRecord, now: number): Resolution {
  if (record.startsAt !== undefined && now < Date.parse(record.startsAt)) {
    return { kind: 'unavailable' };
  }
  if (record.expiresAt !== undefined && now >= Date.parse(record.expiresAt)) {
    return record.expiredDestination === undefined
      ? { kind: 'unavailable' }
      : { kind: 'expired', url: record.expiredDestination };
  }
  return { kind: 'active' };
}

const UTM_ORDER = ['source', 'medium', 'campaign', 'term', 'content'] as const;

function keyOf(pair: string): string {
  return new URLSearchParams(pair).keys().next().value ?? '';
}

/**
 * Merge the link's UTMs and the request query into the destination.
 * Precedence: the destination's own query, then the UTMs, then the
 * request query; a key set at a higher level replaces every value of
 * that key below it. The destination's text (encoding, case, path,
 * fragment) is spliced, never re-serialized.
 */
export function mergeQuery(
  destination: string,
  utm: LinkRecord['utm'],
  requestSearch: string,
): string {
  let additions: [string, string][] = [];
  for (const name of UTM_ORDER) {
    const value = utm?.[name];
    if (value !== undefined) additions.push([`utm_${name}`, value]);
  }
  const requested = new URLSearchParams(requestSearch);
  const requestKeys = new Set(requested.keys());
  additions = additions.filter(([key]) => !requestKeys.has(key));
  additions.push(...requested);
  if (additions.length === 0) return destination;

  const hashAt = destination.indexOf('#');
  const hash = hashAt === -1 ? '' : destination.slice(hashAt);
  const beforeHash = hashAt === -1 ? destination : destination.slice(0, hashAt);
  const queryAt = beforeHash.indexOf('?');
  const path = queryAt === -1 ? beforeHash : beforeHash.slice(0, queryAt);
  const own = queryAt === -1 ? '' : beforeHash.slice(queryAt + 1);

  const replaced = new Set(additions.map(([key]) => key));
  const kept = own === '' ? [] : own.split('&');
  const query = [
    ...kept.filter((pair) => !replaced.has(keyOf(pair))),
    new URLSearchParams(additions).toString(),
  ].join('&');
  return `${path}?${query}${hash}`;
}
