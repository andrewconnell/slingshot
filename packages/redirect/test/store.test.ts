import { env } from 'cloudflare:workers';
import {
  createExecutionContext,
  waitOnExecutionContext,
} from 'cloudflare:test';
import {
  domainRecordFromRow,
  findDomainRow,
  findLinkRow,
  kvDomainKey,
  kvLinkKey,
  LINK_KV_TTL_SECONDS,
  linkRecordFromRow,
  parseDomainRecord,
  parseLinkRecord,
} from '@andrewconnell/slingshot-core';
import type { DomainRecord, LinkRecord } from '@andrewconnell/slingshot-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getDomain, getLink, LookupError } from '../src/store';
import { freshHost, seedDomain, seedLink, testEnv } from './helpers';

const DEST = 'https://example.com/dest';

async function link(
  testedEnv: Env,
  host: string,
  slug: string,
): Promise<LinkRecord | null> {
  const ctx = createExecutionContext();
  try {
    return await getLink(testedEnv, ctx, host, slug);
  } finally {
    await waitOnExecutionContext(ctx);
  }
}

async function domain(
  testedEnv: Env,
  host: string,
): Promise<DomainRecord | null> {
  const ctx = createExecutionContext();
  try {
    return await getDomain(testedEnv, ctx, host);
  } finally {
    await waitOnExecutionContext(ctx);
  }
}

async function expirationOf(key: string): Promise<number | undefined> {
  const { keys } = await env.LINKS.list({ prefix: key });
  return keys.find((k) => k.name === key)?.expiration;
}

function expectTtl(expiration: number | undefined): void {
  const target = Date.now() / 1000 + LINK_KV_TTL_SECONDS;
  expect(expiration).toBeDefined();
  expect(Math.abs(expiration! - target)).toBeLessThan(60);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('getLink', () => {
  it('returns a valid KV record without querying D1', async () => {
    const host = freshHost();
    const record: LinkRecord = {
      v: 1,
      id: 'kv-only',
      destination: DEST,
      status: 302,
      ogPassthrough: false,
    };
    await env.LINKS.put(kvLinkKey(host, 'abc'), JSON.stringify(record));
    const { env: e, queries } = testEnv();
    expect(await link(e, host, 'abc')).toEqual(record);
    expect(queries.link).toBe(0);
  });

  it('reads D1 on a miss and writes the record to KV with a TTL', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    await seedLink({ hostname: host, slug: 'abc', destination: DEST });
    const { env: e, queries } = testEnv();
    const row = await findLinkRow(env.DB, host, 'abc');
    const expected = linkRecordFromRow(row!);
    expect(expected).not.toBeNull();

    expect(await link(e, host, 'abc')).toEqual(expected);
    expect(queries.link).toBe(1);
    const key = kvLinkKey(host, 'abc');
    expect(await env.LINKS.get(key)).toBe(JSON.stringify(expected));
    expectTtl(await expirationOf(key));
  });

  it('keeps slugs case-sensitive', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    await seedLink({ hostname: host, slug: 'Ab', destination: DEST });
    expect(await link(testEnv().env, host, 'ab')).toBeNull();
  });

  it('never folds case when a not-found is cached for another case', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    const { env: e } = testEnv();
    expect(await link(e, host, 'ab')).toBeNull();
    await seedLink({ hostname: host, slug: 'Ab', destination: DEST });
    expect((await link(e, host, 'Ab'))?.destination).toBe(DEST);
  });

  it('puts the not-found entry with a 120 second max-age', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    const put = vi.spyOn(caches.default, 'put');
    expect(await link(testEnv().env, host, 'nope')).toBeNull();
    expect(put).toHaveBeenCalledTimes(1);
    const [key, response] = put.mock.calls[0] as [string, Response];
    expect(key).toBe(`https://${host}/.slingshot/not-found/link/nope`);
    expect(response.headers.get('cache-control')).toBe('max-age=120');
  });

  it('caches an unknown slug as not found', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    const { env: e, queries } = testEnv();
    expect(await link(e, host, 'nope')).toBeNull();
    expect(await link(e, host, 'nope')).toBeNull();
    expect(queries.link).toBe(1);
  });

  it('rebuilds from D1 when KV holds truncated JSON', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    await seedLink({ hostname: host, slug: 'abc', destination: DEST });
    const key = kvLinkKey(host, 'abc');
    await env.LINKS.put(key, '{"v":1');
    const got = await link(testEnv().env, host, 'abc');
    expect(got?.destination).toBe(DEST);
    expect(parseLinkRecord(JSON.parse((await env.LINKS.get(key))!))).toEqual(
      got,
    );
  });

  it('rebuilds from D1 when KV holds an unknown version', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    await seedLink({ hostname: host, slug: 'abc', destination: DEST });
    const key = kvLinkKey(host, 'abc');
    await env.LINKS.put(
      key,
      JSON.stringify({ v: 2, id: 'x', destination: DEST }),
    );
    const got = await link(testEnv().env, host, 'abc');
    expect(got?.destination).toBe(DEST);
    expect(parseLinkRecord(JSON.parse((await env.LINKS.get(key))!))).toEqual(
      got,
    );
  });

  it('does not write or re-query a row that cannot be served', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    const id = await seedLink({
      hostname: host,
      slug: 'bad',
      destination: 'ftp://example.com/',
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { env: e, queries } = testEnv();
    expect(await link(e, host, 'bad')).toBeNull();
    expect(await env.LINKS.get(kvLinkKey(host, 'bad'))).toBeNull();
    expect(log).toHaveBeenCalledWith('slingshot: unservable link row', {
      linkId: id,
    });
    expect(await link(e, host, 'bad')).toBeNull();
    expect(queries.link).toBe(1);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('falls through to D1 when the KV read throws', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    await seedLink({ hostname: host, slug: 'abc', destination: DEST });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { env: e, queries } = testEnv({
      LINKS: {
        get: () => {
          throw new Error('kv down');
        },
        put: env.LINKS.put.bind(env.LINKS),
      } as unknown as KVNamespace,
    });
    expect((await link(e, host, 'abc'))?.destination).toBe(DEST);
    expect(queries.link).toBe(1);
  });

  it('returns the record when the KV write rejects', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    await seedLink({ hostname: host, slug: 'abc', destination: DEST });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { env: e } = testEnv({
      LINKS: {
        get: env.LINKS.get.bind(env.LINKS),
        put: () => Promise.reject(new Error('kv write failed')),
      } as unknown as KVNamespace,
    });
    expect((await link(e, host, 'abc'))?.destination).toBe(DEST);
    expect(log).toHaveBeenCalledWith('slingshot: KV write failed');
  });

  it('goes to D1 when the not-found cache read rejects', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    await seedLink({ hostname: host, slug: 'abc', destination: DEST });
    vi.spyOn(caches.default, 'match').mockRejectedValue(new Error('cache'));
    const { env: e, queries } = testEnv();
    expect((await link(e, host, 'abc'))?.destination).toBe(DEST);
    expect(queries.link).toBe(1);
  });

  it('returns null when the not-found cache write rejects', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    vi.spyOn(caches.default, 'put').mockRejectedValue(new Error('cache'));
    expect(await link(testEnv().env, host, 'nope')).toBeNull();
  });

  it('rejects with LookupError when D1 fails', async () => {
    const { env: e } = testEnv({
      DB: {
        prepare: () => {
          throw new Error('d1 down');
        },
      } as unknown as D1Database,
    });
    await expect(link(e, freshHost(), 'abc')).rejects.toBeInstanceOf(
      LookupError,
    );
  });
});

