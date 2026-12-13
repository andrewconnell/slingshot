import type { Link } from '../links/schemas';
import { joinTags } from './codec';

// The export's columns, in order.
export const CSV_COLUMNS = [
  'id',
  'short_url',
  'domain',
  'slug',
  'destination',
  'title',
  'status',
  'tags',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'starts_at',
  'expires_at',
  'expired_destination',
  'og_passthrough',
  'og_title_override',
  'og_description_override',
  'og_image_override',
  'og_site_name_override',
  'source',
  'created_at',
  'updated_at',
] as const;

export type CsvColumn = (typeof CSV_COLUMNS)[number];

// Columns an import reads and ignores.
export const READ_ONLY_COLUMNS: ReadonlySet<CsvColumn> = new Set<CsvColumn>([
  'short_url',
  'source',
  'created_at',
  'updated_at',
]);

const CELLS: Record<CsvColumn, (link: Link) => string | null> = {
  id: (l) => l.id,
  short_url: (l) => l.shortUrl,
  domain: (l) => l.domain,
  slug: (l) => l.slug,
  destination: (l) => l.destination,
  title: (l) => l.title,
  status: (l) => String(l.status),
  tags: (l) => (l.tags.length === 0 ? null : joinTags(l.tags)),
  utm_source: (l) => l.utm.source,
  utm_medium: (l) => l.utm.medium,
  utm_campaign: (l) => l.utm.campaign,
  utm_term: (l) => l.utm.term,
  utm_content: (l) => l.utm.content,
  starts_at: (l) => l.startsAt,
  expires_at: (l) => l.expiresAt,
  expired_destination: (l) => l.expiredDestination,
  og_passthrough: (l) => (l.ogPassthrough ? 'true' : 'false'),
  og_title_override: (l) => l.ogOverrides.title,
  og_description_override: (l) => l.ogOverrides.description,
  og_image_override: (l) => l.ogOverrides.image,
  og_site_name_override: (l) => l.ogOverrides.siteName,
  source: (l) => l.source,
  created_at: (l) => l.createdAt,
  updated_at: (l) => l.updatedAt,
};

// A link's value for one column in export form: null for a null field
// and for no tags.
export function cellOf(link: Link, column: CsvColumn): string | null {
  return CELLS[column](link);
}

// A link's cells in CSV_COLUMNS order.
export function linkCells(link: Link): Array<string | null> {
  return CSV_COLUMNS.map((column) => cellOf(link, column));
}
