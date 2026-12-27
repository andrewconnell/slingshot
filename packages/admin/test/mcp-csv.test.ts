import { describe, expect, it } from 'vitest';
import { parseCsv, serializeCsv } from '../src/csv/codec';
import { CSV_COLUMNS } from '../src/csv/columns';
import { callApi, createDomainViaApi, createLinkViaApi, newAccount } from './helpers/api';
import { callTool, listTools } from './helpers/mcp';

// An account with four links on one domain.
async function setup() {
  const account = await newAccount();
  const host = await createDomainViaApi(account.token);
  const links = [];
  for (const slug of ['a', 'b', 'c', 'd']) {
    links.push(
      await createLinkViaApi(account.token, {
        domain: host,
        slug,
        title: 'Old',
        destination: 'https://www.example.com/',
        openGraph: 'skip',
      }),
    );
  }
  return { ...account, host, links };
}

describe('csv_dry_run', () => {
  it('plans like the REST dry run, and bulk_confirm applies the plan', async () => {
    const { token, links } = await setup();
    const exported = (await callTool(token, 'csv_export')).structured.csv as string;
    const { header, records } = parseCsv(exported);
    const title = CSV_COLUMNS.indexOf('title');
    // the newest link is the first row
    records[0]!.cells[title] = 'New';
    const csv = serializeCsv([header, ...records.map((r) => r.cells)]);
    const newest = links[3];

    const result = await callTool(token, 'csv_dry_run', { csv });
    expect(result.isError).toBe(false);
    const plan = result.structured;
    expect(Object.keys(plan)).toEqual([
      'planId',
      'digest',
      'expiresAt',
      'operation',
      'rows',
      'unchanged',
      'changes',
      'creates',
      'errors',
    ]);
    expect(plan).toMatchObject({
      operation: { kind: 'csv' },
      rows: 4,
      unchanged: 3,
      changes: [
        { row: 2, linkId: newest.id, shortUrl: newest.shortUrl, field: 'title', before: 'Old', after: 'New' },
      ],
      creates: [],
      errors: [],
    });
    expect(result.text[0]).toBe(
      `Dry run: 1 change on 1 link, 0 new links, 0 errors, 3 unchanged among 4 rows. Nothing was written. To apply, call bulk_confirm with planId ${plan.planId} and digest ${plan.digest} before ${plan.expiresAt}.`,
    );
    expect((await callApi(token, 'GET', `/links/${newest.id}`)).body.title).toBe('Old');

    const confirm = await callTool(token, 'bulk_confirm', {
      planId: plan.planId,
      digest: plan.digest,
    });
    expect(confirm.isError).toBe(false);
    expect(confirm.structured.applied).toEqual([
      { linkId: newest.id, shortUrl: newest.shortUrl, row: 2 },
    ]);
    expect((await callApi(token, 'GET', `/links/${newest.id}`)).body.title).toBe('New');
  });

  it('counts the links, new links and errors of a mixed plan', async () => {
    const { token, host, links } = await setup();
    const [a, b] = links;
    const csv = [
      'id,domain,title,status',
      `${a.id},${host},One,301`,
      `${b.id},${host},Two,`,
      `,${host},New,`,
    ].join('\n');
    const result = await callTool(token, 'csv_dry_run', { csv });
    const plan = result.structured;
    expect(plan.errors).toEqual([
      {
        row: 3,
        linkId: b.id,
        column: 'status',
        code: 'missing_value',
        message: 'status: must not be empty',
      },
      {
        row: 4,
        linkId: null,
        column: 'destination',
        code: 'missing_value',
        message: 'destination: must not be empty',
      },
    ]);
    expect(result.text[0]).toBe(
      `Dry run: 2 changes on 1 link, 0 new links, 2 errors, 0 unchanged among 3 rows. Nothing was written. To apply, call bulk_confirm with planId ${plan.planId} and digest ${plan.digest} before ${plan.expiresAt}.`,
    );
  });

  it('refuses bad input and a CSV without an id column', async () => {
    const { token } = await newAccount();
    const empty = await callTool(token, 'csv_dry_run', { csv: '' });
    expect(empty.isError).toBe(true);
    expect(empty.text.join('')).toContain('Input validation error');
    const extra = await callTool(token, 'csv_dry_run', { csv: 'id\n', nope: 1 });
    expect(extra.isError).toBe(true);
    expect(extra.text.join('')).toContain('Input validation error');

    const header = await callTool(token, 'csv_dry_run', { csv: 'title\nx\n' });
    expect(header.isError).toBe(true);
    expect(header.text[0]).toBe('invalid_csv: The CSV needs an id column.');
  });
});

describe('csv tool descriptions', () => {
  it('say that a row matching an existing link is refused', async () => {
    const { token } = await newAccount();
    const tools = await listTools(token);
    const description = (name: string) => tools.find((t) => t.name === name)?.description;
    expect(description('csv_dry_run')).toContain(
      'A row that creates a link with an empty slug is refused as possible_duplicate when the domain already has a link with the same destination and UTM values: remove the row, or give it a slug to create another link.',
    );
    expect(description('bulk_confirm')).toContain(
      'After a confirm that failed or was cut off, some changes may have been applied: run the dry run again. It refuses a new-link row when a matching link exists, so check the link each refusal names before you remove the row.',
    );
    for (const name of ['csv_dry_run', 'bulk_confirm']) {
      expect(description(name)).not.toMatch(/not protected|second create/);
    }
  });
});
