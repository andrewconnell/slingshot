import { describe, expect, it } from 'vitest';
import { escapeHtml, httpUrlOrNull, passthroughPage } from '../src/html';

describe('escapeHtml', () => {
  it('escapes the five HTML-significant characters', () => {
    expect(escapeHtml(`a&<>"'`)).toBe('a&amp;&lt;&gt;&quot;&#39;');
  });
});

describe('httpUrlOrNull', () => {
  it.each([
    ['https://example.com/i.png', 'https://example.com/i.png'],
    ['http://example.com/', 'http://example.com/'],
    ['javascript:alert(1)', null],
    ['data:text/html,x', null],
    ['not a url', null],
    [undefined, null],
  ])('%j gives %j', (value, expected) => {
    expect(httpUrlOrNull(value)).toBe(expected);
  });
});

describe('passthroughPage', () => {
  it('serves a title-only page without optional tags', async () => {
    const res = passthroughPage('https://example.com/d', { title: 'T' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-security-policy')).toBe(
      "default-src 'none'",
    );
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    const html = await res.text();
    expect(html).toContain('<meta property="og:title" content="T">');
    expect(html).toContain('<meta name="twitter:card" content="summary">');
    expect(html).toContain('<meta name="twitter:title" content="T">');
    expect(html).not.toContain('og:description');
    expect(html).not.toContain('og:image');
    expect(html).not.toContain('og:site_name');
    expect(html).not.toContain('twitter:description');
    expect(html).not.toContain('twitter:image');
  });

  it('escapes hostile values in text and attributes', async () => {
    const hostile = `"><script>x</script>&'`;
    const html = await passthroughPage(`https://example.com/?a=${hostile}`, {
      title: hostile,
      description: hostile,
      siteName: hostile,
      image: 'https://example.com/i.png?"<>&',
    }).text();
    expect(html).not.toContain('<script>');
    expect(html).toContain(
      '&quot;&gt;&lt;script&gt;x&lt;/script&gt;&amp;&#39;',
    );
    expect(html).not.toMatch(/content="[^"]*"[^">]*>[^<]*"><script/);
  });
});

describe('passthroughPage destination attributes', () => {
  it('puts the escaped hostile URL in the canonical and refresh tags', async () => {
    const hostile = `https://example.com/?a="><script>x</script>&'`;
    const escaped = escapeHtml(hostile);
    const html = await passthroughPage(hostile, { title: 'T' }).text();
    expect(html).toContain(`<link rel="canonical" href="${escaped}">`);
    expect(html).toContain(
      `<meta http-equiv="refresh" content="0; url=${escaped}">`,
    );
  });
});
