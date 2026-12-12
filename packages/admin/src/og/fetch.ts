import { isHttpUrl, normalizeHostname } from '@andrewconnell/slingshot-core';

// Fetches a destination's OpenGraph data, bounded in time, redirects
// and bytes, and refusing private and special hosts on every hop (ADR
// 0015). It never throws: a failure returns empty data and a reason.
// Hostnames that resolve to a private address are left to the
// platform's global_fetch_strictly_public flag.

export interface OgData {
  title: string | null;
  description: string | null;
  image: string | null;
  siteName: string | null;
}

export type OgFailure =
  | 'blocked_url'
  | 'timeout'
  | 'network'
  | 'status'
  | 'not_html'
  | 'too_many_redirects';

export const EMPTY_OG: Readonly<OgData> = Object.freeze({
  title: null,
  description: null,
  image: null,
  siteName: null,
});

export const OG_TIMEOUT_MS = 5000;
export const OG_MAX_BYTES = 262144;
export const OG_MAX_REDIRECTS = 5;
export const OG_USER_AGENT =
  'SlingshotBot/1.0 (+https://github.com/andrewconnell/slingshot)';

const ACCEPT = 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1';
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const IPV4 = /^\d+\.\d+\.\d+\.\d+$/;
const NUMERIC_LAST_LABEL = /(^|\.)\d+$/;
// Four dot- or dash-separated octets inside a name, as wildcard DNS
// services use (127.0.0.1.nip.io, 10-0-0-1.sslip.io).
const EMBEDDED_IPV4 =
  /(^|[.-])\d{1,3}([.-])\d{1,3}\2\d{1,3}\2\d{1,3}([.-]|$)/;
const SPECIAL_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.home.arpa',
  '.invalid',
  '.onion',
];

/**
 * Whether the fetcher may request `url`: http(s), no credentials,
 * default ports, and a public-looking DNS name (no IP literal, single
 * label, special-use suffix or embedded IPv4 address). The hostname is
 * checked after the URL parser's normalization (hex and integer IPv4
 * forms become dotted) and after normalizeHostname (trailing dot).
 */
export function isFetchableUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (parsed.username !== '' || parsed.password !== '') return false;
  if (parsed.port !== '' && parsed.port !== '80' && parsed.port !== '443') {
    return false;
  }
  // normalizeHostname strips one trailing dot; any other empty label
  // (localhost.., foo..bar.com) is refused, so a suffix check cannot be
  // dodged with extra dots.
  const host = normalizeHostname(parsed.hostname);
  return !(
    host.split('.').includes('') ||
    host.startsWith('[') ||
    IPV4.test(host) ||
    !host.includes('.') ||
    NUMERIC_LAST_LABEL.test(host) ||
    host === 'localhost' ||
    SPECIAL_SUFFIXES.some((suffix) => host.endsWith(suffix)) ||
    EMBEDDED_IPV4.test(host)
  );
}

const META_KEYS = new Set([
  'og:title',
  'og:description',
  'og:image',
  'og:image:url',
  'og:image:secure_url',
  'og:site_name',
  'twitter:title',
  'twitter:description',
  'twitter:image',
  'twitter:image:src',
  'description',
]);
const IMAGE_KEYS = [
  'og:image',
  'og:image:secure_url',
  'og:image:url',
  'twitter:image',
  'twitter:image:src',
];
const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};
const ENTITY = /&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|(amp|lt|gt|quot|apos|nbsp));/g;

// String.fromCodePoint throws on these, so they stay as written.
function fromCodePoint(entity: string, cp: number): string {
  if (cp === 0 || (cp >= 0xd800 && cp <= 0xdfff) || cp > 0x10ffff) {
    return entity;
  }
  return String.fromCodePoint(cp);
}

function decodeEntities(s: string): string {
  return s.replace(
    ENTITY,
    (entity, dec: string | undefined, hex: string | undefined, name: string) => {
      if (dec !== undefined) return fromCodePoint(entity, Number.parseInt(dec, 10));
      if (hex !== undefined) return fromCodePoint(entity, Number.parseInt(hex, 16));
      return NAMED_ENTITIES[name];
    },
  );
}

// Entities decoded, whitespace collapsed and trimmed; blank → null.
function clean(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const s = decodeEntities(raw).replace(/\s+/g, ' ').trim();
  return s === '' ? null : s;
}

// Cuts to `max` UTF-16 units without leaving half a surrogate pair.
function cut(s: string | null, max: number): string | null {
  if (s === null) return null;
  const out = s.slice(0, max);
  return /[\ud800-\udbff]$/.test(out) ? out.slice(0, -1) : out;
}

