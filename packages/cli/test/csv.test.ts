import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { csv } from '../src/commands/csv.ts';
import { UsageError } from '../src/config.ts';
import { testDeps } from './helpers/deps.ts';
import { fakeFetch, jsonReply } from './helpers/fetch.ts';

const env = {
  SLINGSHOT_API_URL: 'https://links.example.com',
  SLINGSHOT_API_TOKEN: 'slt_secret_value',
};
const base = 'https://links.example.com/api/bulk';
const planId = '0b5c3d3e-5d2c-4b43-9d3e-1a2b3c4d5e6f';
const digest = 'a'.repeat(64);

afterEach(() => {
  vi.restoreAllMocks();
});

function plan(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    planId,
    digest,
    expiresAt: '2026-12-12T00:15:00.000Z',
    operation: { kind: 'csv' },
    rows: 4,
    unchanged: 1,
    changes: [
      {
        row: 2,
        linkId: 'l1',
        shortUrl: 'https://aconn.me/a',
        field: 'title',
        before: null,
        after: 'Hello',
      },
      {
        row: 2,
        linkId: 'l1',
        shortUrl: 'https://aconn.me/a',
        field: 'destination',
        before: 'https://x.test/',
        after: 'https://y.test/',
      },
    ],
    creates: [
      { row: 3, shortUrl: null, fields: [{ field: 'domain', value: 'aconn.me' }] },
      { row: 5, shortUrl: 'https://aconn.me/new', fields: [] },
      { row: 6, shortUrl: null, fields: [] },
    ],
    errors: [
      { row: 4, linkId: null, column: 'status', code: 'invalid_value', message: 'bad' },
      { row: 7, linkId: null, column: null, code: 'duplicate', message: 'twice' },
    ],
    ...over,
  };
}

