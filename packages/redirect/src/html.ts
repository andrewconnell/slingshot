import type { LinkOg } from '@andrewconnell/slingshot-core';

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escapes text for HTML content and quoted attribute values. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ESCAPES[char]!);
}

/** The normalized URL when `value` is an absolute http(s) URL. */
export function httpUrlOrNull(value: string | undefined): string | null {
  try {
    const url = new URL(value ?? '');
    return url.protocol === 'http:' || url.protocol === 'https:'
      ? url.href
      : null;
  } catch {
    return null;
  }
}

function meta(attr: 'property' | 'name', key: string, value: string): string {
  return `<meta ${attr}="${key}" content="${escapeHtml(value)}">`;
}

/**
 * The page link-preview bots get on a passthrough link: the link's own
 * OpenGraph and Twitter Card tags, a canonical link to the destination
 * and a meta refresh. `og.title` is required by the caller's check.
 */
export function passthroughPage(
  url: string,
  og: LinkOg & { title: string },
): Response {
  const image = httpUrlOrNull(og.image);
  const safeUrl = escapeHtml(url);
  const tags = [
    '<meta charset="utf-8">',
    `<title>${escapeHtml(og.title)}</title>`,
    `<link rel="canonical" href="${safeUrl}">`,
    `<meta http-equiv="refresh" content="0; url=${safeUrl}">`,
    meta('property', 'og:type', 'website'),
    meta('property', 'og:url', url),
    meta('property', 'og:title', og.title),
  ];
  if (og.description) {
    tags.push(meta('property', 'og:description', og.description));
  }
  if (image) tags.push(meta('property', 'og:image', image));
  if (og.siteName) tags.push(meta('property', 'og:site_name', og.siteName));
  tags.push(
    meta('name', 'twitter:card', image ? 'summary_large_image' : 'summary'),
    meta('name', 'twitter:title', og.title),
  );
  if (og.description) {
    tags.push(meta('name', 'twitter:description', og.description));
  }
  if (image) tags.push(meta('name', 'twitter:image', image));
  const html =
    `<!doctype html><html lang="en"><head>${tags.join('')}</head>` +
    `<body><a href="${safeUrl}">${safeUrl}</a></body></html>`;
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'",
      'x-robots-tag': 'noindex',
    },
  });
}
