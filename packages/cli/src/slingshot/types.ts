import { isObj, type Obj } from '../json.ts';
export interface ApiUtm {
  source: string | null;
  medium: string | null;
  campaign: string | null;
  term: string | null;
  content: string | null;
}

/** The fields of the admin API's `Link` that the CLI reads. */
export interface ApiLink {
  id: string;
  domain: string;
  slug: string;
  destination: string;
  title: string | null;
  status: number;
  tags: string[];
  utm: ApiUtm;
  expiresAt: string | null;
  expiredDestination: string | null;
  source: string;
  shortioId: string | null;
  createdAt: string;
  updatedAt: string;
}

const UNEXPECTED = 'The API sent a link in an unexpected shape.';

function str(o: Obj, key: string): string {
  const v = o[key];
  if (typeof v !== 'string') throw new Error(UNEXPECTED);
  return v;
}

function strOrNull(o: Obj, key: string): string | null {
  const v = o[key];
  if (v === null) return null;
  if (typeof v !== 'string') throw new Error(UNEXPECTED);
  return v;
}

function parseUtm(x: unknown): ApiUtm {
  if (!isObj(x)) throw new Error(UNEXPECTED);
  return {
    source: strOrNull(x, 'source'),
    medium: strOrNull(x, 'medium'),
    campaign: strOrNull(x, 'campaign'),
    term: strOrNull(x, 'term'),
    content: strOrNull(x, 'content'),
  };
}

/**
 * Checks the fields `ApiLink` declares and ignores the rest (the API
 * also sends `shortUrl`, `og`, `health` and more).
 */
export function parseApiLink(x: unknown): ApiLink {
  if (!isObj(x)) throw new Error(UNEXPECTED);
  const { status, tags } = x;
  if (typeof status !== 'number') throw new Error(UNEXPECTED);
  if (!Array.isArray(tags) || !tags.every((t) => typeof t === 'string')) {
    throw new Error(UNEXPECTED);
  }
  return {
    id: str(x, 'id'),
    domain: str(x, 'domain'),
    slug: str(x, 'slug'),
    destination: str(x, 'destination'),
    title: strOrNull(x, 'title'),
    status,
    tags: tags as string[],
    utm: parseUtm(x.utm),
    expiresAt: strOrNull(x, 'expiresAt'),
    expiredDestination: strOrNull(x, 'expiredDestination'),
    source: str(x, 'source'),
    shortioId: strOrNull(x, 'shortioId'),
    createdAt: str(x, 'createdAt'),
    updatedAt: str(x, 'updatedAt'),
  };
}

/** A CSV dry run's stored plan, as the CLI reads it. */
export interface CsvPlanView {
  planId: string;
  digest: string;
  expiresAt: string;
  rows: number;
  unchanged: number;
  changes: {
    row: number;
    linkId: string;
    shortUrl: string;
    field: string;
    before: string | null;
    after: string | null;
  }[];
  creates: {
    row: number;
    shortUrl: string | null;
    /** The hostname from the `domain` field, which every create has. */
    domain: string;
    fields: { field: string; value: string }[];
  }[];
  errors: {
    row: number;
    column: string | null;
    code: string;
    message: string;
  }[];
}

/** What a confirm did, as the CLI reads it. */
export interface BulkResultView {
  planId: string;
  applied: { shortUrl: string; row: number | null }[];
  refused: {
    shortUrl: string | null;
    row: number | null;
    code: string;
    message: string;
  }[];
}

const UNEXPECTED_PLAN = 'The API sent a plan in an unexpected shape.';

function list(o: Obj, key: string): Obj[] {
  const v = o[key];
  if (!Array.isArray(v) || !v.every(isObj)) throw new Error(UNEXPECTED_PLAN);
  return v as Obj[];
}

function num(o: Obj, key: string): number {
  const v = o[key];
  if (typeof v !== 'number') throw new Error(UNEXPECTED_PLAN);
  return v;
}

function numOrNull(o: Obj, key: string): number | null {
  return o[key] === undefined ? null : num(o, key);
}

function text(o: Obj, key: string): string {
  const v = o[key];
  if (typeof v !== 'string') throw new Error(UNEXPECTED_PLAN);
  return v;
}

function textOrNull(o: Obj, key: string): string | null {
  const v = o[key];
  if (v === null) return null;
  return text(o, key);
}

export function parseCsvPlan(x: unknown): CsvPlanView {
  if (!isObj(x)) throw new Error(UNEXPECTED_PLAN);
  return {
    planId: text(x, 'planId'),
    digest: text(x, 'digest'),
    expiresAt: text(x, 'expiresAt'),
    rows: num(x, 'rows'),
    unchanged: num(x, 'unchanged'),
    changes: list(x, 'changes').map((c) => ({
      row: num(c, 'row'),
      linkId: text(c, 'linkId'),
      shortUrl: text(c, 'shortUrl'),
      field: text(c, 'field'),
      before: textOrNull(c, 'before'),
      after: textOrNull(c, 'after'),
    })),
    creates: list(x, 'creates').map((c) => {
      const fields = list(c, 'fields').map((f) => ({
        field: text(f, 'field'),
        value: text(f, 'value'),
      }));
      // the API requires a domain for every new link
      const domain = fields.find((f) => f.field === 'domain')?.value;
      if (domain === undefined) throw new Error(UNEXPECTED_PLAN);
      return {
        row: num(c, 'row'),
        shortUrl: textOrNull(c, 'shortUrl'),
        domain,
        fields,
      };
    }),
    errors: list(x, 'errors').map((e) => ({
      row: num(e, 'row'),
      column: textOrNull(e, 'column'),
      code: text(e, 'code'),
      message: text(e, 'message'),
    })),
  };
}

export function parseBulkResult(x: unknown): BulkResultView {
  if (!isObj(x)) throw new Error(UNEXPECTED_PLAN);
  return {
    planId: text(x, 'planId'),
    applied: list(x, 'applied').map((a) => ({
      shortUrl: text(a, 'shortUrl'),
      row: numOrNull(a, 'row'),
    })),
    refused: list(x, 'refused').map((r) => ({
      shortUrl: textOrNull(r, 'shortUrl'),
      row: numOrNull(r, 'row'),
      code: text(r, 'code'),
      message: text(r, 'message'),
    })),
  };
}
