import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { version } from '../../../package.json';
import { prefersMarkdown } from '../src/web/home';
import { ORIGIN } from './helpers/oauth';

function get(path: string, init: RequestInit = {}): Promise<Response> {
  return exports.default.fetch(`${ORIGIN}${path}`, init);
}

// The targets of RFC 8288 links in a Link header, keyed by rel.
function linkTargets(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(/,\s*(?=<)/)) {
    const m = /^<([^>]+)>;\s*rel="([^"]+)"/.exec(part);
    if (m) out[m[2]] = m[1];
  }
  return out;
}

describe('home page', () => {
  it('serves HTML with landmarks, one h1 and the version', async () => {
    const res = await get('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    const html = await res.text();
    expect(html).toContain('<html lang="en">');
    expect(html).toMatch(/<title>[^<]+<\/title>/);
    expect(html.match(/<h1>/g)).toHaveLength(1);
    for (const tag of ['<header>', '<main>', '<footer>']) expect(html).toContain(tag);
    expect(html).toContain(version);
    expect(html).toContain(`${ORIGIN}/mcp`);
  });

  it('uses the strict page headers, cacheable, varying by Accept', async () => {
    const res = await get('/');
    expect(res.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=300');
    expect(res.headers.get('Vary')).toBe('Accept');
  });

  it('carries site identity as JSON-LD', async () => {
    const html = await (await get('/')).text();
    const m = /<script type="application\/ld\+json">([^<]*)<\/script>/.exec(html);
    expect(m).not.toBeNull();
    const ld = JSON.parse(m![1]) as { '@context': string; '@graph': { '@type': string; '@id': string }[] };
    expect(ld['@context']).toBe('https://schema.org');
    expect(ld['@graph'].map((n) => n['@type'])).toEqual(['WebSite', 'SoftwareApplication']);
    expect(ld['@graph'].every((n) => n['@id'].startsWith(`${ORIGIN}/#`))).toBe(true);
  });

  it('links the discovery documents in a Link header, each answering 200', async () => {
    const links = linkTargets((await get('/')).headers.get('Link'));
    expect(links).toEqual({
      'api-catalog': `${ORIGIN}/.well-known/api-catalog`,
      'service-desc': `${ORIGIN}/openapi.json`,
      'service-doc': 'https://github.com/andrewconnell/slingshot#readme',
      describedby: `${ORIGIN}/.well-known/mcp/server-card.json`,
    });
    for (const [rel, url] of Object.entries(links)) {
      if (rel === 'service-doc') continue;
      expect((await get(new URL(url).pathname)).status, url).toBe(200);
    }
  });

  it('answers HEAD with the same headers and no body', async () => {
    const res = await get('/', { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(res.headers.get('Link')).toContain('rel="api-catalog"');
    expect(await res.text()).toBe('');
  });

  it('serves Markdown when asked for it', async () => {
    const res = await get('/', { headers: { Accept: 'text/markdown' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8');
    expect(res.headers.get('Vary')).toBe('Accept');
    expect(res.headers.get('Link')).toContain('rel="service-desc"');
    const md = await res.text();
    expect(md.startsWith('# ')).toBe(true);
    expect(md).toContain(`${ORIGIN}/mcp`);
  });
});

describe('prefersMarkdown', () => {
  it.each<[string | undefined, boolean]>([
    [undefined, false],
    ['', false],
    ['*/*', false],
    ['text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', false],
    ['text/markdown', true],
    ['text/markdown, text/html;q=0.5', true],
    ['text/html, text/markdown;q=0.9', false],
    ['text/html;q=0.5, text/markdown', true],
    ['text/markdown;q=0', false],
    ['TEXT/MARKDOWN', true],
    ['text/markdown,,', true],
    ['text/markdown;q=abc, text/html;q=0.1', false],
    ['text/*, text/markdown;q=0.9', false],
  ])('%s → %s', (accept, expected) => {
    expect(prefersMarkdown(accept)).toBe(expected);
  });
});

describe('llms.txt', () => {
  it('is Markdown with an H1, a summary and links that answer', async () => {
    const res = await get('/llms.txt');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=300');
    const text = await res.text();
    const lines = text.split('\n');
    expect(lines[0]).toBe('# Slingshot');
    expect(lines.find((l) => l.startsWith('> '))).toBeDefined();
    const urls = [...text.matchAll(/\]\((https:\/\/[^)]+)\)/g)].map((m) => m[1]);
    const own = urls.filter((u) => u.startsWith(`${ORIGIN}/`));
    expect(own.length).toBeGreaterThanOrEqual(4);
    expect(text).toContain(`\`${ORIGIN}/mcp\``);
    for (const url of own) {
      expect((await get(new URL(url).pathname)).status, url).toBe(200);
    }
  });
});

describe('robots.txt', () => {
  it('names every user agent and keeps crawlers off sign-in and the API', async () => {
    const res = await get('/robots.txt');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
    const lines = (await res.text()).split('\n');
    expect(lines[0]).toBe('User-agent: *');
    for (const path of ['/api/', '/authorize', '/oauth/']) expect(lines).toContain(`Disallow: ${path}`);
    expect(lines).toContain('Allow: /');
    expect(lines).toContain(`Sitemap: ${ORIGIN}/sitemap.xml`);
  });
});

describe('sitemap.xml', () => {
  it('lists the public pages, each answering 200', async () => {
    const res = await get('/sitemap.xml');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/xml; charset=utf-8');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=300');
    const xml = await res.text();
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(locs).toEqual([`${ORIGIN}/`, `${ORIGIN}/llms.txt`]);
    for (const loc of locs) expect((await get(new URL(loc).pathname)).status, loc).toBe(200);
  });
});

describe('near paths', () => {
  it.each(['/index.html', '/llms.txt/', '/robots.txt/', '/sitemap.xml/', '/home'])('%s stays a JSON 404', async (path) => {
    const res = await get(path);
    expect(res.status).toBe(404);
    expect(res.headers.get('Content-Type')).toContain('application/json');
  });
});
