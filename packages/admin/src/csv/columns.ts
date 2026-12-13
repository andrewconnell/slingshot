import { isValidSlug } from '@andrewconnell/slingshot-core';
import type { z } from '@hono/zod-openapi';
import {
  OgOverridesPatch,
  RedirectStatusSchema,
  UpdateLinkBody,
  type Link,
} from '../links/schemas';
import { HttpUrl, IsoDateTime, parseHostnameInput, TagList, UtmPatch } from '../service/schemas';
import { joinTags, splitTags } from './codec';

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
  status: (l) => formatCell('status', l.status),
  tags: (l) => formatCell('tags', l.tags),
  utm_source: (l) => l.utm.source,
  utm_medium: (l) => l.utm.medium,
  utm_campaign: (l) => l.utm.campaign,
  utm_term: (l) => l.utm.term,
  utm_content: (l) => l.utm.content,
  starts_at: (l) => l.startsAt,
  expires_at: (l) => l.expiresAt,
  expired_destination: (l) => l.expiredDestination,
  og_passthrough: (l) => formatCell('og_passthrough', l.ogPassthrough),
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

// The columns an import can change: all but the id and the read-only
// ones.
export type EditableColumn = Exclude<
  CsvColumn,
  'id' | 'short_url' | 'source' | 'created_at' | 'updated_at'
>;

export const EDITABLE_COLUMNS: readonly EditableColumn[] = CSV_COLUMNS.filter(
  (column): column is EditableColumn => column !== 'id' && !READ_ONLY_COLUMNS.has(column),
);

// The value a cell of each editable column holds once parsed, as the
// REST API takes it.
export interface CellValues {
  domain: string;
  slug: string;
  destination: string;
  title: string | null;
  status: Link['status'];
  tags: string[];
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_term: string | null;
  utm_content: string | null;
  starts_at: string | null;
  expires_at: string | null;
  expired_destination: string | null;
  og_passthrough: boolean;
  og_title_override: string | null;
  og_description_override: string | null;
  og_image_override: string | null;
  og_site_name_override: string | null;
}

export type ParsedCell<T> = { ok: true; value: T } | { ok: false; message: string };

const EMPTY: ParsedCell<never> = { ok: false, message: 'must not be empty' };

// A cell through a REST schema; a refusal carries the first issue's
// message.
function viaSchema<T>(schema: z.ZodType<T>, input: unknown): ParsedCell<T> {
  const result = schema.safeParse(input);
  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, message: result.error.issues[0]!.message };
}

// A column that must not be empty.
function required<T>(parse: (text: string) => ParsedCell<T>) {
  return (text: string): ParsedCell<T> => (text === '' ? EMPTY : parse(text));
}

// A column whose empty cell is null.
function nullable<T>(schema: z.ZodType<T>) {
  return (text: string): ParsedCell<T | null> =>
    text === '' ? { ok: true, value: null } : viaSchema(schema, text);
}

const TITLE = UpdateLinkBody.shape.title.unwrap().unwrap();
const UTM = UtmPatch.shape.source.unwrap().unwrap();
const OG = OgOverridesPatch.shape;

const PARSERS: { [C in EditableColumn]: (text: string) => ParsedCell<CellValues[C]> } = {
  domain: required((text) => {
    const hostname = parseHostnameInput(text);
    return hostname === null
      ? { ok: false, message: 'must be a hostname such as links.example.com' }
      : { ok: true, value: hostname };
  }),
  // never folded: slugs are case-sensitive
  slug: required((text) =>
    isValidSlug(text)
      ? { ok: true, value: text }
      : {
          ok: false,
          message: 'must be 1-128 characters from A-Z a-z 0-9 - _ . ~ and not start with a dot',
        },
  ),
  destination: required((text) => viaSchema(HttpUrl, text)),
  title: nullable(TITLE),
  status: required((text) => {
    const status = /^\d{3}$/.test(text) ? RedirectStatusSchema.safeParse(Number(text)) : null;
    return status?.success === true
      ? { ok: true, value: status.data }
      : { ok: false, message: 'must be 301, 302, 307 or 308' };
  }),
  tags: (text) => viaSchema(TagList, splitTags(text)),
  utm_source: nullable(UTM),
  utm_medium: nullable(UTM),
  utm_campaign: nullable(UTM),
  utm_term: nullable(UTM),
  utm_content: nullable(UTM),
  starts_at: nullable(IsoDateTime),
  expires_at: nullable(IsoDateTime),
  expired_destination: nullable(HttpUrl),
  // case-insensitive, so a spreadsheet's TRUE and FALSE read back
  og_passthrough: required((text) => {
    const lower = text.toLowerCase();
    return lower === 'true' || lower === 'false'
      ? { ok: true, value: lower === 'true' }
      : { ok: false, message: 'must be true or false' };
  }),
  og_title_override: nullable(OG.title.unwrap().unwrap()),
  og_description_override: nullable(OG.description.unwrap().unwrap()),
  og_image_override: nullable(OG.image.unwrap().unwrap()),
  og_site_name_override: nullable(OG.siteName.unwrap().unwrap()),
};

// One cell's text as the value the REST API takes, checked by the same
// rules as a REST body. An empty cell is null for a nullable column, no
// tags for tags, and refused for domain, slug, destination, status and
// og_passthrough.
export function parseCell<C extends EditableColumn>(
  column: C,
  text: string,
): ParsedCell<CellValues[C]> {
  return PARSERS[column](text);
}

const FORMATS: { [C in EditableColumn]: (value: CellValues[C]) => string | null } = {
  domain: (v) => v,
  slug: (v) => v,
  destination: (v) => v,
  title: (v) => v,
  status: (v) => String(v),
  // sorted, as the API returns a link's tags
  tags: (v) => (v.length === 0 ? null : joinTags([...v].sort())),
  utm_source: (v) => v,
  utm_medium: (v) => v,
  utm_campaign: (v) => v,
  utm_term: (v) => v,
  utm_content: (v) => v,
  starts_at: (v) => v,
  expires_at: (v) => v,
  expired_destination: (v) => v,
  og_passthrough: (v) => (v ? 'true' : 'false'),
  og_title_override: (v) => v,
  og_description_override: (v) => v,
  og_image_override: (v) => v,
  og_site_name_override: (v) => v,
};

// A parsed value in export form: what the export would write for a
// link holding it. Null for null and for no tags.
export function formatCell<C extends EditableColumn>(
  column: C,
  value: CellValues[C],
): string | null {
  return FORMATS[column](value);
}
