// Builds the afdocs curated page list for the agent-friendly docs scan
// (scripts/verify-agent-friendly-docs.sh) from the target's sitemap.xml.
//
// Used two ways:
//   - imported: parseSitemap / selectPages / toConfigYaml
//   - CLI:      node scripts/agent-docs/build-pages.mts \
//                 --url <origin> --out <file.yml>
//
// The product site is one page, so there is one mode: every sitemap
// URL, each tagged with its section (first path segment, `home` for the
// root), which gives afdocs a score per section (`scoring.tagScores`)
// and the report its per-page detail. A sitemap longer than MAX_PAGES
// (pointing the scan at a bigger site) is cut to an evenly spaced,
// deterministic stride over its sorted URLs, so a run stays short.

import { writeFileSync } from 'node:fs';
import { exit, stderr } from 'node:process';
import { parseArgs } from 'node:util';

export const MAX_PAGES = 50;
export const HOME = 'home';
export interface Page {
  url: string;
  tag: string;
}

/** Decodes the five XML entities; `&amp;` last so `&amp;lt;` stays `&lt;`. */
function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Unique `<loc>` URLs of a flat `<urlset>` sitemap, in document order. */
export function parseSitemap(xml: string): string[] {
  if (/<sitemapindex[\s>]/.test(xml)) {
    throw new Error('sitemap is a <sitemapindex>; only a flat <urlset> is supported');
  }
  const urls = [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => decodeXml(m[1] as string));
  if (urls.length === 0) throw new Error('sitemap has no <loc> entries');
  return [...new Set(urls)];
}

/** The sitemap address for a scan origin; tolerates a trailing slash. */
export function sitemapUrlFor(url: string): string {
  return `${url.replace(/\/+$/, '')}/sitemap.xml`;
}

/** First path segment, or HOME for the root. */
export function sectionOf(url: string): string {
  return new URL(url).pathname.split('/').filter(Boolean)[0] ?? HOME;
}

/** `n` evenly spaced items from `list`, starting at index 0. */
export function stride<T>(list: T[], n: number): T[] {
  if (n <= 0) return [];
  if (list.length <= n) return [...list];
  return Array.from({ length: n }, (_, i) => list[Math.floor((i * list.length) / n)] as T);
}

/** Every URL (or a stride of `max` of them), sorted and tagged by section. */
export function selectPages(urls: string[], max: number = MAX_PAGES): Page[] {
  return stride([...urls].sort(), max).map((url) => ({ url, tag: sectionOf(url) }));
}

/**
 * afdocs config YAML. JSON strings are valid YAML double-quoted
 * scalars, so JSON.stringify quotes safely without a YAML dependency.
 */
export function toConfigYaml(url: string, pages: Page[]): string {
  const q = (s: string): string => JSON.stringify(s);
  return [
    `url: ${q(url)}`,
    'pages:',
    ...pages.flatMap((p) => [`  - url: ${q(p.url)}`, `    tag: ${q(p.tag)}`]),
    '',
  ].join('\n');
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      url: { type: 'string' },
      out: { type: 'string' },
    },
  });
  if (!values.url || !values.out) {
    throw new Error('usage: build-pages.mts --url <origin> --out <file.yml>');
  }
  const sitemapUrl = sitemapUrlFor(values.url);
  const res = await fetch(sitemapUrl);
  if (!res.ok) throw new Error(`GET ${sitemapUrl} returned HTTP ${res.status}`);
  const urls = parseSitemap(await res.text());
  const pages = selectPages(urls);
  writeFileSync(values.out, toConfigYaml(values.url, pages));
  const sections = new Set(pages.map((p) => p.tag)).size;
  stderr.write(
    `build-pages: ${pages.length} of ${urls.length} sitemap URLs across ${sections} sections -> ${values.out}\n`,
  );
}

if (import.meta.main) {
  main().catch((err: unknown) => {
    stderr.write(`build-pages: ${(err as Error).message}\n`);
    exit(1);
  });
}
