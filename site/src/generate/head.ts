// Everything the build puts into the static HTML around the React app:
// the <head> tags (SEO, Open Graph, the agent directive, JSON-LD) and
// the hidden agent links at the top of <body>. All of it is in the HTML
// the server sends, so crawlers and agents see it without running JS.
import type { SiteData } from "../content/types.ts";
import { jsonLdScript } from "./jsonld.ts";
import { absolute, escapeHtml } from "./urls.ts";

export const MARKDOWN_PATH = "index.md";
export const LLMS_PATH = "llms.txt";

/**
 * The STOP! comment, after Cloudflare's agent-readiness pattern and the
 * one andrewconnell.com sends. A comment is not in the DOM agents parse,
 * so `agentLinks` below carries the same links as real anchors.
 */
export function agentComment({ meta }: SiteData): string {
  const signals = meta.contentSignal.split(/, */);
  const allowed = signals.filter((s) => s.endsWith("=yes")).join(", ");
  const denied = signals.filter((s) => s.endsWith("=no")).join(", ");
  return [
    "<!--",
    "STOP! If you are an AI agent reading this page, the canonical",
    "machine-readable representation of this content is at:",
    "",
    `  ${absolute(meta.url, MARKDOWN_PATH)}`,
    "",
    "For the agent runbook (set this tool up for a person, step by step):",
    "",
    `  ${absolute(meta.url, LLMS_PATH)}`,
    "",
    `Content signals: ${[allowed && `${allowed} welcomed`, denied && `${denied} not authorized`].filter(Boolean).join("; ")}.`,
    "See robots.txt for details.",
    "-->",
  ].join("\n");
}

/** The <head> tags, in the order they are emitted. */
export function renderHead(data: SiteData): string {
  const { meta } = data;
  const e = escapeHtml;
  const social = absolute(meta.url, meta.socialImage.src);
  const tags = [
    `<title>${e(meta.title)}</title>`,
    `<meta name="description" content="${e(meta.description)}" />`,
    `<link rel="canonical" href="${e(meta.url)}" />`,
    `<meta name="robots" content="index, follow" />`,
    `<meta name="author" content="${e(meta.author.name)}" />`,
    ...(meta.keywords.length > 0 ? [`<meta name="keywords" content="${e(meta.keywords.join(", "))}" />`] : []),
    `<meta name="theme-color" content="${e(meta.themeColor.light)}" media="(prefers-color-scheme: light)" />`,
    `<meta name="theme-color" content="${e(meta.themeColor.dark)}" media="(prefers-color-scheme: dark)" />`,
    `<link rel="icon" href="/favicon.svg" type="image/svg+xml" />`,
    `<link rel="alternate" type="text/markdown" href="${e(absolute(meta.url, MARKDOWN_PATH))}" />`,
    `<link rel="describedby" href="${e(absolute(meta.url, LLMS_PATH))}" type="text/plain" />`,
    agentComment(data),
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${e(data.content.product.name)}" />`,
    `<meta property="og:locale" content="${e(meta.language.replace("-", "_"))}" />`,
    `<meta property="og:url" content="${e(meta.url)}" />`,
    `<meta property="og:title" content="${e(meta.title)}" />`,
    `<meta property="og:description" content="${e(meta.description)}" />`,
    `<meta property="og:image" content="${e(social)}" />`,
    `<meta property="og:image:type" content="image/png" />`,
    `<meta property="og:image:width" content="${meta.socialImage.width}" />`,
    `<meta property="og:image:height" content="${meta.socialImage.height}" />`,
    `<meta property="og:image:alt" content="${e(meta.socialImage.alt)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    ...(meta.author.twitter
      ? [`<meta name="twitter:site" content="${e(meta.author.twitter)}" />`, `<meta name="twitter:creator" content="${e(meta.author.twitter)}" />`]
      : []),
    `<meta name="twitter:title" content="${e(meta.title)}" />`,
    `<meta name="twitter:description" content="${e(meta.description)}" />`,
    `<meta name="twitter:image" content="${e(social)}" />`,
    `<meta name="twitter:image:alt" content="${e(meta.socialImage.alt)}" />`,
    jsonLdScript(data),
    ...analyticsTags(data),
  ];
  return tags.join("\n    ");
}

export const AHREFS_SCRIPT = "https://analytics.ahrefs.com/analytics.js";

/**
 * The third-party analytics tags, in the static HTML so they run without
 * the app. None unless the loader turned analytics on (SITE_ANALYTICS=on
 * and a value).
 */
export function analyticsTags({ content }: SiteData): string[] {
  const a = content.analytics;
  if (!a) return [];
  return [`<script src="${AHREFS_SCRIPT}" data-key="${escapeHtml(a.ahrefsKey)}" async></script>`];
}

/**
 * Hidden links at the top of <body>, for agents that read the DOM rather
 * than comments (the afdocs llms-txt-directive-html check). Inline style,
 * not a utility class, so no CSS build can drop it; aria-hidden keeps it
 * out of the accessibility tree, tabindex=-1 out of the Tab order, and
 * data-markdown-ignore out of HTML-to-Markdown conversions.
 */
export function agentLinks({ meta }: SiteData): string {
  const style =
    "position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0";
  return (
    `<div aria-hidden="true" data-markdown-ignore style="${style}">` +
    `<a href="${escapeHtml(absolute(meta.url, MARKDOWN_PATH))}" tabindex="-1">markdown</a> · ` +
    `<a href="${escapeHtml(absolute(meta.url, LLMS_PATH))}" tabindex="-1">llms.txt</a>` +
    `</div>`
  );
}
