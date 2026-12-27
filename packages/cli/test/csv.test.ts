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
// for the --api-url tests: the flag is the only place the URL comes from
const tokenOnly = { SLINGSHOT_API_TOKEN: 'slt_secret_value' };
const MAYBE_APPLIED = [
  'Some rows may have been applied. Run slingshot csv dry-run on the same file again to see what is left.',
];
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
      {
        row: 3,
        shortUrl: null,
        fields: [
          { field: 'domain', value: 'aconn.me' },
          { field: 'destination', value: 'https://x.test/three' },
        ],
      },
      {
        row: 5,
        shortUrl: 'https://aconn.me/new',
        fields: [
          { field: 'domain', value: 'aconn.me' },
          { field: 'slug', value: 'new' },
          { field: 'destination', value: 'https://x.test/five' },
          { field: 'title', value: 'Launch' },
          { field: 'tags', value: 'a|b' },
        ],
      },
      {
        row: 6,
        shortUrl: null,
        fields: [
          { field: 'domain', value: 'aconn.me' },
          { field: 'destination', value: 'https://x.test/six' },
          // a multi-line cell that tries to fake a line of the plan
          { field: 'title', value: 'Line one\r\nRow 9  new  https://aconn.me/fake' },
        ],
      },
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
      'Row 3  new  random slug on aconn.me  destination: https://x.test/three',
      'Row 4  error  invalid_value (status): bad',
      'Row 5  new  https://aconn.me/new  destination: https://x.test/five',
      'Row 5  new  https://aconn.me/new  title: Launch',
      'Row 5  new  https://aconn.me/new  tags: a|b',
      'Row 6  new  random slug on aconn.me  destination: https://x.test/six',
      'Row 6  new  random slug on aconn.me  title: "Line one\\r\\nRow 9  new  https://aconn.me/fake"',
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
    const deps = testDeps({ env: tokenOnly, fetch });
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

  it('prints every value on one line, as a JSON string when it needs escaping', async () => {
    const change = (field: string, before: string | null, after: string | null) => ({
      row: 2,
      linkId: 'l1',
      shortUrl: 'https://aconn.me/a',
      field,
      before,
      after,
    });
    const { fetch } = fakeFetch({
      [route]: jsonReply(
        200,
        plan({
          changes: [
            change('title', 'a\nb', 'tab\there'),
            change('og_title_override', '"quoted"', 'esc\u001b[2J'),
            change('og_description_override', 'line\u2028sep', 'next\u0085line'),
          ],
          // a new link with nothing to show but its name
          creates: [{ row: 3, shortUrl: null, fields: [{ field: 'domain', value: 'aconn.me' }] }],
          errors: [
            { row: 4, linkId: null, column: 'ti\ntle', code: 'invalid_value', message: 'bad\r\nRow 5  new  x' },
          ],
        }),
      ),
    });
    const deps = testDeps({ env, fetch });
    writeFileSync(join(deps.cwd, 'in.csv'), 'x');
    expect(await csv(['dry-run', 'in.csv'], deps)).toBe(1);
    expect(deps.stdout.slice(0, 5)).toEqual([
      'Row 2  https://aconn.me/a  title: "a\\nb" -> "tab\\there"',
      'Row 2  https://aconn.me/a  og_title_override: "\\"quoted\\"" -> "esc\\u001b[2J"',
      'Row 2  https://aconn.me/a  og_description_override: "line\\u2028sep" -> "next\\u0085line"',
      'Row 3  new  random slug on aconn.me',
      'Row 4  error  invalid_value ("ti\\ntle"): "bad\\r\\nRow 5  new  x"',
    ]);
    for (const line of deps.stdout) expect(line).not.toMatch(/[\r\n\u001b\u0085\u2028]/);
  });

  it('refuses a plan with a new link that has no domain', async () => {
    const { fetch } = fakeFetch({
      [route]: jsonReply(
        200,
        plan({
          creates: [
            { row: 3, shortUrl: null, fields: [{ field: 'destination', value: 'https://x.test/' }] },
          ],
        }),
      ),
    });
    const deps = testDeps({ env, fetch });
    writeFileSync(join(deps.cwd, 'in.csv'), 'x');
    await expect(csv(['dry-run', 'in.csv'], deps)).rejects.toThrow(
      'The API sent a plan in an unexpected shape.',
    );
    expect(deps.stdout).toEqual([]);
  });

  it('prints a row refused as a possible duplicate and exits 1', async () => {
    const message =
      'https://aconn.me/Xy12abc already has this destination and these UTM values. Remove the row, or give it a slug to create another link.';
    const { fetch } = fakeFetch({
      [route]: jsonReply(
        200,
        plan({
          changes: [],
          creates: [],
          errors: [
            { row: 2, linkId: null, column: null, code: 'possible_duplicate', message },
          ],
        }),
      ),
    });
    const deps = testDeps({ env, fetch });
    writeFileSync(join(deps.cwd, 'in.csv'), 'x');
    expect(await csv(['dry-run', 'in.csv'], deps)).toBe(1);
    expect(deps.stdout).toContain(`Row 2  error  possible_duplicate: ${message}`);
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

  it('exits 0 when nothing is refused, and sends the 180 s signal', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const { fetch: answer } = fakeFetch({
      [route]: jsonReply(200, { planId, applied: [], refused: [] }),
    });
    const signals: unknown[] = [];
    const fetch: typeof answer = (input, init) => {
      signals.push(init?.signal);
      return answer(input, init);
    };
    const deps = testDeps({ env: tokenOnly, fetch });
    expect(
      await csv(
        ['confirm', planId, digest, '--api-url', 'https://links.example.com'],
        deps,
      ),
    ).toBe(0);
    // one signal, the 180 s one, and not the 30 s default
    expect(timeout.mock.calls).toEqual([[180000]]);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toBe(timeout.mock.results[0]?.value);
    expect(deps.stdout).toEqual(['Applied 0, refused 0.']);
  });

  it('is sent once even on a 503, and says some rows may have been applied', async () => {
    const { fetch, calls } = fakeFetch({
      [route]: jsonReply(503, { error: { code: 'busy', message: 'Busy.' } }),
    });
    const deps = testDeps({ env, fetch });
    expect(await csv(['confirm', planId, digest], deps)).toBe(1);
    expect(calls).toHaveLength(1);
    expect(deps.stderr).toEqual(['Busy.', ...MAYBE_APPLIED]);
  });

  it.each([
    ['a network error', new TypeError('fetch failed')],
    ['the 180 s timeout', new DOMException('timed out', 'TimeoutError')],
  ])('says some rows may have been applied after %s', async (_name, error) => {
    let calls = 0;
    const deps = testDeps({
      env,
      fetch: () => {
        calls += 1;
        return Promise.reject(error);
      },
    });
    expect(await csv(['confirm', planId, digest], deps)).toBe(1);
    expect(calls).toBe(1);
    expect(deps.stderr).toEqual(['could not reach links.example.com', ...MAYBE_APPLIED]);
    expect(deps.stdout).toEqual([]);
  });

  it('says some rows may have been applied after an answer that is not JSON', async () => {
    const { fetch } = fakeFetch({ [route]: new Response('<html>', { status: 200 }) });
    const deps = testDeps({ env, fetch });
    expect(await csv(['confirm', planId, digest], deps)).toBe(1);
    expect(deps.stderr).toEqual([
      'links.example.com sent a response that is not JSON',
      ...MAYBE_APPLIED,
    ]);
  });

  it('reports a refusal of the whole request without the warning', async () => {
    const { fetch } = fakeFetch({
      [route]: jsonReply(409, {
        error: { code: 'plan_applied', message: 'The plan was already applied.' },
      }),
    });
    const deps = testDeps({ env, fetch });
    expect(await csv(['confirm', planId, digest], deps)).toBe(1);
    expect(deps.stderr).toEqual(['The plan was already applied.']);
  });

  it('lets an answer in an unexpected shape surface', async () => {
    const { fetch } = fakeFetch({ [route]: jsonReply(200, { planId }) });
    const deps = testDeps({ env, fetch });
    await expect(csv(['confirm', planId, digest], deps)).rejects.toThrow('unexpected shape');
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
