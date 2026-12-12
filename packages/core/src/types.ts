export type RedirectStatus = 301 | 302 | 307 | 308;

export type UtmKey = 'source' | 'medium' | 'campaign' | 'term' | 'content';

export interface LinkOg {
  title?: string;
  description?: string;
  image?: string;
  siteName?: string;
}

/**
 * KV value for `link:<hostname>:<slug>`.
 *
 * Versioning: adding an optional field keeps v: 1. Removing, renaming
 * or changing the meaning of a field bumps v, and readers treat an
 * unknown v as a cache miss. The redirect Worker writes records too,
 * so it must understand a new v before the admin Worker writes one.
 */
export interface LinkRecord {
  v: 1;
  id: string;
  destination: string;
  status: RedirectStatus;
  title?: string;
  createdAt?: string;
  utm?: Partial<Record<UtmKey, string>>;
  startsAt?: string;
  expiresAt?: string;
  expiredDestination?: string;
  ogPassthrough: boolean;
  og?: LinkOg;
}

/** KV value for `domain:<hostname>`. */
export interface DomainRecord {
  v: 1;
  id: string;
  rootDestination?: string;
  fallback: { kind: 'redirect'; url: string } | { kind: 'not-found' };
}

const STATUSES: readonly number[] = [301, 302, 307, 308];
const UTM_KEYS: readonly UtmKey[] = [
  'source',
  'medium',
  'campaign',
  'term',
  'content',
];
const OG_KEYS = ['title', 'description', 'image', 'siteName'] as const;
// ISO 8601 date-time with an explicit offset
const ISO_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

// Writers store the normalized href (`new URL(x).href`). Anything with a
// character outside printable ASCII is rejected: it would be sent raw in
// a Location header, and the URL parser silently drops tab, CR and LF.
const PRINTABLE_ASCII = /^[\x21-\x7E]+$/;

export function isHttpUrl(x: unknown): x is string {
  if (typeof x !== 'string' || !PRINTABLE_ASCII.test(x)) return false;
  try {
    const { protocol } = new URL(x);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * True for an ISO 8601 date-time with an offset whose calendar and
 * clock fields are real: `2026-02-30` (which Date.parse rolls over to
 * March) and `T24:00` are rejected.
 */
export function isIsoDate(x: unknown): x is string {
  if (typeof x !== 'string' || Number.isNaN(Date.parse(x))) return false;
  const m = ISO_DATE_TIME.exec(x);
  if (!m) return false;
  const [year, month, day, hour, minute, second] = m
    .slice(1, 7)
    .map((part) => Number(part ?? 0)) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (hour > 23 || minute > 59 || second > 59) return false;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/**
 * Copy the listed string-valued keys, skipping unknown keys; null if
 * a listed key is not a string.
 */
function pickStrings<K extends string>(
  x: unknown,
  keys: readonly K[],
): Partial<Record<K, string>> | null {
  if (!isRecord(x)) return null;
  const out: Partial<Record<K, string>> = {};
  for (const key of keys) {
    const value = x[key];
    if (value === undefined) continue;
    if (typeof value !== 'string') return null;
    out[key] = value;
  }
  return out;
}

/** Narrow untrusted KV data to a LinkRecord, or null. */
export function parseLinkRecord(json: unknown): LinkRecord | null {
  if (!isRecord(json)) return null;
  const {
    v,
    id,
    destination,
    status,
    ogPassthrough,
    utm,
    startsAt,
    expiresAt,
    expiredDestination,
    og,
    title,
    createdAt,
  } = json;
  if (v !== 1) return null;
  if (typeof id !== 'string') return null;
  if (!isHttpUrl(destination)) return null;
  if (typeof status !== 'number' || !STATUSES.includes(status)) return null;
  if (typeof ogPassthrough !== 'boolean') return null;

  const record: LinkRecord = {
    v: 1,
    id,
    destination,
    status: status as RedirectStatus,
    ogPassthrough,
  };
  if (utm !== undefined) {
    const picked = pickStrings(utm, UTM_KEYS);
    if (!picked) return null;
    if (Object.keys(picked).length > 0) record.utm = picked;
  }
  if (title !== undefined) {
    if (typeof title !== 'string') return null;
    record.title = title;
  }
  if (createdAt !== undefined) {
    if (!isIsoDate(createdAt)) return null;
    record.createdAt = createdAt;
  }
  if (startsAt !== undefined) {
    if (!isIsoDate(startsAt)) return null;
    record.startsAt = startsAt;
  }
  if (expiresAt !== undefined) {
    if (!isIsoDate(expiresAt)) return null;
    record.expiresAt = expiresAt;
  }
  if (expiredDestination !== undefined) {
    if (!isHttpUrl(expiredDestination)) return null;
    record.expiredDestination = expiredDestination;
  }
  if (og !== undefined) {
    const picked = pickStrings(og, OG_KEYS);
    if (!picked) return null;
    if (Object.keys(picked).length > 0) record.og = picked;
  }
  return record;
}

/** Narrow untrusted KV data to a DomainRecord, or null. */
export function parseDomainRecord(json: unknown): DomainRecord | null {
  if (!isRecord(json)) return null;
  const { v, id, rootDestination, fallback } = json;
  if (v !== 1) return null;
  if (typeof id !== 'string') return null;
  if (!isRecord(fallback)) return null;

  let parsedFallback: DomainRecord['fallback'];
  if (fallback.kind === 'not-found') {
    parsedFallback = { kind: 'not-found' };
  } else if (fallback.kind === 'redirect' && isHttpUrl(fallback.url)) {
    parsedFallback = { kind: 'redirect', url: fallback.url };
  } else {
    return null;
  }

  const record: DomainRecord = { v: 1, id, fallback: parsedFallback };
  if (rootDestination !== undefined) {
    if (!isHttpUrl(rootDestination)) return null;
    record.rootDestination = rootDestination;
  }
  return record;
}
