import { z } from '@hono/zod-openapi';
import { BULK_MAX_LINKS, type PlanCreateInput, type PlanItem } from '../bulk/schemas';
import { refusalOf, storePlan } from '../bulk/service';
import { findAccountDomain, type DomainFullRow } from '../domains/service';
import { unknownDomain } from '../links/defaults';
import { duplicateRefusal } from '../links/duplicates';
import {
  LINK_COLUMNS,
  LINK_FROM,
  linkFilterSql,
  rowFromD1,
  shortUrlOf,
  toLink,
  type AdminLinkRow,
} from '../links/read';
import type { LinkFilterInput, UpdateLinkInput } from '../links/schemas';
import { checkNoLoop, checkSchedule, slugTaken, slugTakenFailure } from '../links/write';
import type { ServiceContext } from '../service/context';
import { ApiFailure } from '../service/errors';
import { BOM, CsvSyntaxError, parseCsv, serializeCsv, type ParsedCsv } from './codec';
import { CSV_COLUMNS, linkCells, type CsvColumn } from './columns';
import { createInputOf, diffLink, type FieldChange } from './diff';
import {
  CSV_EXPORT_MAX_LINKS,
  CSV_MAX_FETCHES,
  CSV_MAX_ROWS,
  type CsvPlan,
} from './schemas';

// The links a filter matches (at most CSV_EXPORT_MAX_LINKS), newest
// first, as CSV text with a BOM. A filter no link can match gives the
// header line only.
export async function exportCsv(
  ctx: ServiceContext,
  filter: LinkFilterInput,
): Promise<{ csv: string; rows: number }> {
  const sql = linkFilterSql(ctx, filter);
  const links = [];
  if (sql !== null) {
    const { results } = await ctx.env.DB.prepare(
      `SELECT ${LINK_COLUMNS} ${LINK_FROM} WHERE ${sql.where.map((w) => `(${w})`).join(' AND ')}
       ORDER BY l.created_at DESC, l.id DESC LIMIT ?`,
    )
      .bind(...sql.values, CSV_EXPORT_MAX_LINKS + 1)
      .all();
    links.push(...results.map(rowFromD1).map(toLink));
  }
  if (links.length > CSV_EXPORT_MAX_LINKS) {
    throw new ApiFailure(
      400,
      'too_many_links',
      `More than ${CSV_EXPORT_MAX_LINKS} links match. Narrow the filter.`,
    );
  }
  return { csv: BOM + serializeCsv([CSV_COLUMNS, ...links.map(linkCells)]), rows: links.length };
}

const invalidCsv = (message: string) => new ApiFailure(400, 'invalid_csv', message);

const LinkId = z.uuid();

type RowError = CsvPlan['errors'][number];

// A row whose cells passed, before the checks that need D1 or other
// rows: a change to a link, or a new link.
type Candidate =
  | {
      kind: 'update';
      row: number;
      link: AdminLinkRow;
      input: UpdateLinkInput;
      fields: FieldChange[];
    }
  | {
      kind: 'create';
      row: number;
      input: PlanCreateInput & { domain: string };
      fields: Array<{ field: CsvColumn; value: string }>;
    };

// The header's columns: id required, each a known column, none twice.
function readHeader(header: string[]): CsvColumn[] {
  if (!header.includes('id')) {
    throw invalidCsv('The CSV needs an id column.');
  }
  const known: readonly string[] = CSV_COLUMNS;
  const seen = new Set<string>();
  for (const name of header) {
    if (!known.includes(name)) {
      throw invalidCsv(`Unknown column "${name}".`);
    }
    if (seen.has(name)) {
      throw invalidCsv(`Column "${name}" appears twice.`);
    }
    seen.add(name);
  }
  return header as CsvColumn[];
}

// The account's links among ids, in one query whatever their number.
async function loadLinks(ctx: ServiceContext, ids: string[]): Promise<Map<string, AdminLinkRow>> {
  const { results } = await ctx.env.DB.prepare(
    `SELECT ${LINK_COLUMNS} ${LINK_FROM}
     WHERE d.account_id = ? AND l.id IN (SELECT value FROM json_each(?))`,
  )
    .bind(ctx.accountId, JSON.stringify(ids))
    .all();
  return new Map(results.map(rowFromD1).map((row) => [row.id, row]));
}

// The patch's value, or the current one when the key is absent (null
// clears).
function patched<T>(value: T | undefined, current: T): T {
  return value === undefined ? current : value;
}

