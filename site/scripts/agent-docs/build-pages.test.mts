import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  HOME,
  MAX_PAGES,
  parseSitemap,
  sectionOf,
  selectPages,
  sitemapUrlFor,
  stride,
  toConfigYaml,
} from './build-pages.mts';

const ORIGIN = 'https://example.test';
const u = (path: string): string => `${ORIGIN}${path}`;

/** A <urlset> sitemap around the given paths. */
function sitemap(paths: string[]): string {
  const urls = paths.map((p) => `<url><loc>${u(p)}</loc><lastmod>2026-12-01</lastmod></url>`);
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>`;
}

test('parseSitemap returns every <loc>, deduped, in order', () => {
  assert.deepEqual(parseSitemap(sitemap(['/b/', '/a/', '/b/'])), [u('/b/'), u('/a/')]);
});

test('parseSitemap decodes XML entities and trims whitespace', () => {
  const xml = `<urlset><url><loc>\n  ${u('/q/?a=1&amp;b=2')}  \n</loc></url></urlset>`;
  assert.deepEqual(parseSitemap(xml), [u('/q/?a=1&b=2')]);
});

test('parseSitemap rejects an empty urlset', () => {
  assert.throws(() => parseSitemap('<urlset></urlset>'), /no <loc> entries/);
});

test('parseSitemap rejects a sitemap index', () => {
  const xml = `<sitemapindex><sitemap><loc>${u('/en/sitemap.xml')}</loc></sitemap></sitemapindex>`;
  assert.throws(() => parseSitemap(xml), /sitemapindex/);
});

test('sitemapUrlFor tolerates a trailing slash', () => {
  assert.equal(sitemapUrlFor(ORIGIN), `${ORIGIN}/sitemap.xml`);
  assert.equal(sitemapUrlFor(`${ORIGIN}/`), `${ORIGIN}/sitemap.xml`);
});

test('sectionOf is the first path segment, home for the root', () => {
  assert.equal(sectionOf(u('/')), HOME);
  assert.equal(sectionOf(u('/docs/')), 'docs');
  assert.equal(sectionOf(u('/docs/a/b/')), 'docs');
});

test('stride picks n evenly spaced items starting at 0', () => {
  assert.deepEqual(stride([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 3), [0, 3, 6]);
  assert.deepEqual(stride([0, 1], 3), [0, 1]);
  assert.deepEqual(stride([0, 1], 0), []);
});

test('a one-page sitemap yields the home page, tagged home', () => {
  assert.deepEqual(selectPages(parseSitemap(sitemap(['/']))), [{ url: u('/'), tag: HOME }]);
});

test('a small sitemap is taken whole, sorted and tagged by section', () => {
  const pages = selectPages(parseSitemap(sitemap(['/docs/b/', '/', '/docs/a/'])));
  assert.deepEqual(pages, [
    { url: u('/'), tag: HOME },
    { url: u('/docs/a/'), tag: 'docs' },
    { url: u('/docs/b/'), tag: 'docs' },
  ]);
});

test('a sitemap over MAX_PAGES is cut to a deterministic stride', () => {
  const paths = Array.from({ length: MAX_PAGES * 3 }, (_, i) => `/p/${String(i).padStart(4, '0')}/`);
  const urls = parseSitemap(sitemap(paths));
  const pages = selectPages(urls);
  assert.equal(pages.length, MAX_PAGES);
  assert.equal(pages[0]?.url, u('/p/0000/'));
  assert.equal(pages[1]?.url, u('/p/0003/'));
  assert.deepEqual(selectPages([...urls].reverse()), pages);
});

test('toConfigYaml emits a quoted url and tagged pages list', () => {
  const yaml = toConfigYaml(ORIGIN, [{ url: u('/a: b/'), tag: 'x' }]);
  assert.equal(
    yaml,
    ['url: "https://example.test"', 'pages:', '  - url: "https://example.test/a: b/"', '    tag: "x"', ''].join('\n'),
  );
});
