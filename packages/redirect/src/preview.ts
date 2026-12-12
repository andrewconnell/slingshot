import type { LinkRecord } from '@andrewconnell/slingshot-core';
import { escapeHtml, httpUrlOrNull } from './html';
import { mergeQuery } from './resolve';
import type { Resolution } from './resolve';
import { json } from './responses';

/** What the preview page, and its JSON form, say about a link. */
export interface PreviewData {
  shortUrl: string;
  destination: string;
  title: string | null;
  description: string | null;
  image: string | null;
  createdAt: string | null;
  qrUrl: string;
}

/** True when Accept names `application/json` and not `text/html`. */
export function wantsJson(accept: string | null): boolean {
  const types = (accept ?? '')
    .split(',')
    .map((part) => part.split(';')[0]!.trim().toLowerCase());
  return types.includes('application/json') && !types.includes('text/html');
}

export function previewData(
  hostname: string,
  slug: string,
  record: LinkRecord,
  resolution: Exclude<Resolution, { kind: 'unavailable' }>,
): PreviewData {
  const shortUrl = `https://${hostname}/${slug}`;
  const active = resolution.kind === 'active';
  return {
    shortUrl,
    destination: active
      ? mergeQuery(record.destination, record.utm, '')
      : resolution.url,
    title: record.title ?? null,
    description: (active && record.og?.description) || null,
    image: (active && httpUrlOrNull(record.og?.image)) || null,
    createdAt: record.createdAt ?? null,
    qrUrl: `${shortUrl}+qr`,
  };
}

const CSP =
  "default-src 'none'; img-src 'self' https: data:; style-src 'unsafe-inline'";

// `<` becomes < so no value can close the script element.
function jsonLd(data: PreviewData, image: string | null): string {
  const doc = {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    url: data.shortUrl,
    name: data.title,
    description: data.description,
    dateCreated: data.createdAt,
    image,
    significantLink: data.destination,
  };
  const present = Object.fromEntries(
    Object.entries(doc).filter(([, value]) => value !== null),
  );
  return JSON.stringify(present).replaceAll('<', '\\u003c');
}

function previewHtml(data: PreviewData): string {
  const image = httpUrlOrNull(data.image ?? undefined);
  const heading = escapeHtml(data.title ?? data.shortUrl);
  const destination = escapeHtml(data.destination);
  const body = [
    `<h1>${heading}</h1>`,
    `<p><a href="${destination}">${destination}</a></p>`,
  ];
  if (data.description) body.push(`<p>${escapeHtml(data.description)}</p>`);
  if (image) {
    body.push(`<p><img src="${escapeHtml(image)}" alt="" width="320"></p>`);
  }
  if (data.createdAt) {
    body.push(
      `<p>Created <time datetime="${escapeHtml(data.createdAt)}">` +
        `${escapeHtml(data.createdAt.slice(0, 10))}</time></p>`,
    );
  }
  body.push(
    `<p><img src="${escapeHtml(data.qrUrl)}" alt="QR code for ` +
      `${escapeHtml(data.shortUrl)}" width="200" height="200"></p>`,
  );
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="robots" content="noindex">' +
    `<title>${heading}</title>` +
    '<style>body{font-family:system-ui,sans-serif;max-width:40rem;' +
    'margin:2rem auto;padding:0 1rem;overflow-wrap:anywhere}</style>' +
    `<script type="application/ld+json">${jsonLd(data, image)}</script>` +
    `</head><body>${body.join('')}</body></html>`
  );
}

export function previewResponse(
  data: PreviewData,
  accept: string | null,
): Response {
  if (wantsJson(accept)) {
    return json(data, { vary: 'Accept', 'x-robots-tag': 'noindex' });
  }
  return new Response(previewHtml(data), {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': CSP,
      vary: 'Accept',
      'x-robots-tag': 'noindex',
    },
  });
}
