import { describe, expect, it } from 'vitest';
import { call, freshHost, seedDomain, seedLink } from './helpers';

const DEST = 'https://example.com/dest';
const SLACK = 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)';
const GOOGLEBOT =
  'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const OG = {
  title: 'T & <b>',
  description: 'D',
  image: 'https://example.com/i.png',
  siteName: 'S',
};

async function seeded(
  opts: Partial<Parameters<typeof seedLink>[0]> = {},
): Promise<string> {
  const host = freshHost();
  await seedDomain({ hostname: host });
  await seedLink({
    hostname: host,
    slug: 'abc',
    destination: DEST,
    utm: { source: 'x' },
    og: OG,
    ogPassthrough: true,
    ...opts,
  });
  return host;
}

const ua = (value: string) => ({ headers: { 'user-agent': value } });

describe('OpenGraph passthrough', () => {
  it('serves the page to a preview bot and records it', async () => {
    const host = await seeded();
    const { res, points } = await call(`https://${host}/abc`, ua(SLACK));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await res.text();
    const url = 'https://example.com/dest?utm_source=x';
    expect(html).toContain(
      '<meta property="og:title" content="T &amp; &lt;b&gt;">',
    );
    expect(html).toContain(`<link rel="canonical" href="${url}">`);
    expect(html).toContain(
      `<meta http-equiv="refresh" content="0; url=${url}">`,
    );
    expect(html).toContain(`<meta property="og:url" content="${url}">`);
    expect(html).toContain('<meta property="og:description" content="D">');
    expect(html).toContain(
      '<meta property="og:image" content="https://example.com/i.png">',
    );
    expect(html).toContain('<meta property="og:site_name" content="S">');
    expect(html).toContain(
      '<meta name="twitter:card" content="summary_large_image">',
    );
    expect(html).toContain(
      '<meta name="twitter:title" content="T &amp; &lt;b&gt;">',
    );
    expect(points).toHaveLength(1);
    expect(points[0]!.blobs![3]).toBe('passthrough');
    expect(points[0]!.blobs![9]).toBe('preview');
  });

  it('uses the summary card without an image', async () => {
    const host = await seeded({ og: { title: 'T' } });
    const html = await (
      await call(`https://${host}/abc`, ua(SLACK))
    ).res.text();
    expect(html).toContain('<meta name="twitter:card" content="summary">');
    expect(html).not.toContain('og:image');
  });

  it('drops a non-http image', async () => {
    const host = await seeded({
      og: { title: 'T', image: 'javascript:alert(1)' },
    });
    const html = await (
      await call(`https://${host}/abc`, ua(SLACK))
    ).res.text();
    expect(html).not.toContain('og:image');
    expect(html).not.toContain('javascript');
  });

  it.each([
    ['a search crawler', GOOGLEBOT, {}],
    ['a human', CHROME, {}],
    ['a preview bot with passthrough off', SLACK, { ogPassthrough: false }],
    ['a preview bot without an og title', SLACK, { og: { description: 'D' } }],
  ])('redirects %s', async (_name, agent, opts) => {
    const host = await seeded(opts);
    const { res, points } = await call(`https://${host}/abc`, ua(agent));
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(
      'https://example.com/dest?utm_source=x',
    );
    expect(points[0]!.blobs![3]).toBe('redirect');
  });

  it('redirects a preview bot on an expired link to the expired destination', async () => {
    const host = await seeded({
      expiresAt: '2020-01-01T00:00:00Z',
      expiredDestination: 'https://example.com/gone',
    });
    const { res, points } = await call(`https://${host}/abc`, ua(SLACK));
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://example.com/gone');
    expect(points[0]!.blobs![3]).toBe('expired');
  });
});
