// Fills the built index.html: the head tags, the hidden agent links and
// the prerendered app. Each marker must appear exactly once, so a
// template edit that drops one fails the build instead of shipping a
// page without its SEO or content.
import type { SiteData } from "../content/types.ts";
import { agentLinks, renderHead } from "./head.ts";

export const MARKERS = {
  head: "<!--app-head-->",
  body: "<!--app-body-->",
  html: "<!--app-html-->",
} as const;

function replaceOnce(html: string, marker: string, value: string): string {
  const at = html.indexOf(marker);
  if (at === -1 || html.indexOf(marker, at + 1) !== -1) {
    throw new Error(`index.html must contain ${marker} exactly once`);
  }
  // a function, so `$` in the value is never read as a replacement pattern
  return html.replace(marker, () => value);
}

export function renderPage(template: string, appHtml: string, data: SiteData): string {
  let html = template.replace(/<html lang="[^"]*"/, `<html lang="${data.meta.language}"`);
  html = replaceOnce(html, MARKERS.head, renderHead(data));
  html = replaceOnce(html, MARKERS.body, agentLinks(data));
  return replaceOnce(html, MARKERS.html, appHtml);
}
