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
  | 'expired-url-without-expiry'
  | 'unparsable-date'
  | 'redirect-type-unsupported';

export type DomainFeature =
  | 'case-insensitive'
  | 'domain-cloaking'
  | 'domain-tracking-integration'
  | 'prevent-scraping';

/** Shown for a domain with `domain-tracking-integration`. */
export const TRACKING_WARNING =
  "short.io serves this domain's links as tracking pages, which hide their redirect status. Clear the domain's tracking fields in short.io before verify --via to check it.";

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

/**
 * short.io's root link (`""`) and catch-all link (`*`). They never
 * import: the Slingshot domain's `rootDestination` and `fallback` serve
 * those requests.
 */
export function isCoveredSlug(slug: string | null): boolean {
  return slug === '' || slug === '*';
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

const ISO_8601 =
  /^(\d{4})-(\d{2})-(\d{2})(?:T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/;

/** True when the year, month and day name a real calendar day. */
function isCalendarDay(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/**
 * An ISO timestamp from an ISO 8601 string or from epoch milliseconds.
 * Anything looser (`Date` accepts "Jan 1 2027" and "2027-02-30") is
 * treated as unparsable.
 */
function isoOrNull(x: unknown): string | null {
  let ms: number;
  if (typeof x === 'number') {
    ms = x;
  } else if (typeof x === 'string') {
    const match = ISO_8601.exec(x);
    if (match === null) return null;
    if (!isCalendarDay(Number(match[1]), Number(match[2]), Number(match[3]))) {
      return null;
    }
    ms = Date.parse(x);
  } else {
    return null;
  }
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

const REDIRECT_TYPES = [301, 302, 307, 308] as const;

/** Only an integer, as a number or a string of digits only. */
function redirectTypeOf(x: unknown): ShortioLink['redirectType'] {
  let n: unknown = x;
  if (typeof x === 'string') n = /^\d+$/.test(x) ? Number(x) : null;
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
  unparsableDate: boolean,
  redirectTypeUnsupported: boolean,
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
    ['unparsable-date', unparsableDate],
    ['redirect-type-unsupported', redirectTypeUnsupported],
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
  const createdAt = isoOrNull(x.createdAt);
  // a date that is present but refused must not pass as an absent one
  const unparsableDate =
    (x.expiresAt != null && expiresAt === null) ||
    (x.createdAt != null && createdAt === null);
  const redirectType = redirectTypeOf(x.redirectType);
  // a present type #4 lacks would silently become 302
  const redirectTypeUnsupported = x.redirectType != null && redirectType === null;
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
    redirectType,
    expiresAt,
    expiredURL,
    createdAt,
    features: linkFeatures(
      x,
      x.originalURL,
      expiresAt,
      expiredURL,
      unparsableDate,
      redirectTypeUnsupported,
    ),
  };
}
