import { env } from 'cloudflare:workers';
import { kvLinkKey } from '@andrewconnell/slingshot-core';
import { describe, expect, it } from 'vitest';
import { BOM, parseCsv, serializeCsv } from '../src/csv/codec';
import { CSV_COLUMNS, type CsvColumn } from '../src/csv/columns';
import {
  callApi,
  callApiText,
  createDomainViaApi,
  createLinkViaApi,
  newAccount,
  seedLinks,
} from './helpers/api';
import { mockFetch } from './helpers/fetch-mock';

const OG_PAGE = () =>
  new Response('<html><head><meta property="og:title" content="Hi"></head></html>', {
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });

// Serves every destination these tests create links for, so a create's
// OpenGraph fetch never reaches the network.
function serveDestinations(...paths: string[]) {
  return mockFetch(
    Object.fromEntries(paths.map((path) => [`GET https://www.example.com${path}`, OG_PAGE])),
  );
}

// An account with one domain and links Old (row 2 of a newest-first
// export is the last created) and three more.
async function setup() {
  const account = await newAccount();
  const host = await createDomainViaApi(account.token);
  const make = (body: Record<string, unknown>) =>
    createLinkViaApi(account.token, {
      domain: host,
      destination: 'https://www.example.com/',
      openGraph: 'skip',
      ...body,
    });
  const a = await make({ slug: 'a', title: '=cmd', tags: ['x', 'a|b'], utm: { source: 'news' } });
  const b = await make({ slug: 'b', title: 'Line 1\nLine 2', ogPassthrough: true });
  const c = await make({
    slug: 'c',
    startsAt: '2026-12-01T00:00:00Z',
    expiresAt: '2027-12-01T00:00:00Z',
    expiredDestination: 'https://www.example.com/gone',
    ogOverrides: { title: 'T', image: 'https://www.example.com/i.png' },
    status: 301,
  });
  const old = await make({ slug: 'old', title: 'Old' });
  return { ...account, host, links: [old, c, b, a] };
}

// A CSV as a header and rows of cells, for editing.
interface Table {
  header: string[];
  rows: string[][];
}

async function exportTable(token: string, query = ''): Promise<Table> {
  const { header, records } = parseCsv((await callApiText(token, `/bulk/export${query}`)).text);
  return { header, rows: records.map((r) => r.cells) };
}

function textOf(table: Table): string {
  return BOM + serializeCsv([table.header, ...table.rows]);
}

function cell(table: Table, row: string[], column: CsvColumn, value: string): void {
  row[table.header.indexOf(column)] = value;
}

// A row for a new link: every column empty but the ones given.
function newRow(table: Table, cells: Partial<Record<CsvColumn, string>>): string[] {
  return table.header.map((name) => cells[name as CsvColumn] ?? '');
}

async function dryRun(token: string, csv: string) {
  return callApi(token, 'POST', '/bulk/csv/dry-run', { csv });
}

async function apply(token: string, plan: { planId: string; digest: string }) {
  return callApi(token, 'POST', `/bulk/${plan.planId}/apply`, { digest: plan.digest });
}

// The plans stored for an account.
async function planCount(accountId: string): Promise<number> {
  const row = await env.DB.prepare('SELECT count(*) AS n FROM bulk_plan WHERE account_id = ?')
    .bind(accountId)
    .first<{ n: number }>();
  return row!.n;
}

async function counts(accountId: string, linkId: string) {
  const links = await env.DB.prepare(
    'SELECT count(*) AS n FROM link l JOIN domain d ON d.id = l.domain_id WHERE d.account_id = ?',
  )
    .bind(accountId)
    .first<{ n: number }>();
  const log = await env.DB.prepare('SELECT count(*) AS n FROM change_log WHERE link_id = ?')
    .bind(linkId)
    .first<{ n: number }>();
  return { links: links!.n, log: log!.n };
}