describe('getDomain', () => {
  it('reads D1 on a miss and writes the record to KV with a TTL', async () => {
    const host = freshHost();
    await seedDomain({
      hostname: host,
      rootDestination: 'https://example.com/root',
    });
    const row = await findDomainRow(env.DB, host);
    const expected = domainRecordFromRow(row!);
    const { env: e, queries } = testEnv();
    expect(await domain(e, host)).toEqual(expected);
    expect(queries.domain).toBe(1);
    const key = kvDomainKey(host);
    expect(await env.LINKS.get(key)).toBe(JSON.stringify(expected));
    expectTtl(await expirationOf(key));
  });

  it('returns a valid KV record without querying D1', async () => {
    const host = freshHost();
    const record: DomainRecord = {
      v: 1,
      id: 'kv-only',
      fallback: { kind: 'not-found' },
    };
    await env.LINKS.put(kvDomainKey(host), JSON.stringify(record));
    const { env: e, queries } = testEnv();
    expect(await domain(e, host)).toEqual(record);
    expect(queries.domain).toBe(0);
  });

  it('caches an unknown host as not found', async () => {
    const host = freshHost();
    const { env: e, queries } = testEnv();
    expect(await domain(e, host)).toBeNull();
    expect(await domain(e, host)).toBeNull();
    expect(queries.domain).toBe(1);
  });

  it('does not write a row that cannot be served', async () => {
    const host = freshHost();
    const id = await seedDomain({
      hostname: host,
      fallbackUrl: 'ftp://x.test/',
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { env: e, queries } = testEnv();
    expect(await domain(e, host)).toBeNull();
    expect(await env.LINKS.get(kvDomainKey(host))).toBeNull();
    expect(log).toHaveBeenCalledWith('slingshot: unservable domain row', {
      domainId: id,
    });
    expect(await domain(e, host)).toBeNull();
    expect(queries.domain).toBe(1);
  });

  it('rejects with LookupError when D1 fails', async () => {
    const { env: e } = testEnv({
      DB: {
        prepare: () => {
          throw new Error('d1 down');
        },
      } as unknown as D1Database,
    });
    await expect(domain(e, freshHost())).rejects.toBeInstanceOf(LookupError);
  });

  it('parses what it writes', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    await domain(testEnv().env, host);
    expect(
      parseDomainRecord(JSON.parse((await env.LINKS.get(kvDomainKey(host)))!)),
    ).not.toBeNull();
  });
});
