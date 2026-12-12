import type { LinkRow } from '@andrewconnell/slingshot-core';
import type { ServiceContext } from '../service/context';
import { ApiFailure } from '../service/errors';
import type { Link } from './schemas';

// A link row with everything the API returns: core's LinkRow plus the
// admin-only columns, the domain's hostname and the tag names.
export interface AdminLinkRow extends LinkRow {
  domain_id: string;
  hostname: string;
  slug: string;
  health_status: string | null;
  health_http_status: number | null;
  health_checked_at: string | null;
  source: string;
  shortio_id: string | null;
  updated_at: string;
  tags: string[];
}

// Every link column, the hostname, and the tag names as a JSON array.
// The correlated json_group_array is an aggregate over zero or more
// rows, so a link without tags gives '[]' (never [null]).
export const LINK_COLUMNS = `l.id, l.domain_id, l.slug, l.destination, l.title, l.status,
  l.utm_source, l.utm_medium, l.utm_campaign, l.utm_term, l.utm_content,
  l.starts_at, l.expires_at, l.expired_destination,
  l.og_title, l.og_description, l.og_image, l.og_site_name,
  l.og_title_override, l.og_description_override, l.og_image_override,
  l.og_site_name_override, l.og_passthrough,
  l.health_status, l.health_http_status, l.health_checked_at,
  l.source, l.shortio_id, l.created_at, l.updated_at, d.hostname,
  (SELECT json_group_array(t.name) FROM link_tag lt JOIN tag t ON t.id = lt.tag_id
    WHERE lt.link_id = l.id) AS tags_json`;

export const LINK_FROM = 'FROM link l JOIN domain d ON d.id = l.domain_id';

function unexpectedShape(): Error {
  return new Error('link row has an unexpected shape');
}

// The one place a D1 link row is narrowed. A nullable column also
// accepts null.
function column(row: Record<string, unknown>, name: string, type: 'string'): string;
function column(
  row: Record<string, unknown>,
  name: string,
  type: 'string',
  nullable: true,
): string | null;
function column(row: Record<string, unknown>, name: string, type: 'number'): number;
function column(
  row: Record<string, unknown>,
  name: string,
  type: 'number',
  nullable: true,
): number | null;
function column(
  row: Record<string, unknown>,
  name: string,
  type: 'string' | 'number',
  nullable = false,
): string | number | null {
  const value = row[name];
  if (typeof value === type || (nullable && value === null)) {
    return value as string | number | null;
  }
  throw unexpectedShape();
}

function tagNames(text: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw unexpectedShape();
  }
  if (Array.isArray(parsed) && parsed.every((tag) => typeof tag === 'string')) {
    return parsed;
  }
  throw unexpectedShape();
}

// A row selected with LINK_COLUMNS, narrowed.
export function rowFromD1(raw: unknown): AdminLinkRow {
  if (typeof raw !== 'object' || raw === null) {
    throw unexpectedShape();
  }
  const row = raw as Record<string, unknown>;
  const text = (name: string) => column(row, name, 'string', true);
  return {
    id: column(row, 'id', 'string'),
    domain_id: column(row, 'domain_id', 'string'),
    hostname: column(row, 'hostname', 'string'),
    slug: column(row, 'slug', 'string'),
    destination: column(row, 'destination', 'string'),
    title: text('title'),
    status: column(row, 'status', 'number'),
    utm_source: text('utm_source'),
    utm_medium: text('utm_medium'),
    utm_campaign: text('utm_campaign'),
    utm_term: text('utm_term'),
    utm_content: text('utm_content'),
    starts_at: text('starts_at'),
    expires_at: text('expires_at'),
    expired_destination: text('expired_destination'),
    og_title: text('og_title'),
    og_description: text('og_description'),
    og_image: text('og_image'),
    og_site_name: text('og_site_name'),
    og_title_override: text('og_title_override'),
    og_description_override: text('og_description_override'),
    og_image_override: text('og_image_override'),
    og_site_name_override: text('og_site_name_override'),
    og_passthrough: column(row, 'og_passthrough', 'number'),
    health_status: text('health_status'),
    health_http_status: column(row, 'health_http_status', 'number', true),
    health_checked_at: text('health_checked_at'),
    source: column(row, 'source', 'string'),
    shortio_id: text('shortio_id'),
    created_at: column(row, 'created_at', 'string'),
    updated_at: column(row, 'updated_at', 'string'),
    tags: tagNames(column(row, 'tags_json', 'string')),
  };
}

// The API's view of a row. Pure: create and update build the row in
// memory and return toLink of it.
export function toLink(row: AdminLinkRow): Link {
  return {
    id: row.id,
    domain: row.hostname,
    slug: row.slug,
    shortUrl: `https://${row.hostname}/${row.slug}`,
    destination: row.destination,
    title: row.title,
    // the table's CHECK constraints keep status and source in range
    status: row.status as Link['status'],
    tags: [...row.tags].sort(),
    utm: {
      source: row.utm_source,
      medium: row.utm_medium,
      campaign: row.utm_campaign,
      term: row.utm_term,
      content: row.utm_content,
    },
    startsAt: row.starts_at,
    expiresAt: row.expires_at,
    expiredDestination: row.expired_destination,
    og: {
      title: row.og_title,
      description: row.og_description,
      image: row.og_image,
      siteName: row.og_site_name,
    },
    ogOverrides: {
      title: row.og_title_override,
      description: row.og_description_override,
      image: row.og_image_override,
      siteName: row.og_site_name_override,
    },
    ogPassthrough: row.og_passthrough === 1,
    health: {
      status: row.health_status,
      httpStatus: row.health_http_status,
      checkedAt: row.health_checked_at,
    },
    source: row.source as Link['source'],
    shortioId: row.shortio_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// The caller's link by id, or null when there is none or it is on
// another account's domain.
export async function findAccountLink(
  ctx: ServiceContext,
  id: string,
): Promise<AdminLinkRow | null> {
  const raw = await ctx.env.DB.prepare(
    `SELECT ${LINK_COLUMNS} ${LINK_FROM} WHERE l.id = ? AND d.account_id = ?`,
  )
    .bind(id, ctx.accountId)
    .first();
  return raw === null ? null : rowFromD1(raw);
}

export async function getLink(ctx: ServiceContext, id: string): Promise<Link> {
  const row = await findAccountLink(ctx, id);
  if (row === null) {
    throw new ApiFailure(404, 'not_found', 'No such link.');
  }
  return toLink(row);
}