describe('POST /api/bulk/csv/dry-run', () => {
  it('finds nothing to change in an untouched export, also after a round trip with LF', async () => {
    const { token, links } = await setup();
    const exported = (await callApiText(token, '/bulk/export')).text;
    const res = await dryRun(token, exported);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.body).toMatchObject({
      operation: { kind: 'csv' },
      rows: links.length,
      unchanged: links.length,
      changes: [],
      creates: [],
      errors: [],
    });
    expect(res.body.planId).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.body.digest).toMatch(/^[0-9a-f]{64}$/);

    const { header, records } = parseCsv(exported);
    const resaved = serializeCsv([header, ...records.map((r) => r.cells)]).replaceAll('\r\n', '\n');
    const again = await dryRun(token, resaved);
    expect(again.body).toMatchObject({
      rows: links.length,
      unchanged: links.length,
      changes: [],
      creates: [],
      errors: [],
    });
  });

  it('plans a title edit, writes nothing, and applies it on confirm', async () => {
    const { accountId, token, host, links } = await setup();
    const [old] = links;
    const table = await exportTable(token);
    cell(table, table.rows[0]!, 'title', 'New');
    const kvBefore = await env.LINKS.get(kvLinkKey(host, 'old'));
    const before = await counts(accountId, old.id);

    const res = await dryRun(token, textOf(table));
    expect(res.status).toBe(200);
    expect(res.body.changes).toEqual([
      { row: 2, linkId: old.id, shortUrl: old.shortUrl, field: 'title', before: 'Old', after: 'New' },
    ]);
    expect(res.body).toMatchObject({ rows: 4, unchanged: 3, creates: [], errors: [] });
    expect((await callApi(token, 'GET', `/links/${old.id}`)).body).toEqual(old);
    expect(await counts(accountId, old.id)).toEqual(before);
    expect(await env.LINKS.get(kvLinkKey(host, 'old'))).toBe(kvBefore);

    const confirm = await apply(token, res.body);
    expect(confirm.status).toBe(200);
    expect(confirm.body).toEqual({
      planId: res.body.planId,
      applied: [{ linkId: old.id, shortUrl: old.shortUrl, row: 2 }],
      refused: [],
    });
    expect((await callApi(token, 'GET', `/links/${old.id}`)).body.title).toBe('New');
    const log = await env.DB.prepare(
      "SELECT batch_id FROM change_log WHERE link_id = ? AND action = 'update'",
    )
      .bind(old.id)
      .all<{ batch_id: string }>();
    expect(log.results).toEqual([{ batch_id: res.body.planId }]);
    expect(JSON.parse((await env.LINKS.get(kvLinkKey(host, 'old')))!).title).toBe('New');
  });

  it('creates Promo and promo as two links', async () => {
    const net = serveDestinations('/p');
    const { token, host } = await setup();
    const table = await exportTable(token);
    table.rows.push(
      newRow(table, { domain: host, slug: 'Promo', destination: 'https://www.example.com/p' }),
      newRow(table, { domain: host, slug: 'promo', destination: 'https://www.example.com/p' }),
    );
    const res = await dryRun(token, textOf(table));
    expect(res.body.errors).toEqual([]);
    expect(res.body.creates).toEqual([
      {
        row: 6,
        shortUrl: `https://${host}/Promo`,
        fields: [
          { field: 'domain', value: host },
          { field: 'slug', value: 'Promo' },
          { field: 'destination', value: 'https://www.example.com/p' },
        ],
      },
      {
        row: 7,
        shortUrl: `https://${host}/promo`,
        fields: [
          { field: 'domain', value: host },
          { field: 'slug', value: 'promo' },
          { field: 'destination', value: 'https://www.example.com/p' },
        ],
      },
    ]);
    const confirm = await apply(token, res.body);
    expect(confirm.body.refused).toEqual([]);
    expect(confirm.body.applied.map((r: { shortUrl: string }) => r.shortUrl)).toEqual([
      `https://${host}/Promo`,
      `https://${host}/promo`,
    ]);
    for (const { linkId } of confirm.body.applied) {
      const link = (await callApi(token, 'GET', `/links/${linkId}`)).body;
      expect(link).toMatchObject({ source: 'created', status: 302, og: { title: 'Hi' } });
    }
    expect(net.unmatched).toEqual([]);
  });

  it('needs only a domain and a destination for a new link, and picks a random slug at confirm', async () => {
    serveDestinations('/r');
    const { token, host } = await setup();
    const csv = `id,domain,slug,destination,title,status,og_passthrough\n,${host},,https://www.example.com/r,,,\n`;
    const res = await dryRun(token, csv);
    expect(res.body.errors).toEqual([]);
    expect(res.body.creates).toEqual([
      {
        row: 2,
        shortUrl: null,
        fields: [
          { field: 'domain', value: host },
          { field: 'destination', value: 'https://www.example.com/r' },
        ],
      },
    ]);
    const confirm = await apply(token, res.body);
    const [applied] = confirm.body.applied;
    const link = (await callApi(token, 'GET', `/links/${applied.linkId}`)).body;
    expect(link.slug).toHaveLength(7);
    expect(link).toMatchObject({ status: 302, ogPassthrough: false, title: null });
    expect(applied).toEqual({ linkId: link.id, shortUrl: link.shortUrl, row: 2 });
  });

  it('refuses a second new link with the same slug, and one whose slug is taken', async () => {
    const { token, host } = await setup();
    const csv = [
      'id,domain,slug,destination',
      `,${host},dup,https://www.example.com/`,
      `,${host},dup,https://www.example.com/`,
      `,${host},old,https://www.example.com/`,
    ].join('\n');
    const res = await dryRun(token, csv);
    expect(res.body.creates.map((c: { row: number }) => c.row)).toEqual([2]);
    expect(res.body.errors).toEqual([
      {
        row: 3,
        linkId: null,
        column: null,
        code: 'slug_taken',
        message: `dup is already a link on ${host}.`,
      },
      {
        row: 4,
        linkId: null,
        column: null,
        code: 'slug_taken',
        message: `old is already a link on ${host}.`,
      },
    ]);
  });

  it('claims a slug a link moves to, and refuses a swap', async () => {
    const { token, host, links } = await setup();
    const [old, c, b, a] = links;
    const other = await createDomainViaApi(token);
    const dest = 'https://www.example.com/';
    const res = await dryRun(
      token,
      [
        'id,domain,slug,destination',
        // old moves to the other domain, keeping its slug
        `${old.id},${other},old,${dest}`,
        // c takes the slug old leaves, which is still taken until the confirm
        `${c.id},${host},old,${dest}`,
        // claimed by row 2 within this CSV
        `,${other},old,${dest}`,
      ].join('\n'),
    );
    expect(res.body.changes).toEqual([
      { row: 2, linkId: old.id, shortUrl: old.shortUrl, field: 'domain', before: host, after: other },
    ]);
    expect(res.body.errors).toEqual([
      { row: 3, linkId: c.id, column: null, code: 'slug_taken', message: `old is already a link on ${host}.` },
      { row: 4, linkId: null, column: null, code: 'slug_taken', message: `old is already a link on ${other}.` },
    ]);
    expect(res.body.creates).toEqual([]);

    const swap = await dryRun(token, `id,slug\n${a.id},b\n${b.id},a\n`);
    expect(swap.body.errors).toEqual([
      { row: 2, linkId: a.id, column: null, code: 'slug_taken', message: `b is already a link on ${host}.` },
      { row: 3, linkId: b.id, column: null, code: 'slug_taken', message: `a is already a link on ${host}.` },
    ]);
  });

  it('lists a slug a spreadsheet turned into a number as a change', async () => {
    const { token, host } = await setup();
    const zeros = await createLinkViaApi(token, {
      domain: host,
      slug: '007',
      destination: 'https://www.example.com/',
      openGraph: 'skip',
    });
    const res = await dryRun(token, `id,slug\n${zeros.id},7\n`);
    expect(res.body.changes).toEqual([
      { row: 2, linkId: zeros.id, shortUrl: zeros.shortUrl, field: 'slug', before: '007', after: '7' },
    ]);
  });

  it('refuses a row changed after the export', async () => {
    const { token, links } = await setup();
    const [old] = links;
    const table = await exportTable(token);
    cell(table, table.rows[0]!, 'title', 'New');
    await callApi(token, 'PATCH', `/links/${old.id}`, { title: 'Elsewhere' });
    const res = await dryRun(token, textOf(table));
    expect(res.body.errors).toEqual([
      {
        row: 2,
        linkId: old.id,
        column: 'updated_at',
        code: 'stale',
        message: 'The link changed after the export. Export it again.',
      },
    ]);
    expect(res.body.changes).toEqual([]);
    expect(res.body.unchanged).toBe(3);
  });

  it('refuses at confirm a link changed or deleted after the dry run, and a slug taken since', async () => {
    serveDestinations('/n');
    const { token, host, links } = await setup();
    const [old, c] = links;
    const table = await exportTable(token);
    cell(table, table.rows[0]!, 'title', 'New');
    cell(table, table.rows[1]!, 'title', 'New');
    table.rows.push(
      newRow(table, { domain: host, slug: 'New-1', destination: 'https://www.example.com/n' }),
    );
    const plan = (await dryRun(token, textOf(table))).body;
    expect(plan.changes).toHaveLength(2);

    await callApi(token, 'PATCH', `/links/${old.id}`, { title: 'Elsewhere' });
    expect((await callApi(token, 'DELETE', `/links/${c.id}`)).status).toBe(204);
    await createLinkViaApi(token, {
      domain: host,
      slug: 'New-1',
      destination: 'https://www.example.com/other',
      openGraph: 'skip',
    });

    const confirm = await apply(token, plan);
    expect(confirm.body.applied).toEqual([]);
    expect(confirm.body.refused).toEqual([
      {
        linkId: old.id,
        shortUrl: old.shortUrl,
        row: 2,
        code: 'changed',
        message: 'The link changed after the dry run.',
      },
      {
        linkId: c.id,
        shortUrl: c.shortUrl,
        row: 3,
        code: 'gone',
        message: 'The link was deleted after the dry run.',
      },
      {
        linkId: null,
        shortUrl: `https://${host}/New-1`,
        row: 6,
        code: 'slug_taken',
        message: `New-1 is already a link on ${host}.`,
      },
    ]);

    const again = await apply(token, plan);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('plan_applied');
  });

  it('refuses at confirm a random-slug link whose domain was deleted after the dry run', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const plan = (await dryRun(token, `id,domain,destination\n,${host},https://www.example.com/\n`))
      .body;
    expect(plan.creates).toHaveLength(1);
    expect((await callApi(token, 'DELETE', `/domains/${host}`)).status).toBe(204);
    const confirm = await apply(token, plan);
    expect(confirm.body.applied).toEqual([]);
    expect(confirm.body.refused).toEqual([
      {
        linkId: null,
        shortUrl: null,
        row: 2,
        code: 'unknown_domain',
        message: 'No such domain in this account.',
      },
    ]);
  });

  it('refuses unknown, repeated and malformed ids', async () => {
    const { token, links } = await setup();
    const [old] = links;
    const foreign = await setup();
    const csv = [
      'id,title',
      `${foreign.links[0].id},X`,
      `${old.id},A`,
      `${old.id},B`,
      'abc,C',
    ].join('\n');
    const res = await dryRun(token, csv);
    expect(res.body.errors).toEqual([
      {
        row: 2,
        linkId: foreign.links[0].id,
        column: 'id',
        code: 'not_found',
        message: 'The link is not in this account.',
      },
      {
        row: 4,
        linkId: old.id,
        column: 'id',
        code: 'duplicate_id',
        message: 'This link is already on row 3.',
      },
      { row: 5, linkId: null, column: 'id', code: 'invalid_value', message: 'id: must be a link id' },
    ]);
    expect(res.body.changes).toEqual([
      { row: 3, linkId: old.id, shortUrl: old.shortUrl, field: 'title', before: 'Old', after: 'A' },
    ]);
    // the other account's link is untouched
    expect((await callApi(foreign.token, 'GET', `/links/${foreign.links[0].id}`)).body.title).toBe(
      'Old',
    );
  });

  it('refuses loops, bad schedules, unknown domains and new links without a destination', async () => {
    const { token, host, links } = await setup();
    const [old, c, b] = links;
    const errorsOf = async (csv: string) => (await dryRun(token, csv)).body.errors;

    expect(await errorsOf(`id,destination\n${old.id},${old.shortUrl}\n`)).toEqual([
      { row: 2, linkId: old.id, column: null, code: 'destination_loops', message: 'The destination is this short link itself.' },
    ]);
    expect(
      await errorsOf(`id,expires_at,expired_destination\n${b.id},2027-01-01T00:00:00Z,https://${host}/b\n`),
    ).toEqual([
      { row: 2, linkId: b.id, column: null, code: 'destination_loops', message: 'The expiredDestination is this short link itself.' },
    ]);
    // a new slug is checked against the destination too
    expect(await errorsOf(`id,slug,destination\n${old.id},loop,https://${host}/loop\n`)).toEqual([
      { row: 2, linkId: old.id, column: null, code: 'destination_loops', message: 'The destination is this short link itself.' },
    ]);
    expect(
      await errorsOf(`id,domain,slug,destination\n,${host},self,https://${host}/self\n`),
    ).toEqual([
      { row: 2, linkId: null, column: null, code: 'destination_loops', message: 'The destination is this short link itself.' },
    ]);
    expect(
      await errorsOf(`id,starts_at,expires_at\n${c.id},2027-12-01T00:00:00Z,2026-12-01T00:00:00Z\n`),
    ).toEqual([
      { row: 2, linkId: c.id, column: null, code: 'invalid_schedule', message: 'expiresAt must be after startsAt.' },
    ]);
    // merged with the link's own starts_at
    expect(await errorsOf(`id,expires_at\n${c.id},2026-11-01T00:00:00Z\n`)).toEqual([
      { row: 2, linkId: c.id, column: null, code: 'invalid_schedule', message: 'expiresAt must be after startsAt.' },
    ]);
    expect(
      await errorsOf(
        `id,domain,destination,starts_at,expires_at\n,${host},https://www.example.com/new,2027-01-01T00:00:00Z,2026-01-01T00:00:00Z\n`,
      ),
    ).toEqual([
      { row: 2, linkId: null, column: null, code: 'invalid_schedule', message: 'expiresAt must be after startsAt.' },
    ]);
    expect(
      await errorsOf(`id,domain,destination,expired_destination\n,${host},https://www.example.com/new,https://www.example.com/x\n`),
    ).toEqual([
      { row: 2, linkId: null, column: null, code: 'invalid_schedule', message: 'expiredDestination needs expiresAt.' },
    ]);
    expect(
      await errorsOf(`id,domain,destination\n,nope.example.net,https://www.example.com/\n${old.id},nope.example.net,${old.destination}\n`),
    ).toEqual([
      { row: 2, linkId: null, column: null, code: 'unknown_domain', message: 'No such domain in this account.' },
      { row: 3, linkId: old.id, column: null, code: 'unknown_domain', message: 'No such domain in this account.' },
    ]);
    expect(await errorsOf(`id,domain\n,${host}\n`)).toEqual([
      { row: 2, linkId: null, column: 'destination', code: 'missing_value', message: 'destination: must not be empty' },
    ]);
  });
});

