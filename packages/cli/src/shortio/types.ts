import { parseHostnameArg } from '../config.ts';
import { isObj, type Obj } from '../json.ts';

export type LinkFeature =
  | 'password'
  | 'device-targeting'
  | 'ab-split'
  | 'language-targeting'
  | 'geo-country'
  | 'geo-region'
  | 'cloaking'
  | 'special-page'
  | 'clicks-limit'
  | 'ttl'
  | 'skip-query-string'
  | 'tracking-integration'
  | 'archived'
  | 'destination-not-http'
  | 'expired-url-without-expiry';

export type DomainFeature =
  | 'case-insensitive'
  | 'domain-cloaking'
  | 'domain-tracking-integration'
  | 'prevent-scraping';

export interface ShortioDomain {
  id: number;
  hostname: string;
  features: DomainFeature[];
}

export interface ShortioLink {
  idString: string;
  slug: string | null;
  originalURL: string;
  title: string | null;
  tags: string[];
  utm: Partial<Record<'source' | 'medium' | 'campaign' | 'term' | 'content', string>>;
  redirectType: 301 | 302 | 307 | 308 | null;
  expiresAt: string | null;
  expiredURL: string | null;
  createdAt: string | null;
  features: LinkFeature[];
}

function nonEmpty(x: unknown): x is string {
  return typeof x === 'string' && x !== '';
}

function hasIntegration(o: Obj, keys: readonly string[]): boolean {
  return keys.some((key) => nonEmpty(o[key]));
}

const DOMAIN_INTEGRATIONS = [
  'integrationGA',
  'integrationFB',
  'integrationTT',
  'integrationAdroll',
  'integrationGTM',
] as const;

export function parseShortioDomain(x: unknown): ShortioDomain | null {
  if (!isObj(x)) return null;
  const { id } = x;
  if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) return null;
  if (typeof x.hostname !== 'string') return null;
  let hostname: string;
  try {
    hostname = parseHostnameArg(x.hostname);
  } catch {
    return null;
  }
  const features: DomainFeature[] = [];
  if (x.caseSensitive === false) features.push('case-insensitive');
  if (x.cloaking === true) features.push('domain-cloaking');
  if (hasIntegration(x, DOMAIN_INTEGRATIONS)) {
    features.push('domain-tracking-integration');
  }
  if (x.preventScraping === 'all') features.push('prevent-scraping');
  return { id, hostname, features };
}

/** An ISO timestamp from epoch milliseconds or a parseable string. */
function isoOrNull(x: unknown): string | null {
  if (typeof x !== 'number' && typeof x !== 'string') return null;
  const ms = typeof x === 'number' ? x : Date.parse(x);
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

const REDIRECT_TYPES = [301, 302, 307, 308] as const;

function redirectTypeOf(x: unknown): ShortioLink['redirectType'] {
  const n = typeof x === 'string' ? Number(x) : x;
  return REDIRECT_TYPES.find((type) => type === n) ?? null;
}

const UTM_KEYS = [
  ['source', 'utmSource'],
  ['medium', 'utmMedium'],
  ['campaign', 'utmCampaign'],
  ['term', 'utmTerm'],
  ['content', 'utmContent'],
] as const;

/**
 * #4's HttpUrl refuses a control character or surrounding spaces before
 * parsing, and `new URL` would silently strip them.
 */
function destinationIsNotHttp(url: string): boolean {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(url) || url !== url.trim()) return true;
  try {
    const { protocol } = new URL(url);
    return protocol !== 'http:' && protocol !== 'https:';
  } catch {
    return true;
  }
}

function linkFeatures(
  x: Obj,
  originalURL: string,
  expiresAt: string | null,
  expiredURL: string | null,
): LinkFeature[] {
  const present = (key: string): boolean => x[key] != null;
  const checks: [LinkFeature, boolean][] = [
    ['password', nonEmpty(x.password) || x.hasPassword === true],
    ['device-targeting', nonEmpty(x.iphoneURL) || nonEmpty(x.androidURL)],
    [
      'ab-split',
      nonEmpty(x.splitURL) ||
        (Array.isArray(x.splitURLV2) && x.splitURLV2.length > 0),
    ],
    [
      'language-targeting',
      isObj(x.languages) && Object.keys(x.languages).length > 0,
    ],
    ['cloaking', x.cloaking === true],
    ['special-page', present('pageType')],
    ['clicks-limit', typeof x.clicksLimit === 'number'],
    ['ttl', present('ttl')],
    ['skip-query-string', x.skipQS === true],
    [
      'tracking-integration',
      Object.entries(x).some(
        ([key, value]) => key.startsWith('integration') && nonEmpty(value),
      ),
    ],
    ['archived', x.archived === true],
    ['destination-not-http', destinationIsNotHttp(originalURL)],
    ['expired-url-without-expiry', expiredURL !== null && expiresAt === null],
  ];
  return checks.filter(([, on]) => on).map(([feature]) => feature);
}

export function parseShortioLink(x: unknown): ShortioLink | null {
  if (!isObj(x)) return null;
  if (!nonEmpty(x.idString) || typeof x.originalURL !== 'string') return null;
  let slug: string | null = null;
  if (nonEmpty(x.displayPath)) slug = x.displayPath;
  else if (typeof x.path === 'string') slug = x.path;
  const utm: ShortioLink['utm'] = {};
  for (const [name, key] of UTM_KEYS) {
    const value = x[key];
    if (nonEmpty(value)) utm[name] = value;
  }
  const expiresAt = isoOrNull(x.expiresAt);
  const expiredURL = nonEmpty(x.expiredURL) ? x.expiredURL : null;
  return {
    idString: x.idString,
    slug,
    originalURL: x.originalURL,
    title: nonEmpty(x.title) ? x.title : null,
    tags: Array.isArray(x.tags)
      ? x.tags.filter((tag): tag is string => typeof tag === 'string')
      : [],
    utm,
    redirectType: redirectTypeOf(x.redirectType),
    expiresAt,
    expiredURL,
    createdAt: isoOrNull(x.createdAt),
    features: linkFeatures(x, x.originalURL, expiresAt, expiredURL),
  };
}
