import type { LinkRecord } from '@andrewconnell/slingshot-core';
import { describe, expect, it } from 'vitest';
import { renderSVG } from 'uqr';
import { previewData, previewResponse, wantsJson } from '../src/preview';
import type { PreviewData } from '../src/preview';
import { call, freshHost, seedDomain, seedLink } from './helpers';

const DEST = 'https://example.com/dest';
const IMAGE = 'https://example.com/i.png';
const CREATED = '2026-01-02T03:04:05.000Z';
const JSON_ACCEPT = { headers: { accept: 'application/json' } };

async function seeded(
  opts: Partial<Parameters<typeof seedLink>[0]> = {},
  slug = '7YpFM7',
): Promise<string> {
  const host = freshHost();
  await seedDomain({ hostname: host });
  await seedLink({
    hostname: host,
    slug,
    destination: DEST,
    title: 'Title',
    og: { description: 'D', image: IMAGE },
    createdAt: CREATED,
    ...opts,
  });
  return host;
}

function jsonLd(html: string): { raw: string; data: unknown } {
  const blocks = [
    ...html.matchAll(
      /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g,
    ),
  ];
  expect(blocks).toHaveLength(1);
  const raw = blocks[0]![1]!;
  return { raw, data: JSON.parse(raw) as unknown };
}

describe('wantsJson', () => {
  it.each([
    ['application/json', true],
    ['text/html,application/xhtml+xml,*/*;q=0.8', false],
    ['*/*', false],
    [null, false],
    ['application/json, text/html', false],
    ['application/json, text/plain, */*', true],
    ['application/json;q=0.9', true],
    ['application/json; charset=utf-8', true],
    ['Application/JSON', true],
    ['application/json, text/html;q=0.9', false],
  ])('%j gives %j', (accept, expected) => {
    expect(wantsJson(accept)).toBe(expected);
  });
});

describe('preview page', () => {
  it('answers JSON to Accept: application/json', async () => {
    const host = await seeded();
    const { res, points } = await call(`https://${host}/7YpFM7+`, JSON_ACCEPT);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('vary')).toBe('Accept');
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    expect(await res.json()).toEqual({
      shortUrl: `https://${host}/7YpFM7`,
      destination: DEST,
      title: 'Title',
      description: 'D',
      image: IMAGE,
      createdAt: CREATED,
      qrUrl: `https://${host}/7YpFM7+qr`,
    });
    expect(points).toHaveLength(0);
  });

  it('drops a non-http image from the JSON body', async () => {
    const host = await seeded({ og: { image: 'javascript:alert(1)' } });
    const { res } = await call(`https://${host}/7YpFM7+`, JSON_ACCEPT);
    expect(((await res.json()) as { image: unknown }).image).toBeNull();
  });

  it('answers JSON to an axios-style Accept header', async () => {
    const host = await seeded();
    const { res } = await call(`https://${host}/7YpFM7+`, {
      headers: { accept: 'application/json, text/plain, */*' },
    });
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('vary')).toBe('Accept');
    expect(((await res.json()) as PreviewData).title).toBe('Title');
  });

  it('applies the link UTMs to the previewed destination', async () => {
    const host = await seeded({ utm: { source: 'x' } });
    const { res } = await call(`https://${host}/7YpFM7+`, JSON_ACCEPT);
    const body = (await res.json()) as PreviewData;
    expect(body.destination).toBe(`${DEST}?utm_source=x`);
  });

  it('renders the HTML page with JSON-LD', async () => {
    const host = await seeded();
    const { res, points } = await call(`https://${host}/7YpFM7+`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('vary')).toBe('Accept');
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    expect(res.headers.get('content-security-policy')).toBe(
      "default-src 'none'; img-src 'self' https: data:; style-src 'unsafe-inline'",
    );
    const html = await res.text();
    const shortUrl = `https://${host}/7YpFM7`;
    expect(html).toContain(`<a href="${DEST}">`);
    expect(html).toContain('Title');
    expect(html).toContain('>D<');
    expect(html).toContain(`<img src="${IMAGE}"`);
    expect(html).toContain('2026-01-02');
    expect(html).toContain(`<img src="${shortUrl}+qr"`);
    expect(jsonLd(html).data).toEqual({
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      url: shortUrl,
      name: 'Title',
      description: 'D',
      dateCreated: CREATED,
      image: IMAGE,
      significantLink: DEST,
    });
    expect(points).toHaveLength(0);
  });

  it('keeps a hostile title from breaking out of JSON-LD', async () => {
    const title = '</script><script>alert(1)</script>';
    const host = await seeded({ title });
    const { res } = await call(`https://${host}/7YpFM7+`);
    const html = await res.text();
    expect(html).not.toContain('<script>alert');
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    const { raw, data } = jsonLd(html);
    expect(raw).not.toContain('</script>');
    expect((data as { name: string }).name).toBe(title);
  });

  it('shows the expired destination without a description', async () => {
    const host = await seeded({
      expiresAt: '2020-01-01T00:00:00Z',
      expiredDestination: 'https://example.com/gone',
    });
    const { res } = await call(`https://${host}/7YpFM7+`, JSON_ACCEPT);
    const body = (await res.json()) as PreviewData;
    expect(body.destination).toBe('https://example.com/gone');
    expect(body.description).toBeNull();
    expect(body.image).toBeNull();
  });

  it.each([
    ['unknown', undefined],
    ['scheduled', { startsAt: '2999-01-01T00:00:00Z' }],
    ['expired without a destination', { expiresAt: '2020-01-01T00:00:00Z' }],
  ])('answers 404 for a %s link', async (_name, opts) => {
    const host = await seeded(opts, opts ? '7YpFM7' : 'other');
    const { res, points } = await call(`https://${host}/7YpFM7+`);
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(points).toHaveLength(0);
  });
});