describe('POST /api/bulk/csv/dry-run with spreadsheet output', () => {
  it('reads what Excel saves: BOM, CRLF, TRUE, a multi-line title and a guarded formula', async () => {
    const { token, links } = await setup();
    const [old, c, b, a] = links;
    const table = await exportTable(token);
    // Excel writes booleans in capitals and quotes only what needs it
    const passthrough = table.header.indexOf('og_passthrough');
    for (const row of table.rows) {
      row[passthrough] = row[passthrough]!.toUpperCase();
    }
    cell(table, table.rows[0]!, 'title', '=cmd');
    const text = textOf(table);
    expect(text).toContain('TRUE');
    expect(text).toContain('"Line 1\nLine 2"');
    expect(text).toContain("'=cmd");
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(text).toContain('\r\n');

    const res = await dryRun(token, text);
    expect(res.body.errors).toEqual([]);
    expect(res.body.changes).toEqual([
      { row: 2, linkId: old.id, shortUrl: old.shortUrl, field: 'title', before: 'Old', after: '=cmd' },
    ]);
    expect(res.body.unchanged).toBe(3);
    await apply(token, res.body);
    expect((await callApi(token, 'GET', `/links/${old.id}`)).body.title).toBe('=cmd');
    for (const link of [c, b, a]) {
      expect((await callApi(token, 'GET', `/links/${link.id}`)).body).toEqual(link);
    }
  });

  it('refuses a date a spreadsheet reformatted, naming the column', async () => {
    const { token, links } = await setup();
    const c = links[1];
    const res = await dryRun(token, `id,expires_at\n${c.id},12/13/2026\n`);
    expect(res.body.errors).toEqual([
      {
        row: 2,
        linkId: c.id,
        column: 'expires_at',
        code: 'invalid_value',
        message: 'expires_at: must be an ISO 8601 date-time with an offset',
      },
    ]);
    expect(res.body.changes).toEqual([]);
  });

  it('changes only the columns the CSV has', async () => {
    const { token, links } = await setup();
    const [old, c, b, a] = links;
    const res = await dryRun(token, `id,title\n${old.id},One\n${c.id},Two\n${b.id},\n${a.id},=cmd\n`);
    expect(res.body.changes.map((ch: { field: string; after: string | null }) => [ch.field, ch.after])).toEqual([
      ['title', 'One'],
      ['title', 'Two'],
      ['title', null],
    ]);
    expect(res.body.unchanged).toBe(1);
    await apply(token, res.body);
    const after = (await callApi(token, 'GET', `/links/${c.id}`)).body;
    expect(after).toEqual({ ...c, title: 'Two', updatedAt: after.updatedAt });
  });
});

