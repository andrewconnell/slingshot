import { isHttpUrl, normalizeHostname } from '@andrewconnell/slingshot-core';
import { base64 } from '../encoding';

// Fetches a destination's OpenGraph data, and an OpenGraph image for a
// preview, bounded in time, redirects and bytes, and refusing private
// and special hosts on every hop (ADR 0015). Neither throws: a failure
// returns empty data and a reason.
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

export async function discard(res: Response): Promise<void> {
  // A body that cannot be cancelled is not worth failing a fetch over.
  await res.body?.cancel().catch(() => {});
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

export type HopFailure = 'blocked_url' | 'network' | 'status' | 'too_many_redirects';

const DNS_FAILURE = /dns|name not resolved|could not resolve|getaddrinfo|enotfound/i;

export type HopOutcome =
  | { kind: 'response'; response: Response; url: string; status: number }
  | {
      kind:
        | 'blocked_url'
        | 'too_many_redirects'
        | 'missing_location'
        | 'bad_location'
        | 'redirect_loop'
        | 'network';
      /** The last response's status, null when there was none. */
      status: number | null;
      /** A thrown fetch whose message looks like a DNS failure. */
      dns?: boolean;
    };

/**
 * The request loop every outbound fetch shares (ADR 0015): manual
 * redirects, at most OG_MAX_REDIRECTS, each hop's URL checked with
 * isFetchableUrl first, no cookies, a fixed User-Agent. Returns the
 * first non-redirect response of any status, whose body the caller
 * reads or cancels; else a failure, with every redirect body cancelled.
 * A thrown fetch becomes 'network' and its error is dropped, because
 * its message can carry the URL; only whether it looked like a DNS
 * failure is kept. With `detectLoops`, a URL seen twice ends the chain.
 */
export async function followHops(
  start: string,
  signal: AbortSignal,
  accept: string,
  opts: { detectLoops?: boolean } = {},
): Promise<HopOutcome> {
  let url = start;
  let status: number | null = null;
  const visited = new Set<string>();
  try {
    for (let hop = 0; hop <= OG_MAX_REDIRECTS; hop++) {
      if (!isFetchableUrl(url)) return { kind: 'blocked_url', status };
      if (opts.detectLoops) {
        if (visited.has(new URL(url).href)) return { kind: 'redirect_loop', status };
        visited.add(new URL(url).href);
      }
      const res = await fetch(url, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'user-agent': OG_USER_AGENT, accept },
        signal,
      });
      if (!REDIRECT_STATUSES.has(res.status)) {
        return { kind: 'response', response: res, url, status: res.status };
      }
      status = res.status;
      await discard(res);
      const location = res.headers.get('location');
      if (location === null) return { kind: 'missing_location', status };
      try {
        url = new URL(location, url).href;
      } catch {
        return { kind: 'bad_location', status };
      }
    }
    return { kind: 'too_many_redirects', status };
  } catch (err) {
    return {
      kind: 'network',
      status: null,
      dns: DNS_FAILURE.test(err instanceof Error ? err.message : ''),
    };
  }
}

/**
 * Fetches `start` under followHops and returns the final 2xx response,
 * whose body the caller reads or cancels, and its URL; else a failure
 * reason, with every other body cancelled.
 */
export async function fetchFinal(
  start: string,
  signal: AbortSignal,
  accept: string,
): Promise<{ response: Response; url: string } | HopFailure> {
  const out = await followHops(start, signal, accept);
  switch (out.kind) {
    case 'response':
      if (!out.response.ok) {
        await discard(out.response);
        return 'status';
      }
      return { response: out.response, url: out.url };
    case 'missing_location':
      return 'status';
    case 'bad_location':
    case 'blocked_url':
      return 'blocked_url';
    case 'too_many_redirects':
      return 'too_many_redirects';
    default:
      return 'network';
  }
}

// Races `work` against the timeout; on timeout the signal aborts, which
// cancels a request or body read in flight.
export async function withTimeout<T>(
  work: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T | 'timeout'> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve('timeout');
    }, timeoutMs);
  });
  const outcome = await Promise.race([work(controller.signal), timedOut]);
  clearTimeout(timer);
  return outcome;
}

type Outcome = OgData | OgFailure;

