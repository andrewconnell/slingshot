import { env } from 'cloudflare:workers';
import { kvLinkKey } from '@andrewconnell/slingshot-core';
import type { LinkRecord } from '@andrewconnell/slingshot-core';
import { createExecutionContext } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { call, freshHost, seedDomain, seedLink, testEnv } from './helpers';

const DEST = 'https://example.com/dest';
const FALLBACK = 'https://example.com/404';
const HOUR = 3_600_000;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('root', () => {
  it('redirects to the root destination', async () => {
    const host = freshHost();
    await seedDomain({
      hostname: host,
      rootDestination: 'https://example.com/home?x=1',
    });
    const { res } = await call(`https://${host}/?ignored=1`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://example.com/home?x=1');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('redirects to the fallback without a root destination', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host, fallbackUrl: FALLBACK });
    const { res } = await call(`https://${host}/`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(FALLBACK);
  });

  it('answers 404 without a root destination or fallback', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    const { res } = await call(`https://${host}/`);
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('text/html');
  });

  it('answers 404 for an unknown host', async () => {
    const { res } = await call(`https://${freshHost()}/`);
    expect(res.status).toBe(404);
  });
});

describe('link', () => {
  it('redirects with the link UTMs, no-store and an empty body', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    await seedLink({
      hostname: host,
      slug: '7YpFM7',
      destination: DEST,
      utm: { source: 'linkedin', medium: 'social' },
    });
    const { res } = await call(`https://${host}/7YpFM7`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(
      `${DEST}?utm_source=linkedin&utm_medium=social`,
    );
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.text()).toBe('');
  });

  it.each([301, 307, 308])('returns the seeded status %d', async (status) => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    await seedLink({
      hostname: host,
      slug: '7YpFM7',
      destination: DEST,
      status,
    });
    const { res } = await call(`https://${host}/7YpFM7`);
    expect(res.status).toBe(status);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('treats a trailing slash the same', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    await seedLink({ hostname: host, slug: '7YpFM7', destination: DEST });
    const { res } = await call(`https://${host}/7YpFM7/`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(DEST);
  });

  it('merges the request query', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    await seedLink({
      hostname: host,
      slug: '7YpFM7',
      destination: DEST,
      utm: { source: 'linkedin' },
    });
    const { res } = await call(`https://${host}/7YpFM7?ref=nl`);
    expect(res.headers.get('location')).toBe(
      `${DEST}?utm_source=linkedin&ref=nl`,
    );
  });

  it('answers HEAD like GET', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    await seedLink({ hostname: host, slug: '7YpFM7', destination: DEST });
    const { res } = await call(`https://${host}/7YpFM7`, { method: 'HEAD' });
    expect(res.status).toBe(302);
    expect(await res.text()).toBe('');
  });

  it('falls back for a case variant of the slug', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    await seedLink({ hostname: host, slug: '7YpFM7', destination: DEST });
    const { res } = await call(`https://${host}/7ypfm7`);
    expect(res.status).toBe(404);
  });

  it('redirects an upper-case host with a trailing dot', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    await seedLink({ hostname: host, slug: '7YpFM7', destination: DEST });
    const { res } = await call(`https://${host.toUpperCase()}./7YpFM7`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(DEST);
  });
});

describe('scheduling and expiry', () => {
  it('falls back before startsAt', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host, fallbackUrl: FALLBACK });
    await seedLink({
      hostname: host,
      slug: 'soon',
      destination: DEST,
      startsAt: new Date(Date.now() + HOUR).toISOString(),
    });
    const { res } = await call(`https://${host}/soon`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(FALLBACK);
  });

  it('answers 404 before startsAt on a not-found domain', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    await seedLink({
      hostname: host,
      slug: 'soon',
      destination: DEST,
      startsAt: new Date(Date.now() + HOUR).toISOString(),
    });
    const { res } = await call(`https://${host}/soon`);
    expect(res.status).toBe(404);
  });

  it('redirects to exactly expiredDestination after expiresAt', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    await seedLink({
      hostname: host,
      slug: 'old',
      destination: DEST,
      utm: { source: 'x' },
      expiresAt: new Date(Date.now() - HOUR).toISOString(),
      expiredDestination: 'https://example.com/gone',
    });
    const { res } = await call(`https://${host}/old?a=1`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://example.com/gone');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('falls back after expiresAt without expiredDestination', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host, fallbackUrl: FALLBACK });
    await seedLink({
      hostname: host,
      slug: 'old',
      destination: DEST,
      expiresAt: new Date(Date.now() - HOUR).toISOString(),
    });
    const { res } = await call(`https://${host}/old?a=1`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(FALLBACK);
  });
});

describe('fallback', () => {
  it('redirects an unknown slug to the fallback without the query', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host, fallbackUrl: FALLBACK });
    const { res } = await call(`https://${host}/nope?a=1`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(FALLBACK);
  });

  it('answers 404 for an unknown slug on a not-found domain', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    const { res } = await call(`https://${host}/nope`);
    expect(res.status).toBe(404);
  });

  it.each(['/a/b', '/a%2Bb'])('treats %s as an unknown slug', async (path) => {
    const host = freshHost();
    await seedDomain({ hostname: host, fallbackUrl: FALLBACK });
    const { res } = await call(`https://${host}${path}`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(FALLBACK);
  });

  it('reads KV before the not-found cache', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    expect((await call(`https://${host}/late`)).res.status).toBe(404);
    const record: LinkRecord = {
      v: 1,
      id: 'late-id',
      destination: DEST,
      status: 302,
      ogPassthrough: false,
    };
    await env.LINKS.put(kvLinkKey(host, 'late'), JSON.stringify(record));
    const { res } = await call(`https://${host}/late`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(DEST);
  });
});

describe('unservable destination', () => {
  it.each(['https://example.com/a b', 'https://example.com/a\nb'])(
    'falls back instead of failing for %j',
    async (destination) => {
      const host = freshHost();
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await seedDomain({ hostname: host, fallbackUrl: FALLBACK });
      await seedLink({ hostname: host, slug: 'bad', destination });
      const { res } = await call(`https://${host}/bad`);
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe(FALLBACK);
    },
  );
});

describe('lookup failure', () => {
  it('answers 503 with retry-after and a fixed log message', async () => {
    const host = freshHost();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { res, points } = await call(
      `https://${host}/secret-slug`,
      { headers: { 'cf-connecting-ip': '203.0.113.9' } },
      {
        DB: {
          prepare: () => {
            throw new Error('d1 down');
          },
        } as unknown as D1Database,
      },
    );
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('30');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.text()).toBe('Service Unavailable');
    expect(points).toEqual([]);
    expect(log).toHaveBeenCalledWith('slingshot: lookup failed');
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).not.toContain(host);
    expect(logged).not.toContain('secret-slug');
    expect(logged).not.toContain('203.0.113.9');
  });
});

describe('unexpected errors', () => {
  it('rethrows an error that is not a lookup failure', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    // seedLink writes only to D1, so the lookup reaches waitUntil to
    // write the KV record
    await seedLink({ hostname: host, slug: 'abc', destination: DEST });
    const ctx = createExecutionContext();
    ctx.waitUntil = () => {
      throw new TypeError('waitUntil broke');
    };
    await expect(
      worker.fetch(
        new Request(`https://${host}/abc`) as Request<
          unknown,
          IncomingRequestCfProperties
        >,
        testEnv().env,
        ctx,
      ),
    ).rejects.toThrow('waitUntil broke');
  });
});
