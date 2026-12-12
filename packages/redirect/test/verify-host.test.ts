import { env } from 'cloudflare:workers';
import { kvLinkKey, VERIFY_HOST_HEADER } from '@andrewconnell/slingshot-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { servedHost } from '../src/verify-host';
import { call, freshHost, seedDomain, seedLink, testEnv } from './helpers';

const VERIFY = 'verify.example.test';
const DEST = 'https://example.com/dest';
const FALLBACK = 'https://example.com/404';
const withVerify = { CLOUDFLARE_WORKER_REDIRECT_VERIFY_HOSTNAME: VERIFY };

afterEach(() => {
  vi.restoreAllMocks();
});

async function seeded(
  domain: { rootDestination?: string; fallbackUrl?: string } = {},
): Promise<string> {
  const host = freshHost();
  await seedDomain({ hostname: host, ...domain });
  await seedLink({ hostname: host, slug: '7YpFM7', destination: DEST });
  return host;
}

function viaVerify(host: string, path: string, init: RequestInit = {}) {
  return call(
    `https://${VERIFY}${path}`,
    {
      ...init,
      headers: {
        [VERIFY_HOST_HEADER]: `${host.toUpperCase()}.`,
        ...(init.headers as object),
      },
    },
    withVerify,
  );
}

describe('the verify hostname', () => {
  it('answers like the real host and records no event', async () => {
    const host = await seeded();
    const direct = await call(`https://${host}/7YpFM7`);
    const { res, points } = await viaVerify(host, '/7YpFM7');
    expect(res.status).toBe(direct.res.status);
    expect(res.headers.get('location')).toBe(
      direct.res.headers.get('location'),
    );
    expect(res.headers.get('vary')).toContain(VERIFY_HOST_HEADER);
    expect(points).toHaveLength(0);
    expect(direct.points).toHaveLength(1);
  });

  it('merges the query like the real host', async () => {
    const host = await seeded();
    const direct = await call(`https://${host}/7YpFM7?ref=nl`);
    const { res } = await viaVerify(host, '/7YpFM7?ref=nl');
    expect(res.headers.get('location')).toBe(
      direct.res.headers.get('location'),
    );
  });

  it.each([
    ['no header', undefined],
    ['an invalid header', 'not a host'],
    ['the verify hostname itself', VERIFY],
    ['the admin hostname', 'links.example.com'],
  ])('answers 404 with %s', async (_name, value) => {
    const headers: Record<string, string> = {};
    if (value) headers[VERIFY_HOST_HEADER] = value;
    const { res, points } = await call(
      `https://${VERIFY}/7YpFM7`,
      { headers },
      withVerify,
    );
    expect(res.status).toBe(404);
    expect(points).toHaveLength(0);
  });

  it('answers the fallback and the root destination', async () => {
    const host = await seeded({
      rootDestination: 'https://example.com/home',
      fallbackUrl: FALLBACK,
    });
    const miss = await viaVerify(host, '/nope');
    expect(miss.res.status).toBe(302);
    expect(miss.res.headers.get('location')).toBe(FALLBACK);
    expect(miss.points).toHaveLength(0);
    const root = await viaVerify(host, '/');
    expect(root.res.headers.get('location')).toBe('https://example.com/home');
    expect(root.res.headers.get('vary')).toContain(VERIFY_HOST_HEADER);
  });

  it('is ignored on a normal host', async () => {
    const host = await seeded();
    const { res, points } = await call(
      `https://${host}/7YpFM7`,
      { headers: { [VERIFY_HOST_HEADER]: 'other.example.test' } },
      withVerify,
    );
    expect(res.headers.get('location')).toBe(DEST);
    expect(res.headers.get('vary')).toBeNull();
    expect(points).toHaveLength(1);
  });

  it('is off while the var is empty', async () => {
    const host = await seeded();
    const { res } = await call(`https://${VERIFY}/7YpFM7`, {
      headers: { [VERIFY_HOST_HEADER]: host },
    });
    expect(res.status).toBe(404);
  });

  it('keys the not-found cache by the target host', async () => {
    const host = await seeded();
    const put = vi.spyOn(caches.default, 'put');
    await viaVerify(host, '/nope');
    const urls = put.mock.calls.map(([key]) => String(key));
    expect(urls).toContain(`https://${host}/.slingshot/not-found/link/nope`);
    expect(urls.some((u) => u.includes(VERIFY))).toBe(false);
  });

  it('keys KV by the target host', async () => {
    const host = await seeded();
    await viaVerify(host, '/7YpFM7');
    await vi.waitFor(async () => {
      expect(await env.LINKS.get(kvLinkKey(host, '7YpFM7'))).not.toBeNull();
    });
    expect(await env.LINKS.get(kvLinkKey(VERIFY, '7YpFM7'))).toBeNull();
  });

  it('never lets the QR code or preview be cached', async () => {
    const host = await seeded();
    const qr = await viaVerify(host, '/7YpFM7+qr');
    expect(qr.res.status).toBe(200);
    expect(qr.res.headers.get('cache-control')).toBe('no-store');
    expect(qr.res.headers.get('vary')).toContain(VERIFY_HOST_HEADER);
    const real = await call(`https://${host}/7YpFM7+qr`);
    expect(real.res.headers.get('cache-control')).toBe('public, max-age=86400');
    const preview = await viaVerify(host, '/7YpFM7+', {
      headers: { accept: 'application/json' },
    });
    const body = (await preview.res.json()) as { shortUrl: string };
    expect(body.shortUrl).toBe(`https://${host}/7YpFM7`);
    const miss = await viaVerify(host, '/nope');
    expect(miss.res.headers.get('vary')).toContain(VERIFY_HOST_HEADER);
  });
});

describe('servedHost', () => {
  function run(requestHost: string, header: string | null, variable: string) {
    const headers = new Headers();
    if (header !== null) headers.set(VERIFY_HOST_HEADER, header);
    const request = new Request(`https://${requestHost}/x`, { headers });
    const { env: e } = testEnv({
      CLOUDFLARE_WORKER_REDIRECT_VERIFY_HOSTNAME: variable,
    });
    return servedHost(request, new URL(request.url), e);
  }

  it('targets the header host on the verify host', () => {
    expect(run(VERIFY, ' A.Example.Test. ', VERIFY)).toEqual({
      host: 'a.example.test',
      verifying: true,
    });
  });

  it('normalizes the var', () => {
    expect(run(VERIFY, 'a.example.test', 'VERIFY.example.test.')).toEqual({
      host: 'a.example.test',
      verifying: true,
    });
  });

  it('refuses a missing, invalid or self header', () => {
    expect(run(VERIFY, null, VERIFY)).toBeNull();
    expect(run(VERIFY, 'not a host', VERIFY)).toBeNull();
    expect(run(VERIFY, VERIFY, VERIFY)).toBeNull();
  });

  it('ignores the header elsewhere', () => {
    expect(run('a.example.test', 'b.example.test', VERIFY)).toEqual({
      host: 'a.example.test',
      verifying: false,
    });
  });

  it.each(['', '  ', 'not a host'])('treats var %j as off', (variable) => {
    expect(run('a.example.test', 'b.example.test', variable)).toEqual({
      host: 'a.example.test',
      verifying: false,
    });
  });
});
