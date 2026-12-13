import { parsePath, type LinkRow } from '@andrewconnell/slingshot-core';
import { base64url, base64urlDecode } from '../encoding';
import type { ServiceContext } from '../service/context';
import { toD1Time } from '../service/d1-errors';
import { ApiFailure } from '../service/errors';
import { parseHostnameInput } from '../service/schemas';
import type { Link, LinkFilterInput, SearchQueryInput } from './schemas';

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

// The short URL of a link: the one place it is built.
export function shortUrlOf(hostname: string, slug: string): string {
  return `https://${hostname}/${slug}`;
}

// The API's view of a row. Pure: create and update build the row in
// memory and return toLink of it.
export function toLink(row: AdminLinkRow): Link {
  return {
    id: row.id,
    domain: row.hostname,
    slug: row.slug,
    shortUrl: shortUrlOf(row.hostname, row.slug),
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

export const linkNotFound = () => new ApiFailure(404, 'not_found', 'No such link.');

export async function getLink(ctx: ServiceContext, id: string): Promise<Link> {
  const row = await findAccountLink(ctx, id);
  if (row === null) {
    throw linkNotFound();
  }
  return toLink(row);
}

// A link by its short URL, read the way the redirect Worker reads a
// request: the host through parseHostnameInput, the path through core's
// parsePath (a trailing slash is ignored, the slug's case is kept).
export async function findLinkByShortUrl(ctx: ServiceContext, shortUrl: string): Promise<Link> {
  let url: URL;
  try {
    url = new URL(shortUrl);
  } catch {
    throw invalidShortUrl();
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw invalidShortUrl();
  }
  const hostname = parseHostnameInput(url.hostname);
  const path = parsePath(url.pathname);
  if (hostname === null || path.kind !== 'link') {
    throw linkNotFound();
  }
  const raw = await ctx.env.DB.prepare(
    `SELECT ${LINK_COLUMNS} ${LINK_FROM} WHERE d.hostname = ? AND l.slug = ? AND d.account_id = ?`,
  )
    .bind(hostname, path.slug, ctx.accountId)
    .first();
  if (raw === null) {
    throw linkNotFound();
  }
  return toLink(rowFromD1(raw));
}

const invalidShortUrl = () =>
  new ApiFailure(400, 'invalid_request', 'shortUrl must be a URL such as https://aconn.me/abc');

export function encodeCursor(row: { created_at: string; id: string }): string {
  return base64url(new TextEncoder().encode(JSON.stringify([row.created_at, row.id])));
}

// The values are only ever bound, never put into SQL text.
export function decodeCursor(text: string): { createdAt: string; id: string } {
  const invalid = () =>
    new ApiFailure(400, 'invalid_cursor', 'The cursor is not valid. Start again without it.');
  const bytes = base64urlDecode(text);
  if (bytes === null) {
    throw invalid();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch {
    throw invalid();
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 2 ||
    typeof parsed[0] !== 'string' ||
    typeof parsed[1] !== 'string'
  ) {
    throw invalid();
  }
  return { createdAt: parsed[0], id: parsed[1] };
}

// The schedule rules, as SQL over a link `l`, each with `?` for the
// current time (ACTIVE_SQL has two). One definition for the search
// filter, the health report and the bulk filter.
export const SCHEDULED_SQL = 'l.starts_at IS NOT NULL AND l.starts_at > ?';
export const EXPIRED_SQL = 'l.expires_at IS NOT NULL AND l.expires_at <= ?';
export const ACTIVE_SQL =
  '(l.starts_at IS NULL OR l.starts_at <= ?) AND (l.expires_at IS NULL OR l.expires_at > ?)';

// The WHERE fragments (each parenthesised by the caller) and bound
// values of a link filter, starting with the account scope. Only fixed
// SQL fragments are joined; every value is bound. Text search uses
// instr(lower(...)) because D1 caps LIKE patterns at 50 bytes; the
// ASCII-only folding matches SQLite's lower(). Null when the domain is
// not a hostname, so no link can match.
export function linkFilterSql(
  ctx: ServiceContext,
  filter: LinkFilterInput,
): { where: string[]; values: (string | number)[] } | null {
  const where = ['d.account_id = ?'];
  const values: (string | number)[] = [ctx.accountId];
  const add = (fragment: string, ...bound: (string | number)[]) => {
    where.push(fragment);
    values.push(...bound);
  };
  if (filter.q !== undefined) {
    const needle = filter.q.replace(/[A-Z]/g, (ch) => ch.toLowerCase());
    add(
      `(instr(lower(l.slug), ?) > 0 OR instr(lower(l.destination), ?) > 0
        OR instr(lower(coalesce(l.title, '')), ?) > 0
        OR instr(lower(coalesce(l.og_title, '')), ?) > 0)`,
      needle,
      needle,
      needle,
      needle,
    );
  }
  if (filter.tag !== undefined) {
    add(
      `EXISTS (SELECT 1 FROM link_tag lt JOIN tag t ON t.id = lt.tag_id
        WHERE lt.link_id = l.id AND t.account_id = d.account_id AND t.name = ?)`,
      filter.tag,
    );
  }
  if (filter.domain !== undefined) {
    const hostname = parseHostnameInput(filter.domain);
    if (hostname === null) {
      return null;
    }
    add('d.hostname = ?', hostname);
  }
  if (filter.slug !== undefined) {
    add('l.slug = ?', filter.slug);
  }
  if (filter.health !== undefined) {
    if (filter.health === 'unchecked') {
      add('l.health_status IS NULL');
    } else {
      add('l.health_status = ?', filter.health);
    }
  }
  if (filter.schedule !== undefined) {
    const now = toD1Time(ctx.now);
    if (filter.schedule === 'scheduled') {
      add(SCHEDULED_SQL, now);
    } else if (filter.schedule === 'expired') {
      add(EXPIRED_SQL, now);
    } else {
      add(ACTIVE_SQL, now, now);
    }
  }
  if (filter.expiresBefore !== undefined) {
    add('l.expires_at IS NOT NULL AND l.expires_at < ?', toD1Time(new Date(filter.expiresBefore)));
  }
  if (filter.shortioId !== undefined) {
    add('l.shortio_id = ?', filter.shortioId);
  }
  return { where, values };
}

// The caller's links, newest first, filtered and keyset-paged.
export async function searchLinks(
  ctx: ServiceContext,
  query: SearchQueryInput,
): Promise<{ links: Link[]; nextCursor: string | null }> {
  // decoded first, so a bad cursor is refused whatever the filters are
  const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);
  const filter = linkFilterSql(ctx, query);
  if (filter === null) {
    return { links: [], nextCursor: null };
  }
  const { where, values } = filter;
  if (cursor !== null) {
    where.push('(l.created_at < ? OR (l.created_at = ? AND l.id < ?))');
    values.push(cursor.createdAt, cursor.createdAt, cursor.id);
  }
  const { results } = await ctx.env.DB.prepare(
    `SELECT ${LINK_COLUMNS} ${LINK_FROM} WHERE ${where.map((w) => `(${w})`).join(' AND ')}
     ORDER BY l.created_at DESC, l.id DESC LIMIT ?`,
  )
    .bind(...values, query.limit + 1)
    .all();
  const rows = results.map(rowFromD1);
  const page = rows.slice(0, query.limit);
  return {
    links: page.map(toLink),
    nextCursor: rows.length > query.limit ? encodeCursor(page[page.length - 1]!) : null,
  };
}
