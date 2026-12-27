// robots.txt and sitemap.xml. The site is one page, so the sitemap has
// one URL; the robots.txt Content-Signal comes from site.yml
// (`contentSignal`), so flipping a signal is a one-line content change.
import type { SiteData } from "../content/types.ts";
import { absolute, escapeHtml } from "./urls.ts";

export function renderRobots({ meta }: SiteData): string {
  return [
    `Sitemap: ${absolute(meta.url, "sitemap.xml")}`,
    "",
    "# Content-Signal (draft-romm-aipref-contentsignals) states how the",
    "# content may be used. `Allow: /` is load-bearing: RFC 9309 defines a",
    "# group as a user-agent line followed by rules, and a parser that does",
    "# not know Content-Signal discards it, so without this line the group",
    "# would have no rules at all.",
    "User-agent: *",
    `Content-Signal: ${meta.contentSignal}`,
    "Allow: /",
    "",
  ].join("\n");
}

export function renderSitemap({ meta }: SiteData): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    "  <url>",
    `    <loc>${escapeHtml(meta.url)}</loc>`,
    "  </url>",
    "</urlset>",
    "",
  ].join("\n");
}
