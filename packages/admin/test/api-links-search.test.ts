import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { base64url } from '../src/encoding';
import { callApi, createDomainViaApi, createLinkViaApi, newAccount } from './helpers/api';

const DAY = 86_400_000;
const HOUR = 3_600_000;

function link(host: string, slug: string, extra: Record<string, unknown> = {}) {
  return {
    domain: host,
    slug,
    destination: `https://www.example.com/${slug}`,
    openGraph: 'skip',
    ...extra,
  };
}

// Imports with an explicit createdAt, so the order is deterministic.
function imported(host: string, slug: string, createdAt: string, extra = {}) {
  return link(host, slug, { source: 'shortio-import', createdAt, ...extra });
}

async function setup() {
  const account = await newAccount();
  const host = await createDomainViaApi(account.token);
  return { ...account, host };
}

async function search(token: string, query: string) {
  const res = await callApi(token, 'GET', `/links${query === '' ? '' : `?${query}`}`);
  expect(res.status).toBe(200);
  return res.body as { links: { slug: string; id: string }[]; nextCursor: string | null };
}

async function slugs(token: string, query: string): Promise<string[]> {
  return (await search(token, query)).links.map((l) => l.slug).sort();
}

describe('GET /links paging', () => {
  it('walks newest first with a cursor, unaffected by a link created meanwhile', async () => {
    const { token, host } = await setup();
    for (let day = 1; day <= 5; day++) {
      await createLinkViaApi(token, imported(host, `s${day}`, `2020-01-0${day}T00:00:00Z`));
    }
    const first = await search(token, 'limit=2');
    expect(first.links.map((l) => l.slug)).toEqual(['s5', 's4']);
    expect(first.nextCursor).not.toBeNull();

    await createLinkViaApi(token, link(host, 'newcomer'));

    const second = await search(token, `limit=2&cursor=${first.nextCursor}`);
    expect(second.links.map((l) => l.slug)).toEqual(['s3', 's2']);
    const third = await search(token, `limit=2&cursor=${second.nextCursor}`);
    expect(third.links.map((l) => l.slug)).toEqual(['s1']);
    expect(third.nextCursor).toBeNull();
  });

  it('returns at most 50 links without a limit', async () => {
    const { token, host } = await setup();
    await env.DB.batch(
      Array.from({ length: 51 }, (_, i) =>
        env.DB.prepare(
          `INSERT INTO link (id, domain_id, slug, destination, status, source, created_at, updated_at)
           SELECT ?, id, ?, 'https://www.example.com/', 302, 'created', ?, ?
           FROM domain WHERE hostname = ?`,
        ).bind(crypto.randomUUID(), `bulk${i}`, '2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z', host),
      ),
    );
    const page = await search(token, '');
    expect(page.links).toHaveLength(50);
    expect(page.nextCursor).not.toBeNull();
    const rest = await search(token, `cursor=${page.nextCursor}`);
    expect(rest.links).toHaveLength(1);
    expect(rest.nextCursor).toBeNull();
  });

  it('refuses a bad cursor', async () => {
    const { token } = await setup();
    const text = (value: string) => base64url(new TextEncoder().encode(value));
    const cursors = [
      '!!!',
      'garbage',
      text('not json'),
      text('{}'),
      text('[1,2]'),
      text('["a"]'),
      base64url(new Uint8Array([0xff])),
      base64url(new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('["a","b"]')])),
    ];
    for (const cursor of cursors) {
      const res = await callApi(token, 'GET', `/links?cursor=${cursor}`);
      expect(res.status, cursor).toBe(400);
      expect(res.body.error.code, cursor).toBe('invalid_cursor');
    }
  });

  it('refuses a bad cursor even with an invalid domain', async () => {
    const { token } = await setup();
    const res = await callApi(token, 'GET', '/links?domain=bad%2Fhost&cursor=garbage');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_cursor');
  });

  it('pages rows that share a created_at without repeats or gaps', async () => {
    const { token, host } = await setup();
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const created = await createLinkViaApi(
        token,
        imported(host, `tie${i}`, '2020-01-01T00:00:00Z'),
      );
      ids.push(created.id);
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await search(token, `limit=1${cursor === null ? '' : `&cursor=${cursor}`}`);
      seen.push(...page.links.map((l) => l.id));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(seen.toSorted()).toEqual(ids.toSorted());
    expect(seen).toEqual(seen.toSorted().toReversed());
  });

  it('refuses a bad limit', async () => {
    const { token } = await setup();
    for (const limit of ['0', '201', 'abc']) {
      const res = await callApi(token, 'GET', `/links?limit=${limit}`);
      expect(res.status, limit).toBe(400);
      expect(res.body.error.code, limit).toBe('invalid_request');
    }
  });

  it('never returns another account\'s links', async () => {
    const mine = await setup();
    const theirs = await setup();
    await createLinkViaApi(mine.token, link(mine.host, 'mine'));
    await createLinkViaApi(theirs.token, link(theirs.host, 'theirs'));
    expect(await slugs(mine.token, '')).toEqual(['mine']);
    expect(await slugs(theirs.token, '')).toEqual(['theirs']);
    const asked = await search(mine.token, `domain=${theirs.host}`);
    expect(asked).toEqual({ links: [], nextCursor: null });
    // the same answer as for a hostname nobody has, so existence does not leak
    expect(asked).toEqual(await search(mine.token, 'domain=unknown.example.net'));
  });

  it('sets no-store', async () => {
    const { token } = await setup();
    const res = await callApi(token, 'GET', '/links');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });
});

