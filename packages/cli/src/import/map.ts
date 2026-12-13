import { isValidSlug } from '@andrewconnell/slingshot-core/slug';
import type { ApiLink } from '../slingshot/types.ts';
import type { LinkFeature, ShortioLink } from '../shortio/types.ts';

/** In the order the checks run. */
export type SkipReason =
  | 'no-slug'
  | 'invalid-slug'
  | 'destination-not-http'
  | 'unparsable-date'
  | 'password'
  | 'special-page';

export type ImportWarning = LinkFeature | 'title-truncated' | 'tags-dropped';

export type ImportOutcome =
  | 'created'
  | 'updated'
  | 'unchanged'
  | 'skipped'
  | 'failed';

export interface ImportReport {
  version: 1;
  domain: string;
  generatedAt: string;
  counts: Record<ImportOutcome, number>;
  links: {
    idString: string;
    slug: string | null;
    outcome: ImportOutcome;
    linkId?: string;
    reason?: string;
    warnings?: ImportWarning[];
  }[];
  orphans: { linkId: string; shortioId: string; slug: string }[];
}

// #4's limits (`src/service/schemas.ts`, `src/links/schemas.ts`)
export const MAX_TITLE = 500;
export const MAX_TAG = 64;
export const MAX_TAGS = 20;

// features that stop a link from being imported, so they are not
// warnings
const SKIPPING: readonly LinkFeature[] = [
  'destination-not-http',
  'unparsable-date',
  'password',
  'special-page',
];

const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * Trimmed tags without empties or duplicates, first-seen order. A tag
 * #4 would refuse (over 64 characters, a control character) and any
 * past the 20th are dropped and reported, so one bad tag does not fail
 * the whole link. Deduplicating first keeps the list under #4's
 * `max(20)`, which counts duplicates.
 */
export function cleanTags(tags: string[]): { tags: string[]; dropped: boolean } {
  const unique = [...new Set(tags.map((tag) => tag.trim()))].filter(
    (tag) => tag !== '',
  );
  const usable = unique.filter((tag) => tag.length <= MAX_TAG && !CONTROL.test(tag));
  const kept = usable.slice(0, MAX_TAGS);
  return { tags: kept, dropped: kept.length < unique.length };
}

/** The first 500 UTF-16 code units, never splitting a surrogate pair. */
export function cutTitle(title: string | null): {
  title: string | null;
  cut: boolean;
} {
  if (title === null || title.length <= MAX_TITLE) return { title, cut: false };
  const last = title.charCodeAt(MAX_TITLE - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? MAX_TITLE - 1 : MAX_TITLE;
  return { title: title.slice(0, end), cut: true };
}

/** What #4 stores for a URL. Only for values that parse. */
export function hrefOf(url: string): string {
  return new URL(url).href;
}

// `expiredURL` is not checked at parse time, so a value `new URL`
// refuses must not stop the run; it compares as itself and #4 refuses it
function hrefOrSelf(url: string): string {
  try {
    return hrefOf(url);
  } catch {
    return url;
  }
}

const UTM_NAMES = ['source', 'medium', 'campaign', 'term', 'content'] as const;

function skipReason(link: ShortioLink): SkipReason | null {
  if (link.slug === null) return 'no-slug';
  if (!isValidSlug(link.slug)) return 'invalid-slug';
  const has = (feature: LinkFeature): boolean => link.features.includes(feature);
  if (has('destination-not-http')) return 'destination-not-http';
  if (has('unparsable-date')) return 'unparsable-date';
  if (has('password')) return 'password';
  if (has('special-page')) return 'special-page';
  return null;
}

/** The expired destination #4 would hold: none without an expiry. */
function expiredDestinationOf(link: ShortioLink): string | null {
  return link.expiresAt === null ? null : link.expiredURL;
}

export function toCreateBody(
  link: ShortioLink,
  hostname: string,
  og: 'fetch' | 'skip',
):
  | { ok: true; body: Record<string, unknown>; warnings: ImportWarning[] }
  | { ok: false; reason: SkipReason } {
  const reason = skipReason(link);
  if (reason !== null) return { ok: false, reason };
  const warnings: ImportWarning[] = link.features.filter(
    (feature) => !SKIPPING.includes(feature),
  );
  const title = cutTitle(link.title);
  const tags = cleanTags(link.tags);
  if (title.cut) warnings.push('title-truncated');
  if (tags.dropped) warnings.push('tags-dropped');

  // only keys that have a value: #4 treats a present key as explicit
  const body: Record<string, unknown> = {
    domain: hostname,
    slug: link.slug,
    destination: link.originalURL,
  };
  if (title.title !== null) body.title = title.title;
  if (tags.tags.length > 0) body.tags = tags.tags;
  const utm = Object.fromEntries(
    UTM_NAMES.flatMap((name) => {
      const value = link.utm[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );
  if (Object.keys(utm).length > 0) body.utm = utm;
  if (link.redirectType !== null) body.status = link.redirectType;
  if (link.expiresAt !== null) body.expiresAt = link.expiresAt;
  const expired = expiredDestinationOf(link);
  if (expired !== null) body.expiredDestination = expired;
  if (link.createdAt !== null) body.createdAt = link.createdAt;
  body.source = 'shortio-import';
  body.shortioId = link.idString;
  // a domain default template must not add tags, UTMs or an expiry
  body.template = null;
  body.openGraph = og;
  return { ok: true, body, warnings };
}

function sameList(a: string[], b: string[]): boolean {
  const left = [...a].sort();
  const right = [...b].sort();
  return left.length === right.length && left.every((x, i) => x === right[i]);
}

/**
 * The PATCH that makes `existing` match short.io, or `null` when it
 * already does. Values are compared as #4 stores them, not as short.io
 * spells them, so an unchanged link is never rewritten.
 */
export function toUpdateBody(
  link: ShortioLink,
  existing: ApiLink,
  og: 'fetch' | 'skip',
): Record<string, unknown> | null {
  const body: Record<string, unknown> = {};
  if (link.slug !== null && link.slug !== existing.slug) body.slug = link.slug;
  if (hrefOrSelf(link.originalURL) !== existing.destination) {
    body.destination = link.originalURL;
    if (og === 'skip') body.openGraph = 'skip';
  }
  const title = cutTitle(link.title).title;
  if (title !== (existing.title === '' ? null : existing.title)) {
    body.title = title;
  }
  const tags = cleanTags(link.tags).tags;
  if (!sameList(tags, existing.tags)) body.tags = tags;
  const status = link.redirectType ?? 302;
  if (status !== existing.status) body.status = status;
  const utm: Record<string, string | null> = {};
  for (const name of UTM_NAMES) {
    const value = link.utm[name] ?? null;
    if (value !== existing.utm[name]) utm[name] = value;
  }
  if (Object.keys(utm).length > 0) body.utm = utm;
  if (link.expiresAt !== existing.expiresAt) body.expiresAt = link.expiresAt;
  // #4 checks the merged row, so clearing the expiry clears this too
  const expired = expiredDestinationOf(link);
  const expiredHref = expired === null ? null : hrefOrSelf(expired);
  if (expiredHref !== existing.expiredDestination) {
    body.expiredDestination = expired;
  }
  return Object.keys(body).length === 0 ? null : body;
}