// Where a candidate's link ends up and what it holds after the write:
// a new link's own values, or a changed link's merged with its row. A
// change moves the link when it changes its domain or slug; a new link
// always takes a new position, and a null slug is random.
interface Final {
  // a hostname to look up, or the changed link's own domain
  domain: string | { id: string; hostname: string };
  slug: string | null;
  moved: boolean;
  exceptId: string | undefined;
  destination: string;
  starts_at: string | null;
  expires_at: string | null;
  expired_destination: string | null;
}

function finalOf(candidate: Candidate): Final {
  if (candidate.kind === 'create') {
    const { input } = candidate;
    return {
      domain: input.domain,
      slug: input.slug ?? null,
      moved: true,
      exceptId: undefined,
      destination: input.destination,
      starts_at: input.startsAt ?? null,
      expires_at: input.expiresAt ?? null,
      expired_destination: input.expiredDestination ?? null,
    };
  }
  const { input, link } = candidate;
  return {
    domain: input.domain ?? { id: link.domain_id, hostname: link.hostname },
    slug: patched(input.slug, link.slug),
    moved: input.domain !== undefined || input.slug !== undefined,
    exceptId: link.id,
    destination: patched(input.destination, link.destination),
    starts_at: patched(input.startsAt, link.starts_at),
    expires_at: patched(input.expiresAt, link.expires_at),
    expired_destination: patched(input.expiredDestination, link.expired_destination),
  };
}

// The checks a candidate's write will make at confirm, made now against
// the account and the rows before it: the target domain exists, a new
// slug position (a new link with a slug, or a change of domain or slug)
// is free and not claimed by an earlier row, a random-slug new link does
// not repeat a link the domain already has (duplicateRefusal), the link
// does not redirect to itself, and its schedule holds. Returns the
// refusal, or the claim to add and the short URL; a random-slug new link
// claims nothing and has no short URL yet.
async function checkCandidate(
  ctx: ServiceContext,
  candidate: Candidate,
  domainOf: (hostname: string) => Promise<DomainFullRow | null>,
  claimed: ReadonlySet<string>,
): Promise<ApiFailure | { claim: string | null; shortUrl: string | null }> {
  const final = finalOf(candidate);
  const domain = typeof final.domain === 'string' ? await domainOf(final.domain) : final.domain;
  if (domain === null) {
    return unknownDomain();
  }
  const { slug } = final;
  let claim: string | null = null;
  if (slug !== null && final.moved) {
    claim = `${domain.id}\n${slug}`;
    if (claimed.has(claim) || (await slugTaken(ctx, domain.id, slug, final.exceptId))) {
      return slugTakenFailure(slug, domain.hostname);
    }
  }
  if (candidate.kind === 'create' && slug === null) {
    const duplicate = await duplicateRefusal(ctx, domain, candidate.input);
    if (duplicate !== null) {
      return duplicate;
    }
  }
  const refusal = refusalOf(() => {
    if (slug !== null) {
      checkNoLoop(final.destination, domain.hostname, slug, 'destination');
      if (final.expired_destination !== null) {
        checkNoLoop(final.expired_destination, domain.hostname, slug, 'expiredDestination');
      }
    }
    checkSchedule(final);
  });
  if (refusal !== null) {
    return refusal;
  }
  return { claim, shortUrl: slug === null ? null : shortUrlOf(domain.hostname, slug) };
}