describe('null fields', () => {
  const record: LinkRecord = {
    v: 1,
    id: 'id',
    destination: DEST,
    status: 302,
    ogPassthrough: false,
  };
  const data = previewData('h.example.test', 'abc', record, {
    kind: 'active',
  });

  it('maps a legacy record to null fields', () => {
    expect(data).toEqual({
      shortUrl: 'https://h.example.test/abc',
      destination: DEST,
      title: null,
      description: null,
      image: null,
      createdAt: null,
      qrUrl: 'https://h.example.test/abc+qr',
    });
  });

  it('answers JSON with nulls', async () => {
    const res = previewResponse(data, 'application/json');
    expect(await res.json()).toEqual(data);
  });

  it('renders HTML without the optional parts', async () => {
    const html = await previewResponse(data, null).text();
    expect(html).toContain('<h1>https://h.example.test/abc</h1>');
    expect(html).not.toContain('Created');
    expect(html.match(/<img /g)).toHaveLength(1);
    expect(jsonLd(html).data).toEqual({
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      url: data.shortUrl,
      significantLink: DEST,
    });
  });

  it('does not render a non-http image', async () => {
    const html = await previewResponse(
      { ...data, image: 'javascript:alert(1)' },
      null,
    ).text();
    expect(html).not.toContain('javascript:');
    expect(html.match(/<img /g)).toHaveLength(1);
  });
});

describe('QR code', () => {
  it('serves the SVG for the short URL', async () => {
    const host = await seeded();
    const { res, points } = await call(`https://${host}/7YpFM7+qr`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/svg+xml');
    expect(res.headers.get('cache-control')).toBe('public, max-age=86400');
    const body = await res.text();
    expect(body.startsWith('<svg')).toBe(true);
    expect(body).toBe(
      renderSVG(`https://${host}/7YpFM7`, { ecc: 'M', border: 2 }),
    );
    expect(points).toHaveLength(0);
  });

  it('differs per slug', async () => {
    const host = await seeded();
    await seedLink({ hostname: host, slug: 'other', destination: DEST });
    const a = await (await call(`https://${host}/7YpFM7+qr`)).res.text();
    const b = await (await call(`https://${host}/other+qr`)).res.text();
    expect(a).not.toBe(b);
  });

  it('answers 404 for an unknown or unavailable link', async () => {
    const host = await seeded({ startsAt: '2999-01-01T00:00:00Z' });
    const scheduled = (await call(`https://${host}/7YpFM7+qr`)).res;
    expect(scheduled.status).toBe(404);
    expect(scheduled.headers.get('cache-control')).toBe('no-store');
    expect((await call(`https://${host}/nope+qr`)).res.status).toBe(404);
  });
});