describe('POST /api/bulk/csv/dry-run refusals', () => {
  it('refuses a header without id, with an unknown or a repeated column', async () => {
    const { token, accountId } = await newAccount();
    const refusal = async (csv: string) => {
      const res = await dryRun(token, csv);
      expect(res.status).toBe(400);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      return res.body.error;
    };
    expect(await refusal('title\nx\n')).toEqual({
      code: 'invalid_csv',
      message: 'The CSV needs an id column.',
    });
    expect(await refusal('id,foo\n,x\n')).toEqual({
      code: 'invalid_csv',
      message: 'Unknown column "foo".',
    });
    expect(await refusal('id,title,title\n,x,y\n')).toEqual({
      code: 'invalid_csv',
      message: 'Column "title" appears twice.',
    });
    expect(await refusal('id,title\n1,"abc')).toEqual({
      code: 'invalid_csv',
      message: 'Row 2 has an unterminated quoted cell.',
    });
    const empty = await dryRun(token, '');
    expect(empty.status).toBe(400);
    expect(empty.body.error.code).toBe('invalid_request');
    // nothing was stored
    expect(await planCount(accountId)).toBe(0);
  });

  it('refuses more than 1000 rows', async () => {
    const { token, accountId } = await newAccount();
    const rows = Array.from({ length: 1001 }, () => `${crypto.randomUUID()},x`);
    const res = await dryRun(token, `id,title\n${rows.join('\n')}\n`);
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual({
      code: 'too_many_rows',
      message: 'The CSV has more than 1000 rows. Split it.',
    });
    expect(await planCount(accountId)).toBe(0);
  });

  it('counts plan items, not fields, against the limit of 100', async () => {
    const { token, accountId } = await newAccount();
    const host = await createDomainViaApi(token);
    const ids = await seedLinks(accountId, host, 101);
    const csv = (n: number) =>
      `id,title,status\n${ids.slice(0, n).map((id) => `${id},New,301`).join('\n')}\n`;
    const res = await dryRun(token, csv(101));
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual({
      code: 'too_many_changes',
      message: 'More than 100 rows change or create a link. Split the CSV.',
    });
    expect(await planCount(accountId)).toBe(0);
    const ok = await dryRun(token, csv(100));
    expect(ok.status).toBe(200);
    expect(ok.body.changes).toHaveLength(200);
  });

  it('refuses more than 25 rows that fetch OpenGraph data', async () => {
    const { token, accountId } = await newAccount();
    const host = await createDomainViaApi(token);
    const creates = (n: number) =>
      Array.from({ length: n }, (_, i) => `,${host},https://www.example.com/${i}`);
    const message =
      'More than 25 rows create a link or change a destination, and each one fetches OpenGraph data. Split the CSV.';
    const many = await dryRun(token, `id,domain,destination\n${creates(26).join('\n')}\n`);
    expect(many.status).toBe(400);
    expect(many.body.error).toEqual({ code: 'too_many_fetches', message });

    const [id] = await seedLinks(accountId, host, 1);
    const mixed = [...creates(25), `${id},${host},https://www.example.com/new`];
    const res = await dryRun(token, `id,domain,destination\n${mixed.join('\n')}\n`);
    expect(res.body.error).toEqual({ code: 'too_many_fetches', message });
    expect(await planCount(accountId)).toBe(0);
    const fits = await dryRun(token, `id,domain,destination\n${creates(25).join('\n')}\n`);
    expect(fits.status).toBe(200);
    expect(fits.body.creates).toHaveLength(25);
  });
});