// Fetches the page and parses it. Every error, including a failing
// body, becomes a failure reason; the error itself is dropped.
async function follow(start: string, signal: AbortSignal): Promise<Outcome> {
  const final = await fetchFinal(start, signal, ACCEPT);
  if (typeof final === 'string') return final;
  const { response: res, url } = final;
  try {
    if (!isHtml(res)) {
      await discard(res);
      return 'not_html';
    }
    const text = res.body === null ? '' : await readCapped(res.body, signal);
    return await parseOpenGraph(text, url);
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
  const outcome = await withTimeout(
    (signal) => follow(url, signal),
    opts.timeoutMs ?? OG_TIMEOUT_MS,
  );
  if (typeof outcome === 'string') {
    console.warn('slingshot: og fetch failed', { reason: outcome });
    return { og: { ...EMPTY_OG }, failure: outcome };
  }
  return { og: outcome, failure: null };
}

export type OgImageFailure =
  | 'blocked_url'
  | 'timeout'
  | 'network'
  | 'status'
  | 'not_image'
  | 'too_large'
  | 'too_many_redirects';

export interface OgImage {
  /** The final URL, after redirects. */
  url: string;
  dataUrl: string;
}

export const OG_IMAGE_MAX_BYTES = 524288;
export const OG_IMAGE_TYPES: readonly string[] = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
];

const IMAGE_ACCEPT = 'image/png,image/jpeg,image/gif,image/webp;q=0.9,*/*;q=0.1';

// The type the first bytes are, among OG_IMAGE_TYPES, or null. SVG,
// HTML and anything else have no signature here.
function sniffImage(bytes: Uint8Array): string | null {
  const starts = (sig: readonly number[], at = 0) =>
    bytes.length >= at + sig.length && sig.every((b, i) => bytes[at + i] === b);
  const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts(ascii('GIF87a')) || starts(ascii('GIF89a'))) return 'image/gif';
  if (starts(ascii('RIFF')) && starts(ascii('WEBP'), 8)) return 'image/webp';
  return null;
}

// Reads the whole body when it is at most OG_IMAGE_MAX_BYTES, else
// cancels the stream and returns null. Never holds more than the cap
// plus one chunk. A timeout cancels the stream too.
async function readBytesCapped(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): Promise<Uint8Array | null> {
  const reader = body.getReader();
  const onAbort = () => void reader.cancel();
  signal.addEventListener('abort', onAbort, { once: true });
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > OG_IMAGE_MAX_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

// Fetches an image under the page fetch's hop rules. Accepts only a PNG,
// JPEG, GIF or WebP whose Content-Type and first bytes agree, so a lying
// Content-Type cannot pass SVG or HTML off as an image.
async function followImage(
  start: string,
  signal: AbortSignal,
): Promise<OgImage | OgImageFailure> {
  const final = await fetchFinal(start, signal, IMAGE_ACCEPT);
  if (typeof final === 'string') return final;
  const { response: res, url } = final;
  try {
    const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (!OG_IMAGE_TYPES.includes(type)) {
      await discard(res);
      return 'not_image';
    }
    if (Number(res.headers.get('content-length') ?? 0) > OG_IMAGE_MAX_BYTES) {
      await discard(res);
      return 'too_large';
    }
    const bytes = res.body === null ? new Uint8Array() : await readBytesCapped(res.body, signal);
    if (bytes === null) return 'too_large';
    if (sniffImage(bytes) !== type) return 'not_image';
    return { url, dataUrl: `data:${type};base64,${base64(bytes)}` };
  } catch {
    return 'network';
  }
}

/**
 * Fetches an OpenGraph image as a data URL, for a preview only: it is
 * never stored. Never throws: on failure it returns the reason and logs
 * only the reason.
 */
export async function fetchOgImage(
  url: string,
  opts: { timeoutMs?: number } = {},
): Promise<{ image: OgImage | null; failure: OgImageFailure | null }> {
  const outcome = await withTimeout(
    (signal) => followImage(url, signal),
    opts.timeoutMs ?? OG_TIMEOUT_MS,
  );
  if (typeof outcome === 'string') {
    console.warn('slingshot: og image fetch failed', { reason: outcome });
    return { image: null, failure: outcome };
  }
  return { image: outcome, failure: null };
}
