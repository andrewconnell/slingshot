import {
  domainRecordFromRow,
  findDomainRow,
  findLinkRow,
  kvDomainKey,
  kvLinkKey,
  LINK_KV_TTL_SECONDS,
  linkRecordFromRow,
  normalizeHostname,
  parseDomainRecord,
  parseLinkRecord,
} from '@andrewconnell/slingshot-core';
import type { DomainRecord, LinkRecord } from '@andrewconnell/slingshot-core';

/** How long an unknown slug or hostname is remembered, in seconds. */
export const NOT_FOUND_CACHE_SECONDS = 120;

/** D1 failed while answering a lookup. */
export class LookupError extends Error {
  constructor(options?: ErrorOptions) {
    super('slingshot: lookup failed', options);
    this.name = 'LookupError';
  }
}

interface ReadThrough<T, R extends { id: string }> {
  kind: 'link' | 'domain';
  kvKey: string;
  notFoundUrl: string;
  parse: (json: unknown) => T | null;
  find: () => Promise<R | null>;
  fromRow: (row: R) => T | null;
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function readKv<T>(
  env: Env,
  key: string,
  parse: (json: unknown) => T | null,
): Promise<T | null> {
  try {
    const text = await env.LINKS.get(key);
    return text === null ? null : parse(safeParse(text));
  } catch {
    // a KV read error is a miss: D1 still answers
    console.error('slingshot: KV read failed');
    return null;
  }
}

async function inNotFoundCache(url: string): Promise<boolean> {
  try {
    return (await caches.default.match(url)) !== undefined;
  } catch {
    // Cache API errors are ignored
    return false;
  }
}

async function rememberNotFound(url: string): Promise<void> {
  try {
    await caches.default.put(
      url,
      new Response('', {
        headers: { 'cache-control': `max-age=${NOT_FOUND_CACHE_SECONDS}` },
      }),
    );
  } catch {
    // Cache API errors are ignored
  }
}

async function writeKv(env: Env, key: string, value: object): Promise<void> {
  try {
    await env.LINKS.put(key, JSON.stringify(value), {
      expirationTtl: LINK_KV_TTL_SECONDS,
    });
  } catch {
    console.error('slingshot: KV write failed');
  }
}

// KV, then the not-found cache, then D1. A row that yields no valid
// record is answered as not found, logged and cached like an unknown
// key, and never written to KV, so it cannot loop through D1.
async function readThrough<T extends object, R extends { id: string }>(
  env: Env,
  ctx: ExecutionContext,
  q: ReadThrough<T, R>,
): Promise<T | null> {
  const cached = await readKv(env, q.kvKey, q.parse);
  if (cached) return cached;
  if (await inNotFoundCache(q.notFoundUrl)) return null;

  let row: R | null;
  try {
    row = await q.find();
  } catch (cause) {
    throw new LookupError({ cause });
  }

  const record = row ? q.fromRow(row) : null;
  if (record) {
    ctx.waitUntil(writeKv(env, q.kvKey, record));
    return record;
  }
  if (row) {
    console.error(`slingshot: unservable ${q.kind} row`, {
      [`${q.kind}Id`]: row.id,
    });
  }
  ctx.waitUntil(rememberNotFound(q.notFoundUrl));
  return null;
}

/** Look up a link: KV, then D1. `hostname` is already normalized. */
export function getLink(
  env: Env,
  ctx: ExecutionContext,
  hostname: string,
  slug: string,
): Promise<LinkRecord | null> {
  return readThrough(env, ctx, {
    kind: 'link',
    kvKey: kvLinkKey(hostname, slug),
    notFoundUrl: notFoundUrl(hostname, 'link', slug),
    parse: parseLinkRecord,
    find: () => findLinkRow(env.DB, hostname, slug),
    fromRow: linkRecordFromRow,
  });
}

/** Look up a domain: KV, then D1. `hostname` is already normalized. */
export function getDomain(
  env: Env,
  ctx: ExecutionContext,
  hostname: string,
): Promise<DomainRecord | null> {
  return readThrough(env, ctx, {
    kind: 'domain',
    kvKey: kvDomainKey(hostname),
    notFoundUrl: notFoundUrl(hostname, 'domain', ''),
    parse: parseDomainRecord,
    find: () => findDomainRow(env.DB, hostname),
    fromRow: domainRecordFromRow,
  });
}

function notFoundUrl(
  hostname: string,
  kind: 'link' | 'domain',
  slug: string,
): string {
  return `https://${normalizeHostname(hostname)}/.slingshot/not-found/${kind}/${encodeURIComponent(slug)}`;
}
