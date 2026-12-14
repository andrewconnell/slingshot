import type { PlanCreateInput } from '../bulk/schemas';
import type { Link, UpdateLinkInput } from '../links/schemas';
import {
  cellOf,
  EDITABLE_COLUMNS,
  formatCell,
  parseCell,
  type CellValues,
  type CsvColumn,
  type EditableColumn,
} from './columns';

// What a CSV row's cells say about one link, pure: no D1, no domain or
// slug checks (the service makes those for the rows that change).

export interface CellError {
  column: CsvColumn;
  code: 'invalid_value' | 'missing_value';
  message: string;
}

export interface FieldChange {
  field: CsvColumn;
  before: string | null;
  after: string | null;
}

export type LinkDiff =
  | { kind: 'unchanged' }
  | { kind: 'errors'; errors: CellError[] }
  | { kind: 'change'; input: UpdateLinkInput; fields: FieldChange[] };

export type CreateOf =
  | {
      ok: true;
      input: PlanCreateInput & { domain: string };
      fields: Array<{ field: CsvColumn; value: string }>;
    }
  | { ok: false; errors: CellError[] };

// The link fields a row sets, keyed as the REST API keys them.
type LinkFields = Omit<UpdateLinkInput, 'openGraph'>;

const SETTERS: { [C in EditableColumn]: (fields: LinkFields, value: CellValues[C]) => void } = {
  domain: (f, v) => {
    f.domain = v;
  },
  slug: (f, v) => {
    f.slug = v;
  },
  destination: (f, v) => {
    f.destination = v;
  },
  title: (f, v) => {
    f.title = v;
  },
  status: (f, v) => {
    f.status = v;
  },
  tags: (f, v) => {
    f.tags = v;
  },
  utm_source: (f, v) => {
    f.utm = { ...f.utm, source: v };
  },
  utm_medium: (f, v) => {
    f.utm = { ...f.utm, medium: v };
  },
  utm_campaign: (f, v) => {
    f.utm = { ...f.utm, campaign: v };
  },
  utm_term: (f, v) => {
    f.utm = { ...f.utm, term: v };
  },
  utm_content: (f, v) => {
    f.utm = { ...f.utm, content: v };
  },
  starts_at: (f, v) => {
    f.startsAt = v;
  },
  expires_at: (f, v) => {
    f.expiresAt = v;
  },
  expired_destination: (f, v) => {
    f.expiredDestination = v;
  },
  og_passthrough: (f, v) => {
    f.ogPassthrough = v;
  },
  og_title_override: (f, v) => {
    f.ogOverrides = { ...f.ogOverrides, title: v };
  },
  og_description_override: (f, v) => {
    f.ogOverrides = { ...f.ogOverrides, description: v };
  },
  og_image_override: (f, v) => {
    f.ogOverrides = { ...f.ogOverrides, image: v };
  },
  og_site_name_override: (f, v) => {
    f.ogOverrides = { ...f.ogOverrides, siteName: v };
  },
};

// One cell, parsed: its error, or its export form and a setter that
// puts its value on a row's fields. Generic in the column, so the
// parser, the setter and the format all take the same value type.
function readCell<C extends EditableColumn>(
  column: C,
  text: string,
): { error: CellError } | { after: string | null; apply: (fields: LinkFields) => void } {
  const parsed = parseCell(column, text);
  if (!parsed.ok) {
    return {
      error: {
        column,
        code: text === '' ? 'missing_value' : 'invalid_value',
        message: `${column}: ${parsed.message}`,
      },
    };
  }
  const { value } = parsed;
  return {
    after: formatCell(column, value),
    apply: (fields) => SETTERS[column](fields, value),
  };
}

// The change a row makes to a link. Each editable column the row has is
// parsed and compared in export form with the link's own cell, which
// compares URLs as their href, dates as ISO, tags as a sorted set and
// everything else exactly (a slug's case included). The input holds
// only the changed fields, and utm and ogOverrides only their changed
// keys. A column the row lacks, and every read-only one, is left alone.
export function diffLink(link: Link, cells: ReadonlyMap<CsvColumn, string>): LinkDiff {
  const errors: CellError[] = [];
  const input: LinkFields = {};
  const fields: FieldChange[] = [];
  for (const column of EDITABLE_COLUMNS) {
    const text = cells.get(column);
    if (text === undefined) {
      continue;
    }
    const read = readCell(column, text);
    if ('error' in read) {
      errors.push(read.error);
      continue;
    }
    const before = cellOf(link, column);
    if (read.after !== before) {
      read.apply(input);
      fields.push({ field: column, before, after: read.after });
    }
  }
  if (errors.length > 0) {
    return { kind: 'errors', errors };
  }
  return fields.length === 0 ? { kind: 'unchanged' } : { kind: 'change', input, fields };
}

// The new link a row without an id makes. Only its non-empty editable
// cells are read: an empty one means the API default, and an empty
// slug a random one picked at confirm. A domain and a destination are
// required. The link gets no template, so the plan shows exactly what
// is created, and its OpenGraph data is fetched at confirm. fields
// lists the cells read, in column order and export form.
export function createInputOf(cells: ReadonlyMap<CsvColumn, string>): CreateOf {
  const errors: CellError[] = [];
  const set: LinkFields = {};
  const fields: Array<{ field: CsvColumn; value: string }> = [];
  for (const column of EDITABLE_COLUMNS) {
    const text = cells.get(column) ?? '';
    if (text === '') {
      if (column === 'domain' || column === 'destination') {
        errors.push({ column, code: 'missing_value', message: `${column}: must not be empty` });
      }
      continue;
    }
    const read = readCell(column, text);
    if ('error' in read) {
      errors.push(read.error);
      continue;
    }
    read.apply(set);
    // a tags cell of separators only sets no tags and lists nothing
    if (read.after !== null) {
      fields.push({ field: column, value: read.after });
    }
  }
  const { domain, destination } = set;
  if (errors.length > 0 || domain === undefined || destination === undefined) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    input: { ...set, domain, destination, template: null, openGraph: 'fetch' },
    fields,
  };
}