describe('POST /api/bulk/csv/dry-run duplicate guard', () => {
  const HEADER =
    'id,domain,slug,destination,utm_source,utm_medium,utm_campaign,utm_term,utm_content\n';
  const DUP = 'https://www.example.com/dup';

  // A create row: the slug, then the five UTM cells.
  const createRow = (host: string, destination: string, slug = '', utm = ',,,,') =>
    `,${host},${slug},${destination},${utm}\n`;

  const refusalFor = (row: number, shortUrl: string) => ({
    row,
    linkId: null,
    column: null,
    code: 'possible_duplicate',
    message: `${shortUrl} already has this destination and these UTM values. Remove the row, or give it a slug to create another link.`,
  });

  const seed = (token: string, domain: string, extra: Record<string, unknown> = {}) =>
    createLinkViaApi(token, { domain, destination: DUP, openGraph: 'skip', ...extra });

  it('refuses an empty-slug row that matches a link, and plans the rest', async () => {
    const { token, host } = await setup();
    const link = await seed(token, host);
    const res = await dryRun(
      token,
      HEADER + createRow(host, DUP) + createRow(host, 'https://www.example.com/fresh'),
    );
    expect(res.body.errors).toEqual([refusalFor(2, link.shortUrl)]);
    expect(res.body.creates.map((c: { row: number }) => c.row)).toEqual([3]);
  });

  it('matches a destination spelled differently', async () => {
    const { token, host } = await setup();
    const res = await dryRun(token, HEADER + createRow(host, 'https://www.example.com'));
    expect(res.body.errors).toMatchObject([{ row: 2, code: 'possible_duplicate' }]);
    expect(res.body.creates).toEqual([]);
  });

  it('names the newest of several matches', async () => {
    const { token, host } = await setup();
    const older = await seed(token, host);
    const newer = await seed(token, host);
    await env.DB.prepare('UPDATE link SET created_at = ? WHERE id = ?')
      .bind('2020-01-01T00:00:00.000Z', older.id)
      .run();
    const res = await dryRun(token, HEADER + createRow(host, DUP));
    expect(res.body.errors).toEqual([refusalFor(2, newer.shortUrl)]);
  });

  it('does not refuse a row that differs in one UTM value', async () => {
    const { token, host } = await setup();
    const utm = { source: 's', medium: 'm', campaign: 'c', term: 't', content: 'n' };
    const link = await seed(token, host, { utm });
    const same = Object.values(utm);
    // the same five values, then each one changed in turn
    const rows = [same, ...same.map((_, i) => same.map((v, j) => (i === j ? 'x' : v)))];
    const res = await dryRun(
      token,
      HEADER + rows.map((cells) => createRow(host, DUP, '', cells.join(','))).join(''),
    );
    expect(res.body.errors).toEqual([refusalFor(2, link.shortUrl)]);
    expect(res.body.creates.map((c: { row: number }) => c.row)).toEqual([3, 4, 5, 6, 7]);
  });

  it('compares an empty UTM cell with an unset value, and UTM values by case', async () => {
    const { token, host } = await setup();
    const link = await seed(token, host, { utm: { source: 'news', medium: 'email' } });
    const res = await dryRun(
      token,
      HEADER +
        createRow(host, DUP, '', 'news,email,,,') +
        createRow(host, DUP, '', 'news,,,,') +
        createRow(host, DUP, '', 'News,email,,,') +
        createRow(host, DUP, '', 'news,email,x,,'),
    );
    expect(res.body.errors).toEqual([refusalFor(2, link.shortUrl)]);
    expect(res.body.creates.map((c: { row: number }) => c.row)).toEqual([3, 4, 5]);
  });

  it("does not refuse a slugged row, another domain, or another account's link", async () => {
    const { token, host } = await setup();
    const secondHost = await createDomainViaApi(token);
    await seed(token, host);
    const other = await newAccount();
    const otherHost = await createDomainViaApi(other.token);
    await seed(other.token, otherHost, { destination: 'https://www.example.com/other' });
    const res = await dryRun(
      token,
      HEADER +
        createRow(host, DUP, 'mine') +
        createRow(secondHost, DUP) +
        createRow(host, 'https://www.example.com/other'),
    );
    expect(res.body.errors).toEqual([]);
    expect(res.body.creates).toHaveLength(3);
  });

  it('plans two identical new rows', async () => {
    const { token, host } = await setup();
    const row = createRow(host, 'https://www.example.com/fresh');
    const res = await dryRun(token, HEADER + row + row);
    expect(res.body.errors).toEqual([]);
    expect(res.body.creates).toHaveLength(2);
  });
});
