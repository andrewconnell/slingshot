import { describe, expect, it } from 'vitest';
import { BOM, parseCsv } from '../src/csv/codec';
import { CSV_COLUMNS } from '../src/csv/columns';
import {
  callApi,
  callApiText,
  createDomainViaApi,
  createLinkViaApi,
  newAccount,
  seedLinks,
} from './helpers/api';
import { callTool } from './helpers/mcp';

async function setup() {
  const account = await newAccount();
  const host = await createDomainViaApi(account.token);
  const first = await createLinkViaApi(account.token, {
    domain: host,
    slug: 'one',
    destination: 'https://www.example.com/one',
    title: '=cmd',
    tags: ['b', 'a|x'],
    utm: { source: 'news' },
    openGraph: 'skip',
  });
  const second = await createLinkViaApi(account.token, {
    domain: host,
    slug: 'two',
    destination: 'https://www.example.com/two',
    openGraph: 'skip',
  });
  return { ...account, host, first, second };
}

describe('GET /api/bulk/export', () => {
  it('exports the filtered links as CSV, newest first', async () => {
    const { token, host, first, second } = await setup();
    const res = await callApiText(token, `/bulk/export?domain=${host}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('Content-Disposition')).toBe(
      'attachment; filename="slingshot-links.csv"',
    );
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.text.startsWith(BOM)).toBe(true);
    expect(res.text.charCodeAt(0)).toBe(0xfeff);
    expect(res.text.slice(1).split('\r\n')[0]).toBe(CSV_COLUMNS.join(','));
    expect(res.text).toContain("'=cmd");

    const { header, records } = parseCsv(res.text);
    expect(header).toEqual([...CSV_COLUMNS]);
    expect(records).toHaveLength(2);
    const cell = (i: number, name: (typeof CSV_COLUMNS)[number]) =>
      records[i]!.cells[CSV_COLUMNS.indexOf(name)];
    expect(cell(0, 'id')).toBe(second.id);
    expect(cell(1, 'id')).toBe(first.id);

    // the tags cell is sorted, as the API returns tags
    expect(cell(1, 'tags')).toBe('a\\|x|b');
    expect(cell(1, 'title')).toBe('=cmd');
    expect(cell(1, 'utm_source')).toBe('news');
    expect(cell(1, 'short_url')).toBe(first.shortUrl);
    expect(cell(1, 'updated_at')).toBe(first.updatedAt);
    expect(cell(1, 'status')).toBe('302');

    // a link with no optional fields
    expect(cell(0, 'title')).toBe('');
    expect(cell(0, 'tags')).toBe('');
    expect(cell(0, 'utm_source')).toBe('');
    expect(cell(0, 'starts_at')).toBe('');
    expect(cell(0, 'og_passthrough')).toBe('false');
  });

  it('writes og_passthrough and the overrides as stored', async () => {
    const { token, host } = await setup();
    const link = await createLinkViaApi(token, {
      domain: host,
      slug: 'og',
      destination: 'https://www.example.com/og',
      ogPassthrough: true,
      ogOverrides: { title: 'T' },
      openGraph: 'skip',
    });
    const { records } = parseCsv((await callApiText(token, `/bulk/export?slug=og`)).text);
    expect(records).toHaveLength(1);
    expect(records[0]!.cells[0]).toBe(link.id);
    expect(records[0]!.cells[CSV_COLUMNS.indexOf('og_passthrough')]).toBe('true');
    expect(records[0]!.cells[CSV_COLUMNS.indexOf('og_title_override')]).toBe('T');
  });

  it('filters, and never shows another account', async () => {
    const { token, host, first } = await setup();
    const other = await setup();

    const tagged = parseCsv((await callApiText(token, '/bulk/export?tag=b')).text);
    expect(tagged.records.map((r) => r.cells[0])).toEqual([first.id]);

    const unknown = await callApiText(token, '/bulk/export?domain=nope.example.net');
    expect(unknown.status).toBe(200);
    expect(unknown.text).toBe(`${BOM}${CSV_COLUMNS.join(',')}\r\n`);

    // another account's domain matches nothing
    const foreign = await callApiText(token, `/bulk/export?domain=${other.host}`);
    expect(parseCsv(foreign.text).records).toEqual([]);

    const all = parseCsv((await callApiText(token, '/bulk/export')).text);
    expect(all.records).toHaveLength(2);
    expect(host).not.toBe(other.host);
  });

  it('answers a domain that is not a hostname with the header line only', async () => {
    const { token } = await setup();
    const res = await callApiText(token, '/bulk/export?domain=not%20a%20host');
    expect(res.status).toBe(200);
    expect(res.text).toBe(`${BOM}${CSV_COLUMNS.join(',')}\r\n`);
  });

  it('refuses more than 1000 links and allows exactly 1000', async () => {
    const { token, accountId } = await newAccount();
    const host = await createDomainViaApi(token);
    await seedLinks(accountId, host, 1001);
    const res = await callApi(token, 'GET', `/bulk/export?domain=${host}`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('too_many_links');
    expect(res.body.error.message).toBe('More than 1000 links match. Narrow the filter.');

    const exact = await newAccount();
    const exactHost = await createDomainViaApi(exact.token);
    await seedLinks(exact.accountId, exactHost, 1000);
    const ok = await callApiText(exact.token, `/bulk/export?domain=${exactHost}`);
    expect(ok.status).toBe(200);
    expect(parseCsv(ok.text).records).toHaveLength(1000);
  });
});

describe('csv_export', () => {
  it('returns the REST body', async () => {
    const { token, host } = await setup();
    const rest = await callApiText(token, `/bulk/export?domain=${host}`);
    const result = await callTool(token, 'csv_export', { domain: host });
    expect(result.isError).toBe(false);
    expect(result.structured.rows).toBe(2);
    expect(result.structured.csv).toBe(rest.text);
    expect(result.text[0]).toBe(
      'Exported 2 links as CSV. Edit it, then send the whole text to csv_dry_run.',
    );
  });

  it('refuses unknown input and reports a refusal', async () => {
    const { token, accountId } = await newAccount();
    const bad = await callTool(token, 'csv_export', { nope: 1 });
    expect(bad.isError).toBe(true);
    expect(bad.text.join('')).toContain('Input validation error');

    const host = await createDomainViaApi(token);
    await seedLinks(accountId, host, 1001);
    const big = await callTool(token, 'csv_export', { domain: host });
    expect(big.isError).toBe(true);
    expect(big.text[0]).toBe('too_many_links: More than 1000 links match. Narrow the filter.');
  });
});