// The dry run of an edited CSV (ADR 0020's plan, made from rows). A
// syntax or header problem, more than CSV_MAX_ROWS records, more than
// BULK_MAX_LINKS rows that change or create a link, or more than
// CSV_MAX_FETCHES that fetch OpenGraph data refuses the whole CSV and
// stores nothing. Otherwise each row is checked on its own: a row with
// an id changes that link (refused when the id is not the account's,
// repeats an earlier row, or the link changed after the export), a row
// without one creates a link. Rows that pass the cross-row checks are
// stored as the plan, with the updated_at each changed link had; the
// rest are errors. Nothing in link is written.
export async function dryRunCsv(ctx: ServiceContext, body: { csv: string }): Promise<CsvPlan> {
  let parsed: ParsedCsv;
  try {
    parsed = parseCsv(body.csv);
  } catch (err) {
    // parseCsv throws nothing else
    /* istanbul ignore if -- @preserve */
    if (!(err instanceof CsvSyntaxError)) {
      throw err;
    }
    throw invalidCsv(err.message);
  }
  const columns = readHeader(parsed.header);
  if (parsed.records.length > CSV_MAX_ROWS) {
    throw new ApiFailure(
      400,
      'too_many_rows',
      `The CSV has more than ${CSV_MAX_ROWS} rows. Split it.`,
    );
  }

  const errors: RowError[] = [];
  const firstRow = new Map<string, number>();
  const records: Array<{ row: number; id: string; cells: Map<CsvColumn, string> }> = [];
  for (const record of parsed.records) {
    const cells = new Map(columns.map((column, i) => [column, record.cells[i]!]));
    // the header has an id column
    const id = cells.get('id')!;
    const { row } = record;
    if (id !== '') {
      if (!LinkId.safeParse(id).success) {
        errors.push({
          row,
          linkId: null,
          column: 'id',
          code: 'invalid_value',
          message: 'id: must be a link id',
        });
        continue;
      }
      const first = firstRow.get(id);
      if (first !== undefined) {
        errors.push({
          row,
          linkId: id,
          column: 'id',
          code: 'duplicate_id',
          message: `This link is already on row ${first}.`,
        });
        continue;
      }
      firstRow.set(id, row);
    }
    records.push({ row, id, cells });
  }

  const links = await loadLinks(ctx, [...firstRow.keys()]);
  const candidates: Candidate[] = [];
  let unchanged = 0;
  for (const { row, id, cells } of records) {
    if (id === '') {
      const made = createInputOf(cells);
      if (made.ok) {
        candidates.push({ kind: 'create', row, input: made.input, fields: made.fields });
      } else {
        errors.push(...made.errors.map((e) => ({ row, linkId: null, ...e })));
      }
      continue;
    }
    const found = links.get(id);
    if (found === undefined) {
      errors.push({
        row,
        linkId: id,
        column: 'id',
        code: 'not_found',
        message: 'The link is not in this account.',
      });
      continue;
    }
    const seen = cells.get('updated_at');
    if (seen !== undefined && seen !== '' && seen !== found.updated_at) {
      errors.push({
        row,
        linkId: id,
        column: 'updated_at',
        code: 'stale',
        message: 'The link changed after the export. Export it again.',
      });
      continue;
    }
    const diff = diffLink(toLink(found), cells);
    if (diff.kind === 'unchanged') {
      unchanged++;
    } else if (diff.kind === 'errors') {
      errors.push(...diff.errors.map((e) => ({ row, linkId: id, ...e })));
    } else {
      candidates.push({ kind: 'update', row, link: found, input: diff.input, fields: diff.fields });
    }
  }

  if (candidates.length > BULK_MAX_LINKS) {
    throw new ApiFailure(
      400,
      'too_many_changes',
      `More than ${BULK_MAX_LINKS} rows change or create a link. Split the CSV.`,
    );
  }
  const fetches = candidates.filter(
    (c) => c.kind === 'create' || c.input.destination !== undefined,
  ).length;
  if (fetches > CSV_MAX_FETCHES) {
    throw new ApiFailure(
      400,
      'too_many_fetches',
      `More than ${CSV_MAX_FETCHES} rows create a link or change a destination, and each one fetches OpenGraph data. Split the CSV.`,
    );
  }

  const domains = new Map<string, DomainFullRow | null>();
  const domainOf = async (hostname: string) => {
    let domain = domains.get(hostname);
    if (domain === undefined) {
      domain = await findAccountDomain(ctx, hostname);
      domains.set(hostname, domain);
    }
    return domain;
  };
  const claimed = new Set<string>();
  const items: PlanItem[] = [];
  const changes: CsvPlan['changes'] = [];
  const creates: CsvPlan['creates'] = [];
  for (const candidate of candidates) {
    const { row } = candidate;
    const checked = await checkCandidate(ctx, candidate, domainOf, claimed);
    if (checked instanceof ApiFailure) {
      errors.push({
        row,
        linkId: candidate.kind === 'update' ? candidate.link.id : null,
        column: null,
        code: checked.code,
        message: checked.message,
      });
      continue;
    }
    if (checked.claim !== null) {
      claimed.add(checked.claim);
    }
    if (candidate.kind === 'create') {
      const { shortUrl } = checked;
      items.push({ create: true, row, shortUrl, input: candidate.input });
      creates.push({ row, shortUrl, fields: candidate.fields });
    } else {
      const { id, shortUrl, updatedAt } = toLink(candidate.link);
      items.push({ id, updatedAt, shortUrl, input: candidate.input, row });
      changes.push(...candidate.fields.map((f) => ({ row, linkId: id, shortUrl, ...f })));
    }
  }

  const { planId, digest, expiresAt } = await storePlan(ctx, { kind: 'csv' }, {}, items);
  return {
    planId,
    digest,
    expiresAt,
    operation: { kind: 'csv' },
    rows: parsed.records.length,
    unchanged,
    changes,
    creates,
    // row order; a row's own errors stay in column order
    errors: errors.sort((a, b) => a.row - b.row),
  };
}