describe('GET /links filters', () => {
  it('matches q in the slug, destination and title, ignoring ASCII case', async () => {
    const { token, host } = await setup();
    await createLinkViaApi(token, link(host, 'a1', { title: 'Launch day' }));
    await createLinkViaApi(
      token,
      link(host, 'a2', { destination: 'https://www.example.com/launch' }),
    );
    await createLinkViaApi(token, link(host, 'Launch-1'));
    await createLinkViaApi(token, link(host, 'other'));
    expect(await slugs(token, 'q=LAUNCH')).toEqual(['Launch-1', 'a1', 'a2']);
  });

  it('binds q instead of interpolating it', async () => {
    const { token, host } = await setup();
    await createLinkViaApi(token, link(host, 'a1'));
    expect(await slugs(token, `q=${encodeURIComponent("' OR 1=1 --")}`)).toEqual([]);
  });

  it('filters by tag', async () => {
    const { token, host } = await setup();
    await createLinkViaApi(token, link(host, 'tagged', { tags: ['social'] }));
    await createLinkViaApi(token, link(host, 'plain'));
    expect(await slugs(token, 'tag=social')).toEqual(['tagged']);
  });

  it('filters by domain, case-insensitively, and answers empty for an unknown or invalid one', async () => {
    const { token, host } = await setup();
    const other = await createDomainViaApi(token);
    await createLinkViaApi(token, link(host, 'here'));
    await createLinkViaApi(token, link(other, 'there'));
    expect(await slugs(token, `domain=${host.toUpperCase()}`)).toEqual(['here']);
    for (const domain of ['nope.example.net', 'bad%2Fhost']) {
      expect(await search(token, `domain=${domain}`)).toEqual({ links: [], nextCursor: null });
    }
  });

  it('matches the slug exactly and case-sensitively', async () => {
    const { token, host } = await setup();
    await createLinkViaApi(token, link(host, 'Ab'));
    await createLinkViaApi(token, link(host, 'ab'));
    await createLinkViaApi(token, link(host, 'Abc'));
    expect(await slugs(token, 'slug=Ab')).toEqual(['Ab']);
  });

  it('filters by schedule and expiresBefore', async () => {
    const { token, host } = await setup();
    const now = Date.now();
    const at = (ms: number) => new Date(now + ms).toISOString();
    await createLinkViaApi(token, link(host, 'scheduled', { startsAt: at(HOUR) }));
    await createLinkViaApi(
      token,
      link(host, 'expired', {
        source: 'shortio-import',
        startsAt: at(-2 * HOUR),
        expiresAt: at(-HOUR),
      }),
    );
    await createLinkViaApi(token, link(host, 'active', { expiresAt: at(DAY) }));
    await createLinkViaApi(token, link(host, 'soon', { expiresAt: at(HOUR) }));
    expect(await slugs(token, 'schedule=scheduled')).toEqual(['scheduled']);
    expect(await slugs(token, 'schedule=expired')).toEqual(['expired']);
    expect(await slugs(token, 'schedule=active')).toEqual(['active', 'soon']);
    expect(
      await slugs(token, `expiresBefore=${encodeURIComponent(at(2 * HOUR))}`),
    ).toEqual(['expired', 'soon']);
  });

  it('filters by health', async () => {
    const { token, host } = await setup();
    const a = await createLinkViaApi(token, link(host, 'a'));
    await createLinkViaApi(token, link(host, 'b'));
    await createLinkViaApi(token, link(host, 'c'));
    expect(await slugs(token, 'health=unchecked')).toEqual(['a', 'b', 'c']);
    await env.DB.prepare("UPDATE link SET health_status = 'broken' WHERE id = ?")
      .bind(a.id)
      .run();
    expect(await slugs(token, 'health=broken')).toEqual(['a']);
    expect(await slugs(token, 'health=unchecked')).toEqual(['b', 'c']);
  });

  it('filters by short.io id', async () => {
    const { token, host } = await setup();
    await createLinkViaApi(token, imported(host, 'old', '2020-01-01T00:00:00Z', { shortioId: 'lnk_9' }));
    await createLinkViaApi(token, link(host, 'new'));
    expect(await slugs(token, 'shortioId=lnk_9')).toEqual(['old']);
  });
});
