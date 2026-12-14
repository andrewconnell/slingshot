import { describe, expect, it } from 'vitest';
import { CSV_COLUMNS, linkCells, parseCell, type CsvColumn } from '../src/csv/columns';
import { createInputOf, diffLink } from '../src/csv/diff';
import type { Link } from '../src/links/schemas';

// A link with every optional field empty, and its id fixed.
function link(overrides: Partial<Link> = {}): Link {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    domain: 'links.example.com',
    slug: 'promo',
    shortUrl: 'https://links.example.com/promo',
    destination: 'https://www.example.com/',
    title: 'Old',
    status: 302,
    tags: ['a', 'b'],
    utm: { source: null, medium: null, campaign: null, term: null, content: null },
    startsAt: null,
    expiresAt: null,
    expiredDestination: null,
    og: { title: null, description: null, image: null, siteName: null },
    ogOverrides: { title: null, description: null, image: null, siteName: null },
    ogPassthrough: false,
    health: { status: null, httpStatus: null, checkedAt: null },
    source: 'created',
    shortioId: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
    ...overrides,
  };
}

// The cells of a CSV row: the link's export, with some cells replaced.
function cellsOf(base: Link, edits: Partial<Record<CsvColumn, string>> = {}) {
  const exported = linkCells(base);
  const cells = new Map<CsvColumn, string>(
    CSV_COLUMNS.map((column, i) => [column, exported[i] ?? '']),
  );
  for (const [column, text] of Object.entries(edits)) {
    cells.set(column as CsvColumn, text);
  }
  return cells;
}

// A create row: only the cells given.
function row(cells: Partial<Record<CsvColumn, string>>) {
  return new Map(Object.entries(cells) as Array<[CsvColumn, string]>);
}

