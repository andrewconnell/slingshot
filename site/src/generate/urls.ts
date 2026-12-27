/** Resolves a content href (absolute, `#fragment` or site path) against the site URL. */
export function absolute(siteUrl: string, href: string): string {
  return new URL(href, siteUrl).href;
}

/** Rewrites every inline Markdown link `[label](href)` in text to an absolute URL, and drops its `{rel=nofollow}` marker. */
export function absoluteLinks(siteUrl: string, text: string): string {
  return text.replace(/\[([^\]]+)\]\(([^)\s]+)\)(?:\{rel=nofollow\})?/g, (_, label: string, href: string) => `[${label}](${absolute(siteUrl, href)})`);
}

/** Escapes text for an HTML attribute value or text node. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Drops the inline Markdown markers, for plain-text fields such as meta descriptions. */
export function plainText(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)\s]+\)(?:\{rel=nofollow\})?/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1");
}
