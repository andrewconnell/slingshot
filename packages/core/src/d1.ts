import { normalizeHostname } from './kv';
import { parseDomainRecord, parseLinkRecord } from './types';
import type { DomainRecord, LinkRecord } from './types';

/** The `link` columns the redirect Worker reads, as D1 returns them. */
export interface LinkRow {
  id: string;
  destination: string;
  title: string | null;
  status: number;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_term: string | null;
  utm_content: string | null;
  starts_at: string | null;
  expires_at: string | null;
  expired_destination: string | null;
  og_title: string | null;
  og_description: string | null;
  og_image: string | null;
  og_site_name: string | null;
  og_title_override: string | null;
  og_description_override: string | null;
  og_image_override: string | null;
  og_site_name_override: string | null;
  og_passthrough: number;
  created_at: string;
}

/** The `domain` columns the redirect Worker reads, as D1 returns them. */
export interface DomainRow {
  id: string;
  root_destination: string | null;
  fallback_kind: string;
  fallback_url: string | null;
}

const LINK_SQL = `SELECT link.id, link.destination, link.title, link.status,
  link.utm_source, link.utm_medium, link.utm_campaign, link.utm_term,
  link.utm_content, link.starts_at, link.expires_at,
  link.expired_destination, link.og_title, link.og_description,
  link.og_image, link.og_site_name, link.og_title_override,
  link.og_description_override, link.og_image_override,
  link.og_site_name_override, link.og_passthrough, link.created_at
FROM link JOIN domain ON domain.id = link.domain_id
WHERE domain.hostname = ?1 AND link.slug = ?2`;

const DOMAIN_SQL = `SELECT id, root_destination, fallback_kind, fallback_url
FROM domain WHERE hostname = ?1`;

/**
 * Look up a link by hostname and slug. The hostname is normalized; the
 * slug is bound unchanged because slugs are case-sensitive.
 */
export function findLinkRow(
  db: D1Database,
  hostname: string,
  slug: string,
): Promise<LinkRow | null> {
  return db
    .prepare(LINK_SQL)
    .bind(normalizeHostname(hostname), slug)
    .first<LinkRow>();
}

/** Look up a domain by hostname, which is normalized first. */
export function findDomainRow(
  db: D1Database,
  hostname: string,
): Promise<DomainRow | null> {
  return db
    .prepare(DOMAIN_SQL)
    .bind(normalizeHostname(hostname))
    .first<DomainRow>();
}

/**
 * Map a link row to the KV record shape, or null when the row fails
 * the record's validation (for example a non-http destination).
 */
export function linkRecordFromRow(row: LinkRow): LinkRecord | null {
  const built: Record<string, unknown> = {
    v: 1,
    id: row.id,
    destination: row.destination,
    status: row.status,
    ogPassthrough: row.og_passthrough === 1,
    createdAt: row.created_at,
  };
  if (row.title !== null) built.title = row.title;
  if (row.starts_at !== null) built.startsAt = row.starts_at;
  if (row.expires_at !== null) built.expiresAt = row.expires_at;
  if (row.expired_destination !== null) {
    built.expiredDestination = row.expired_destination;
  }

  const utm = compact({
    source: row.utm_source,
    medium: row.utm_medium,
    campaign: row.utm_campaign,
    term: row.utm_term,
    content: row.utm_content,
  });
  if (utm) built.utm = utm;

  const og = compact({
    title: row.og_title_override ?? row.og_title,
    description: row.og_description_override ?? row.og_description,
    image: row.og_image_override ?? row.og_image,
    siteName: row.og_site_name_override ?? row.og_site_name,
  });
  if (og) built.og = og;

  return parseLinkRecord(built);
}

/** Map a domain row to the KV record shape, or null when invalid. */
export function domainRecordFromRow(row: DomainRow): DomainRecord | null {
  const built: Record<string, unknown> = {
    v: 1,
    id: row.id,
    fallback:
      row.fallback_kind === 'redirect'
        ? { kind: 'redirect', url: row.fallback_url }
        : { kind: 'not-found' },
  };
  if (row.root_destination !== null) {
    built.rootDestination = row.root_destination;
  }
  return parseDomainRecord(built);
}

/** The non-null entries of `fields`, or undefined when all are null. */
function compact(
  fields: Record<string, string | null>,
): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== null) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