describe('diffLink', () => {
  it('finds nothing to change in the export of the same link', () => {
    expect(diffLink(link(), cellsOf(link()))).toEqual({ kind: 'unchanged' });
    const full = link({
      tags: [],
      title: null,
      utm: { source: 's', medium: 'm', campaign: 'c', term: 't', content: 'x' },
      startsAt: '2026-12-01T00:00:00.000Z',
      expiresAt: '2027-01-01T00:00:00.000Z',
      expiredDestination: 'https://www.example.com/gone',
      ogOverrides: {
        title: 'T',
        description: 'D',
        image: 'https://www.example.com/i.png',
        siteName: 'S',
      },
      ogPassthrough: true,
      status: 308,
    });
    expect(diffLink(full, cellsOf(full))).toEqual({ kind: 'unchanged' });
  });

  it('lists a title edit', () => {
    expect(diffLink(link(), cellsOf(link(), { title: 'New' }))).toEqual({
      kind: 'change',
      input: { title: 'New' },
      fields: [{ field: 'title', before: 'Old', after: 'New' }],
    });
  });

  it('reads an empty title as null', () => {
    expect(diffLink(link(), cellsOf(link(), { title: '' }))).toEqual({
      kind: 'change',
      input: { title: null },
      fields: [{ field: 'title', before: 'Old', after: null }],
    });
  });

  it('compares tags as a set', () => {
    expect(diffLink(link(), cellsOf(link(), { tags: 'b|a' }))).toEqual({ kind: 'unchanged' });
    expect(diffLink(link(), cellsOf(link(), { tags: 'b | a | a' }))).toEqual({
      kind: 'unchanged',
    });
    expect(diffLink(link(), cellsOf(link(), { tags: 'c|a' }))).toEqual({
      kind: 'change',
      input: { tags: ['c', 'a'] },
      fields: [{ field: 'tags', before: 'a|b', after: 'a|c' }],
    });
    expect(diffLink(link(), cellsOf(link(), { tags: '' }))).toEqual({
      kind: 'change',
      input: { tags: [] },
      fields: [{ field: 'tags', before: 'a|b', after: null }],
    });
  });

  it('compares URLs and dates in their normalized form', () => {
    expect(
      diffLink(link(), cellsOf(link(), { destination: 'https://www.example.com' })),
    ).toEqual({ kind: 'unchanged' });
    const dated = link({ expiresAt: '2027-01-01T00:00:00.000Z' });
    expect(diffLink(dated, cellsOf(dated, { expires_at: '2027-01-01T01:00:00+01:00' }))).toEqual({
      kind: 'unchanged',
    });
  });

  it('keeps the slug case', () => {
    expect(diffLink(link(), cellsOf(link(), { slug: 'Promo' }))).toEqual({
      kind: 'change',
      input: { slug: 'Promo' },
      fields: [{ field: 'slug', before: 'promo', after: 'Promo' }],
    });
  });

  it('lists a slug a spreadsheet turned into a number', () => {
    const zeros = link({ slug: '007' });
    expect(diffLink(zeros, cellsOf(zeros, { slug: '7' }))).toEqual({
      kind: 'change',
      input: { slug: '7' },
      fields: [{ field: 'slug', before: '007', after: '7' }],
    });
  });

  it('reads og_passthrough without case', () => {
    expect(diffLink(link(), cellsOf(link(), { og_passthrough: 'TRUE' }))).toEqual({
      kind: 'change',
      input: { ogPassthrough: true },
      fields: [{ field: 'og_passthrough', before: 'false', after: 'true' }],
    });
    expect(diffLink(link(), cellsOf(link(), { og_passthrough: 'False' }))).toEqual({
      kind: 'unchanged',
    });
  });

  it('refuses a reformatted date, a status outside the four, and an empty destination', () => {
    expect(diffLink(link(), cellsOf(link(), { expires_at: '12/13/2026' }))).toEqual({
      kind: 'errors',
      errors: [
        {
          column: 'expires_at',
          code: 'invalid_value',
          message: 'expires_at: must be an ISO 8601 date-time with an offset',
        },
      ],
    });
    expect(diffLink(link(), cellsOf(link(), { status: '303' }))).toEqual({
      kind: 'errors',
      errors: [
        { column: 'status', code: 'invalid_value', message: 'status: must be 301, 302, 307 or 308' },
      ],
    });
    expect(diffLink(link(), cellsOf(link(), { destination: '' }))).toEqual({
      kind: 'errors',
      errors: [
        { column: 'destination', code: 'missing_value', message: 'destination: must not be empty' },
      ],
    });
  });

  it('lists every bad cell of a row, in column order', () => {
    const result = diffLink(
      link(),
      cellsOf(link(), { og_passthrough: 'yes', domain: 'not a host', title: 'Fine' }),
    );
    expect(result).toEqual({
      kind: 'errors',
      errors: [
        {
          column: 'domain',
          code: 'invalid_value',
          message: 'domain: must be a hostname such as links.example.com',
        },
        { column: 'og_passthrough', code: 'invalid_value', message: 'og_passthrough: must be true or false' },
      ],
    });
  });

  it('ignores the read-only columns', () => {
    expect(
      diffLink(
        link(),
        cellsOf(link(), {
          short_url: 'https://elsewhere.example.net/x',
          source: 'shortio-import',
          created_at: 'yesterday',
          updated_at: 'today',
        }),
      ),
    ).toEqual({ kind: 'unchanged' });
  });

  it('changes only the UTM and override keys that differ', () => {
    expect(diffLink(link(), cellsOf(link(), { utm_source: 'x' }))).toEqual({
      kind: 'change',
      input: { utm: { source: 'x' } },
      fields: [{ field: 'utm_source', before: null, after: 'x' }],
    });
    expect(
      diffLink(link(), cellsOf(link(), { og_image_override: 'https://www.example.com/i.png', og_site_name_override: 'S' })),
    ).toEqual({
      kind: 'change',
      input: { ogOverrides: { image: 'https://www.example.com/i.png', siteName: 'S' } },
      fields: [
        { field: 'og_image_override', before: null, after: 'https://www.example.com/i.png' },
        { field: 'og_site_name_override', before: null, after: 'S' },
      ],
    });
  });

  it('changes nothing for a column the CSV leaves out', () => {
    expect(diffLink(link(), row({ id: link().id, title: 'New' }))).toEqual({
      kind: 'change',
      input: { title: 'New' },
      fields: [{ field: 'title', before: 'Old', after: 'New' }],
    });
  });

  it('maps every editable column to its input key', () => {
    const result = diffLink(
      link(),
      cellsOf(link(), {
        domain: 'Other.Example.NET',
        slug: 'next',
        destination: 'https://www.example.com/next',
        status: '301',
        utm_medium: 'm',
        utm_campaign: 'c',
        utm_term: 't',
        utm_content: 'x',
        starts_at: '2027-01-01T00:00:00Z',
        expires_at: '2027-02-01T00:00:00Z',
        expired_destination: 'https://www.example.com/after',
        og_title_override: 'T',
        og_description_override: 'D',
      }),
    );
    expect(result).toEqual({
      kind: 'change',
      input: {
        domain: 'other.example.net',
        slug: 'next',
        destination: 'https://www.example.com/next',
        status: 301,
        utm: { medium: 'm', campaign: 'c', term: 't', content: 'x' },
        startsAt: '2027-01-01T00:00:00.000Z',
        expiresAt: '2027-02-01T00:00:00.000Z',
        expiredDestination: 'https://www.example.com/after',
        ogOverrides: { title: 'T', description: 'D' },
      },
      fields: [
        { field: 'domain', before: 'links.example.com', after: 'other.example.net' },
        { field: 'slug', before: 'promo', after: 'next' },
        { field: 'destination', before: 'https://www.example.com/', after: 'https://www.example.com/next' },
        { field: 'status', before: '302', after: '301' },
        { field: 'utm_medium', before: null, after: 'm' },
        { field: 'utm_campaign', before: null, after: 'c' },
        { field: 'utm_term', before: null, after: 't' },
        { field: 'utm_content', before: null, after: 'x' },
        { field: 'starts_at', before: null, after: '2027-01-01T00:00:00.000Z' },
        { field: 'expires_at', before: null, after: '2027-02-01T00:00:00.000Z' },
        { field: 'expired_destination', before: null, after: 'https://www.example.com/after' },
        { field: 'og_title_override', before: null, after: 'T' },
        { field: 'og_description_override', before: null, after: 'D' },
      ],
    });
  });
});