function resolveImage(raw: string | null, baseUrl: string): string | null {
  if (raw === null) return null;
  let href: string;
  try {
    href = new URL(raw, baseUrl).href;
  } catch {
    return null;
  }
  return isHttpUrl(href) && href.length <= 2048 ? href : null;
}

/**
 * Reads OpenGraph data from `html`, with twitter:* and then
 * <title> / <meta name="description"> as fallbacks. A relative image
 * resolves against `baseUrl`.
 */
export async function parseOpenGraph(
  html: string,
  baseUrl: string,
): Promise<OgData> {
  const metas = new Map<string, string>();
  let titles = 0;
  let titleText = '';
  const rewriter = new HTMLRewriter()
    .on('meta', {
      element(el) {
        const key = (
          el.getAttribute('property') ?? el.getAttribute('name')
        )?.toLowerCase();
        const content = el.getAttribute('content');
        if (key === undefined || content === null) return;
        if (META_KEYS.has(key) && !metas.has(key)) metas.set(key, content);
      },
    })
    .on('title', {
      element() {
        titles++;
      },
      text(chunk) {
        if (titles === 1) titleText += chunk.text;
      },
    });
  await rewriter.transform(new Response(html)).arrayBuffer();

  const value = (key: string) => clean(metas.get(key));
  const title =
    value('og:title') ??
    value('twitter:title') ??
    clean(titles > 0 ? titleText : undefined);
  const description =
    value('og:description') ?? value('twitter:description') ?? value('description');
  const imageKey = IMAGE_KEYS.find((key) => value(key) !== null);
  return {
    title: cut(title, 300),
    description: cut(description, 1000),
    image: resolveImage(imageKey === undefined ? null : value(imageKey), baseUrl),
    siteName: cut(value('og:site_name'), 200),
  };
}

async function discard(res: Response): Promise<void> {
  await res.body?.cancel();
}

function isHtml(res: Response): boolean {
  const type = (res.headers.get('content-type') ?? '').trim().toLowerCase();
  return type.startsWith('text/html') || type.startsWith('application/xhtml+xml');
}

// Reads at most OG_MAX_BYTES, then cancels the rest of the stream. A
// timeout cancels it too, so a stalled body holds no connection.
async function readCapped(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): Promise<string> {
  const reader = body.getReader();
  const onAbort = () => void reader.cancel();
  signal.addEventListener('abort', onAbort, { once: true });
  const decoder = new TextDecoder('utf-8');
  let text = '';
  let received = 0;
  try {
    while (received < OG_MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value.subarray(0, OG_MAX_BYTES - received);
      received += chunk.byteLength;
      text += decoder.decode(chunk, { stream: true });
    }
    await reader.cancel();
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  return text + decoder.decode();
}

type Outcome = OgData | OgFailure;

// The request loop. Every error, including a thrown fetch, becomes a
// failure reason; the error itself is dropped, because its message can
// carry the URL.
async function follow(start: string, signal: AbortSignal): Promise<Outcome> {
  let url = start;
  try {
    for (let hop = 0; hop <= OG_MAX_REDIRECTS; hop++) {
      if (!isFetchableUrl(url)) return 'blocked_url';
      const res = await fetch(url, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'user-agent': OG_USER_AGENT, accept: ACCEPT },
        signal,
      });
      if (REDIRECT_STATUSES.has(res.status)) {
        await discard(res);
        const location = res.headers.get('location');
        if (location === null) return 'status';
        try {
          url = new URL(location, url).href;
        } catch {
          return 'blocked_url';
        }
        continue;
      }
      if (!res.ok) {
        await discard(res);
        return 'status';
      }
      if (!isHtml(res)) {
        await discard(res);
        return 'not_html';
      }
      const text = res.body === null ? '' : await readCapped(res.body, signal);
      return await parseOpenGraph(text, url);
    }
    return 'too_many_redirects';
  } catch {
    return 'network';
  }
}

/**
 * Fetches `url` and parses its OpenGraph data. Never throws: on failure
 * it returns empty data and the reason, and logs only the reason.
 */
export async function fetchOpenGraph(
  url: string,
  opts: { timeoutMs?: number } = {},
): Promise<{ og: OgData; failure: OgFailure | null }> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timedOut = new Promise<OgFailure>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve('timeout');
    }, opts.timeoutMs ?? OG_TIMEOUT_MS);
  });
  const outcome = await Promise.race([follow(url, controller.signal), timedOut]);
  clearTimeout(timer);
  if (typeof outcome === 'string') {
    console.warn('slingshot: og fetch failed', { reason: outcome });
    return { og: { ...EMPTY_OG }, failure: outcome };
  }
  return { og: outcome, failure: null };
}
