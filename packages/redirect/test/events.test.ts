import { afterEach, describe, expect, it, vi } from 'vitest';
import { clickEvent, recordEvent, referrerHost } from '../src/events';
import { call, freshHost, seedDomain, seedLink, testEnv } from './helpers';

const DEST = 'https://example.com/dest';
const HOUR = 3_600_000;
const CHROME_WIN =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HEADERS = {
  'user-agent': CHROME_WIN,
  referer: 'https://News.Example.com/a/b?c=d',
  'cf-connecting-ip': '203.0.113.7',
  'x-forwarded-for': '203.0.113.7',
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('click events', () => {
  it('writes one point with only the allowed fields', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    const linkId = await seedLink({
      hostname: host,
      slug: '7YpFM7',
      destination: DEST,
    });
    const { res, points } = await call(`https://${host}/7YpFM7?x=1`, {
      headers: HEADERS,
    });
    expect(res.status).toBe(302);
    expect(points).toHaveLength(1);
    expect(points[0]).toEqual({
      blobs: [
        host,
        '7YpFM7',
        linkId,
        'redirect',
        '',
        'news.example.com',
        'Chrome',
        'Windows',
        'desktop',
        'human',
      ],
      doubles: [1],
      indexes: [host],
    });
    const text = JSON.stringify(points);
    for (const secret of ['203.0.113.7', 'Mozilla/5.0', '/a/b?c=d', 'x=1']) {
      expect(text).not.toContain(secret);
    }
  });

  it('records a bot request with device bot', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    await seedLink({ hostname: host, slug: 'abc', destination: DEST });
    const { points } = await call(`https://${host}/abc`, {
      headers: { 'user-agent': 'Twitterbot/1.0' },
    });
    expect(points[0]?.blobs?.slice(6)).toEqual([
      'Other',
      'Other',
      'bot',
      'preview',
    ]);
  });

  it('records an unknown slug as not-found without a link id', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    const { points } = await call(`https://${host}/nope`, {
      headers: HEADERS,
    });
    expect(points).toHaveLength(1);
    expect(points[0]?.blobs?.slice(0, 4)).toEqual([
      host,
      'nope',
      '',
      'not-found',
    ]);
  });

  it('records the raw path without its query for an invalid path', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    const { points } = await call(`https://${host}/a/b?x=1`);
    expect(points).toHaveLength(1);
    expect(points[0]?.blobs?.slice(0, 4)).toEqual([
      host,
      'a/b',
      '',
      'not-found',
    ]);
  });

  it('records an expired link with a destination as expired', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    const linkId = await seedLink({
      hostname: host,
      slug: 'old',
      destination: DEST,
      expiresAt: new Date(Date.now() - HOUR).toISOString(),
      expiredDestination: 'https://example.com/gone',
    });
    const { points } = await call(`https://${host}/old`);
    expect(points).toHaveLength(1);
    expect(points[0]?.blobs?.slice(0, 4)).toEqual([
      host,
      'old',
      linkId,
      'expired',
    ]);
  });

  it('records a scheduled link as not-found with its real link id', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    const linkId = await seedLink({
      hostname: host,
      slug: 'soon',
      destination: DEST,
      startsAt: new Date(Date.now() + HOUR).toISOString(),
    });
    const { points } = await call(`https://${host}/soon`);
    expect(points).toHaveLength(1);
    expect(points[0]?.blobs?.slice(0, 4)).toEqual([
      host,
      'soon',
      linkId,
      'not-found',
    ]);
  });

  it('records an expired link without a destination as not-found with its link id', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    const linkId = await seedLink({
      hostname: host,
      slug: 'gone',
      destination: DEST,
      expiresAt: new Date(Date.now() - HOUR).toISOString(),
    });
    const { points } = await call(`https://${host}/gone`);
    expect(points[0]?.blobs?.slice(0, 4)).toEqual([
      host,
      'gone',
      linkId,
      'not-found',
    ]);
  });

  it('writes no point for the root, api-catalog, 405 or 503', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host, rootDestination: DEST });
    expect((await call(`https://${host}/`)).points).toEqual([]);
    expect(
      (await call(`https://${host}/.well-known/api-catalog`)).points,
    ).toEqual([]);
    expect(
      (await call(`https://${host}/x`, { method: 'POST' })).points,
    ).toEqual([]);
    const failing = {
      DB: {
        prepare() {
          throw new Error('d1 down');
        },
      },
    } as unknown as Partial<Env>;
    const unavailable = await call(
      `https://${freshHost()}/x`,
      undefined,
      failing,
    );
    expect(unavailable.res.status).toBe(503);
    expect(unavailable.points).toEqual([]);
  });

  it('still redirects when writeDataPoint throws', async () => {
    const host = freshHost();
    await seedDomain({ hostname: host });
    await seedLink({ hostname: host, slug: 'abc', destination: DEST });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { res } = await call(`https://${host}/abc`, undefined, {
      EVENTS: {
        writeDataPoint() {
          throw new Error('boom');
        },
      },
    });
    expect(res.status).toBe(302);
    expect(error).toHaveBeenCalledWith('slingshot: event write failed');
  });
});

describe('referrerHost', () => {
  it('lowercases the hostname and drops the path and query', () => {
    expect(referrerHost('https://News.Example.com/a/b?c=d')).toBe(
      'news.example.com',
    );
  });

  it('is empty when the referer is absent', () => {
    expect(referrerHost(null)).toBe('');
    expect(referrerHost('')).toBe('');
  });

  it('is empty when the referer cannot be parsed', () => {
    expect(referrerHost('not a url')).toBe('');
  });
});

describe('clickEvent', () => {
  const ua = {
    browser: 'Other',
    os: 'Other',
    device: 'unknown',
    bot: 'human',
  } as const;

  it('takes the country from request.cf', () => {
    const request = new Request('https://aconn.me/x', {
      cf: { country: 'NL' },
    } as RequestInit);
    const event = clickEvent({
      request,
      hostname: 'aconn.me',
      path: 'x',
      linkId: null,
      outcome: 'not-found',
      ua,
    });
    expect(event.country).toBe('NL');
  });

  it('leaves the country empty without request.cf', () => {
    const event = clickEvent({
      request: new Request('https://aconn.me/x'),
      hostname: 'aconn.me',
      path: 'x',
      linkId: null,
      outcome: 'not-found',
      ua,
    });
    expect(event.country).toBe('');
  });
});

describe('recordEvent', () => {
  it('writes the data point to EVENTS', () => {
    const { env, points } = testEnv();
    recordEvent(env, {
      hostname: 'aconn.me',
      path: 'x',
      linkId: null,
      outcome: 'not-found',
      country: '',
      referrerHost: '',
      browser: 'Other',
      os: 'Other',
      device: 'unknown',
      bot: 'human',
    });
    expect(points).toHaveLength(1);
  });
});