describe('createInputOf', () => {
  it('needs a domain and a destination', () => {
    expect(createInputOf(row({ id: '', destination: 'https://www.example.com/' }))).toEqual({
      ok: false,
      errors: [{ column: 'domain', code: 'missing_value', message: 'domain: must not be empty' }],
    });
    expect(createInputOf(row({ id: '', domain: 'links.example.com', destination: '' }))).toEqual({
      ok: false,
      errors: [
        { column: 'destination', code: 'missing_value', message: 'destination: must not be empty' },
      ],
    });
  });

  it('leaves out an empty slug, so the confirm picks a random one', () => {
    expect(
      createInputOf(
        row({ id: '', domain: 'Links.Example.com', slug: '', destination: 'https://www.example.com' }),
      ),
    ).toEqual({
      ok: true,
      input: {
        domain: 'links.example.com',
        destination: 'https://www.example.com/',
        template: null,
        openGraph: 'fetch',
      },
      fields: [
        { field: 'domain', value: 'links.example.com' },
        { field: 'destination', value: 'https://www.example.com/' },
      ],
    });
  });

  it('reads only the cells that are not empty', () => {
    const cells = cellsOf(link(), {
      id: '',
      slug: 'Promo',
      title: '',
      status: '',
      og_passthrough: '',
      tags: 'b|a',
      utm_source: 's',
    });
    expect(createInputOf(cells)).toEqual({
      ok: true,
      input: {
        domain: 'links.example.com',
        slug: 'Promo',
        destination: 'https://www.example.com/',
        tags: ['b', 'a'],
        utm: { source: 's' },
        template: null,
        openGraph: 'fetch',
      },
      fields: [
        { field: 'domain', value: 'links.example.com' },
        { field: 'slug', value: 'Promo' },
        { field: 'destination', value: 'https://www.example.com/' },
        { field: 'tags', value: 'a|b' },
        { field: 'utm_source', value: 's' },
      ],
    });
  });

  it('keeps a tags cell with no tags out of the listed fields', () => {
    const result = createInputOf(
      row({ domain: 'links.example.com', destination: 'https://www.example.com/', tags: '|' }),
    );
    expect(result).toEqual({
      ok: true,
      input: {
        domain: 'links.example.com',
        destination: 'https://www.example.com/',
        tags: [],
        template: null,
        openGraph: 'fetch',
      },
      fields: [
        { field: 'domain', value: 'links.example.com' },
        { field: 'destination', value: 'https://www.example.com/' },
      ],
    });
  });

  it('refuses a bad cell', () => {
    expect(
      createInputOf(
        row({ domain: 'links.example.com', destination: 'https://www.example.com/', slug: '.x' }),
      ),
    ).toEqual({
      ok: false,
      errors: [
        {
          column: 'slug',
          code: 'invalid_value',
          message:
            'slug: must be 1-128 characters from A-Z a-z 0-9 - _ . ~ and not start with a dot',
        },
      ],
    });
  });
});

describe('parseCell', () => {
  it('parses each column with the REST rules', () => {
    expect(parseCell('status', '307')).toEqual({ ok: true, value: 307 });
    expect(parseCell('status', '0302')).toEqual({
      ok: false,
      message: 'must be 301, 302, 307 or 308',
    });
    expect(parseCell('status', '')).toEqual({ ok: false, message: 'must not be empty' });
    expect(parseCell('og_passthrough', 'tRuE')).toEqual({ ok: true, value: true });
    expect(parseCell('og_passthrough', '')).toEqual({ ok: false, message: 'must not be empty' });
    expect(parseCell('tags', '')).toEqual({ ok: true, value: [] });
    expect(parseCell('domain', '')).toEqual({ ok: false, message: 'must not be empty' });
    expect(parseCell('slug', '')).toEqual({ ok: false, message: 'must not be empty' });
    expect(parseCell('expired_destination', '')).toEqual({ ok: true, value: null });
    expect(parseCell('og_image_override', 'nope')).toEqual({
      ok: false,
      message: 'must be an http or https URL',
    });
    expect(parseCell('title', 'x'.repeat(501)).ok).toBe(false);
    expect(parseCell('title', 'x'.repeat(500))).toEqual({ ok: true, value: 'x'.repeat(500) });
    expect(parseCell('utm_term', 'x'.repeat(201)).ok).toBe(false);
    expect(parseCell('og_title_override', 'x'.repeat(301)).ok).toBe(false);
    expect(parseCell('og_description_override', 'x'.repeat(1001)).ok).toBe(false);
    expect(parseCell('og_site_name_override', 'x'.repeat(201)).ok).toBe(false);
    expect(parseCell('tags', Array.from({ length: 21 }, (_, i) => `t${i}`).join('|')).ok).toBe(
      false,
    );
  });
});