describe('csv export', () => {
  it('writes the body byte for byte, BOM included, and prints the size', async () => {
    const body = '﻿id,slug\r\n1,a\r\n';
    const { fetch, calls } = fakeFetch({
      [`GET ${base}/export`]: new Response(new TextEncoder().encode(body), {
        headers: { 'content-type': 'text/csv' },
      }),
    });
    const deps = testDeps({ env, fetch });
    expect(await csv(['export', '--out', 'links.csv'], deps)).toBe(0);
    const written = readFileSync(join(deps.cwd, 'links.csv'));
    expect([...written.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(written.toString('utf8')).toBe(body);
    expect(deps.stdout).toEqual([`Wrote links.csv (${written.length} bytes).`]);
    expect(calls[0]?.headers.get('accept')).toBe('text/csv');
    expect(calls[0]?.headers.get('authorization')).toBe('Bearer slt_secret_value');
  });

  it('sends the domain, tag and q filters', async () => {
    const { fetch, calls } = fakeFetch({
      [`GET ${base}/export?domain=aconn.me&tag=a+b&q=x%26y`]: new Response('h\r\n'),
    });
    const deps = testDeps({ env: { SLINGSHOT_API_TOKEN: 'slt_x' }, fetch });
    expect(
      await csv(
        [
          'export',
          '--out',
          'o.csv',
          '--domain',
          'aconn.me',
          '--tag',
          'a b',
          '--q',
          'x&y',
          '--api-url',
          'https://links.example.com',
        ],
        deps,
      ),
    ).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it('refuses without --out', async () => {
    await expect(csv(['export'], testDeps({ env }))).rejects.toBeInstanceOf(
      UsageError,
    );
  });

  it('reports a 401 with the API message', async () => {
    const { fetch } = fakeFetch({
      [`GET ${base}/export`]: jsonReply(401, {
        error: { code: 'unauthorized', message: 'Token refused.' },
      }),
    });
    const deps = testDeps({ env, fetch });
    expect(await csv(['export', '--out', 'o.csv'], deps)).toBe(1);
    expect(deps.stderr).toEqual(['Token refused.']);
    expect(deps.stderr.join()).not.toContain('slt_secret_value');
  });

  it('reports an error answer that is not JSON', async () => {
    const { fetch } = fakeFetch({
      [`GET ${base}/export`]: new Response('nope', { status: 403 }),
    });
    const deps = testDeps({ env, fetch });
    expect(await csv(['export', '--out', 'o.csv'], deps)).toBe(1);
    expect(deps.stderr).toEqual(['The API answered 403.']);
  });

  it('retries a 503 and reports one that persists', async () => {
    const { fetch, calls } = fakeFetch({
      [`GET ${base}/export`]: new Response('x', { status: 503 }),
    });
    const deps = testDeps({ env, fetch });
    expect(await csv(['export', '--out', 'o.csv'], deps)).toBe(1);
    expect(calls).toHaveLength(3);
    expect(deps.stderr).toEqual(['The API answered 503.']);
  });

  it('lets a network failure surface', async () => {
    const deps = testDeps({
      env,
      fetch: () => Promise.reject(new TypeError('boom')),
    });
    await expect(csv(['export', '--out', 'o.csv'], deps)).rejects.toThrow(
      'could not reach',
    );
  });
});

describe('csv dry-run', () => {
  const route = `POST ${base}/csv/dry-run`;

  it('prints the diff in row order, the summary and the confirm command', async () => {
    const { fetch, calls } = fakeFetch({ [route]: jsonReply(200, plan()) });
    const deps = testDeps({ env, fetch });
    writeFileSync(join(deps.cwd, 'in.csv'), '﻿id\r\n1\r\n');
    expect(await csv(['dry-run', 'in.csv'], deps)).toBe(1);
    expect(deps.stdout).toEqual([
      'Row 2  https://aconn.me/a  title: (empty) -> Hello',
      'Row 2  https://aconn.me/a  destination: https://x.test/ -> https://y.test/',
      'Row 3  new  random slug on aconn.me',
      'Row 4  error  invalid_value (status): bad',
      'Row 5  new  https://aconn.me/new',
      'Row 6  new  random slug on the default domain',
      'Row 7  error  duplicate: twice',
      'Dry run: 2 changes on 1 link, 3 new links, 2 errors, 1 unchanged. Nothing was written.',
      `To apply: slingshot csv confirm ${planId} ${digest}`,
      'The plan expires at 2026-12-12T00:15:00.000Z.',
    ]);
    expect(JSON.parse(calls[0]?.body ?? '')).toEqual({
      csv: '﻿id\r\n1\r\n',
    });
  });

  it('uses singular nouns and exits 0 without errors', async () => {
    const { fetch } = fakeFetch({
      [route]: jsonReply(
        200,
        plan({
          unchanged: 0,
          creates: [],
          errors: [],
          changes: [
            {
              row: 2,
              linkId: 'l1',
              shortUrl: 'https://aconn.me/a',
              field: 'title',
              before: 'a',
              after: null,
            },
          ],
        }),
      ),
    });
    const deps = testDeps({ env, fetch });
    writeFileSync(join(deps.cwd, 'in.csv'), 'x');
    expect(
      await csv(
        ['dry-run', 'in.csv', '--api-url', 'https://links.example.com'],
        deps,
      ),
    ).toBe(0);
    expect(deps.stdout[1]).toBe(
      'Dry run: 1 change on 1 link, 0 new links, 0 errors, 0 unchanged. Nothing was written.',
    );
  });

  it('prints no confirm line when the plan has no items', async () => {
    const { fetch } = fakeFetch({
      [route]: jsonReply(200, plan({ changes: [], creates: [], errors: [] })),
    });
    const deps = testDeps({ env, fetch });
    writeFileSync(join(deps.cwd, 'in.csv'), 'x');
    expect(await csv(['dry-run', 'in.csv'], deps)).toBe(0);
    expect(deps.stdout).toEqual([
      'Dry run: 0 changes on 0 links, 0 new links, 0 errors, 1 unchanged. Nothing was written.',
    ]);
  });

  it('refuses a missing file, a missing or extra argument', async () => {
    const deps = testDeps({ env });
    await expect(csv(['dry-run', 'gone.csv'], deps)).rejects.toThrow(
      new UsageError('Cannot read gone.csv.'),
    );
    await expect(csv(['dry-run'], deps)).rejects.toBeInstanceOf(UsageError);
    await expect(csv(['dry-run', 'a', 'b'], deps)).rejects.toBeInstanceOf(
      UsageError,
    );
  });

  it('refuses a file over the size limit without calling the API', async () => {
    const deps = testDeps({ env });
    writeFileSync(join(deps.cwd, 'big.csv'), 'x'.repeat(1048577));
    await expect(csv(['dry-run', 'big.csv'], deps)).rejects.toThrow(
      /larger than 1048576 characters/,
    );
    writeFileSync(join(deps.cwd, 'edge.csv'), 'x'.repeat(1048576));
    const { fetch, calls } = fakeFetch({
      [route]: jsonReply(200, plan({ changes: [], creates: [], errors: [] })),
    });
    expect(await csv(['dry-run', 'edge.csv'], { ...deps, fetch })).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it('reports an API refusal', async () => {
    const { fetch } = fakeFetch({
      [route]: jsonReply(400, {
        error: { code: 'too_many_rows', message: 'Too many rows.' },
      }),
    });
    const deps = testDeps({ env, fetch });
    writeFileSync(join(deps.cwd, 'in.csv'), 'x');
    expect(await csv(['dry-run', 'in.csv'], deps)).toBe(1);
    expect(deps.stderr).toEqual(['Too many rows.']);
  });
});

describe('csv confirm', () => {
  const route = `POST ${base}/${planId}/apply`;

  it('prints applied and refused rows and exits 1 on a refusal', async () => {
    const { fetch, calls } = fakeFetch({
      [route]: jsonReply(200, {
        planId,
        applied: [
          { linkId: 'l1', shortUrl: 'https://aconn.me/a', row: 2 },
          { linkId: 'l2', shortUrl: 'https://aconn.me/b' },
        ],
        refused: [
          { linkId: 'l3', shortUrl: 'https://aconn.me/c', row: 4, code: 'stale', message: 'Changed.' },
          { linkId: null, shortUrl: null, row: 5, code: 'taken', message: 'Slug taken.' },
          { linkId: null, shortUrl: null, code: 'x', message: 'Y.' },
        ],
      }),
    });
    const deps = testDeps({ env, fetch });
    expect(await csv(['confirm', planId, digest], deps)).toBe(1);
    expect(deps.stdout).toEqual([
      'Applied: Row 2 https://aconn.me/a',
      'Applied: https://aconn.me/b',
      'Refused: Row 4 https://aconn.me/c stale: Changed.',
      'Refused: Row 5 (new link) taken: Slug taken.',
      'Refused: (new link) x: Y.',
      'Applied 2, refused 3.',
    ]);
    expect(JSON.parse(calls[0]?.body ?? '')).toEqual({ digest });
  });

  it('exits 0 when nothing is refused, with a 180 s signal', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const { fetch } = fakeFetch({
      [route]: jsonReply(200, { planId, applied: [], refused: [] }),
    });
    const deps = testDeps({ env, fetch });
    expect(
      await csv(
        ['confirm', planId, digest, '--api-url', 'https://links.example.com'],
        deps,
      ),
    ).toBe(0);
    expect(timeout).toHaveBeenCalledWith(180000);
    expect(deps.stdout).toEqual(['Applied 0, refused 0.']);
  });

  it('is sent once even on a 503', async () => {
    const { fetch, calls } = fakeFetch({
      [route]: jsonReply(503, { error: { code: 'busy', message: 'Busy.' } }),
    });
    const deps = testDeps({ env, fetch });
    expect(await csv(['confirm', planId, digest], deps)).toBe(1);
    expect(calls).toHaveLength(1);
    expect(deps.stderr).toEqual(['Busy.']);
  });

  it('refuses missing or extra arguments', async () => {
    const deps = testDeps({ env });
    await expect(csv(['confirm', planId], deps)).rejects.toBeInstanceOf(
      UsageError,
    );
    await expect(csv(['confirm'], deps)).rejects.toBeInstanceOf(UsageError);
    await expect(
      csv(['confirm', planId, digest, 'x'], deps),
    ).rejects.toBeInstanceOf(UsageError);
  });
});

describe('csv', () => {
  it.each([[[]], [['nope']]])('refuses subcommand %j', async (args) => {
    await expect(csv(args, testDeps({ env }))).rejects.toThrow(
      new UsageError('Usage: slingshot csv export|dry-run|confirm'),
    );
  });
});
