import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { importLinks } from '../src/commands/import-links.ts';
import { main } from '../src/main.ts';
import { SHORTIO_API_ORIGIN } from '../src/shortio/client.ts';
import { testDeps, type TestDeps } from './helpers/deps.ts';
import { fakeFetch, jsonReply, type RecordedCall, type Reply } from './helpers/fetch.ts';
import { shortioDomain, shortioLink } from './fixtures/shortio.ts';

const API = 'https://links.example.com';
const env = {
  SLINGSHOT_API_URL: API,
  SLINGSHOT_API_TOKEN: 'slt_secret_value',
  SHORT_IO_API_KEY: 'k_secret',
};
const A = SHORTIO_API_ORIGIN;
const domainRoute = `GET ${API}/api/domains/aconn.me`;
const slingLinks = `GET ${API}/api/links?domain=aconn.me&limit=200`;
const post = `POST ${API}/api/links`;
const patch = (id: string) => `PATCH ${API}/api/links/${id}`;
const shortioDomains = `GET ${A}/api/domains?limit=300&offset=0`;
const shortioLinks = `GET ${A}/api/links?domain_id=101&limit=150`;

const first = shortioLink({ idString: 'lnk_1', path: 'aaa' });
const second = shortioLink({
  idString: 'lnk_2',
  path: 'bbb',
  originalURL: 'https://WWW.Example.com/café?q=a b',
  title: 'Second',
  tags: [' x ', 'x', 'y'],
});
const plus = shortioLink({ idString: 'lnk_3', path: 'abc+' });

/** The `Link` JSON the API returns for a create body. */
// reason: JSON test fixtures with no schema
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function served(body: Record<string, any>, id: string): Record<string, unknown> {
  return {
    id,
    domain: body.domain,
    slug: body.slug,
    shortUrl: `https://${body.domain}/${body.slug}`,
    destination: new URL(body.destination).href,
    title: body.title ?? null,
    status: body.status ?? 302,
    tags: [...(body.tags ?? [])].sort(),
    utm: {
      source: body.utm?.source ?? null,
      medium: body.utm?.medium ?? null,
      campaign: body.utm?.campaign ?? null,
      term: body.utm?.term ?? null,
      content: body.utm?.content ?? null,
    },
    expiresAt: body.expiresAt ?? null,
    expiredDestination:
      body.expiredDestination === undefined
        ? null
        : new URL(body.expiredDestination).href,
    source: 'shortio-import',
    shortioId: body.shortioId,
    createdAt: body.createdAt,
    updatedAt: body.createdAt,
  };
}

interface Setup {
  shortio?: unknown[];
  slingshot?: unknown[];
  post?: Reply | Reply[];
  patches?: Record<string, Reply>;
  domain?: Reply;
}

function setup(over: Setup = {}) {
  let recorded: RecordedCall[] = [];
  // echoes the create body back as the API would, with a counted id
  const echo = (): Response => {
    const posts = recorded.filter((c) => c.method === 'POST');
    const body = JSON.parse(posts[posts.length - 1]?.body ?? '{}');
    return jsonReply(201, served(body, `id-${posts.length}`));
  };
  const routes: Record<string, Reply | Reply[]> = {
    [domainRoute]: over.domain ?? jsonReply(200, { hostname: 'aconn.me' }),
    [shortioDomains]: jsonReply(200, [shortioDomain()]),
    [shortioLinks]: jsonReply(200, {
      links: over.shortio ?? [first, second, plus],
      nextPageToken: null,
    }),
    [slingLinks]: jsonReply(200, {
      links: over.slingshot ?? [],
      nextCursor: null,
    }),
    [post]: over.post ?? echo,
  };
  for (const [id, reply] of Object.entries(over.patches ?? {})) {
    routes[patch(id)] = reply;
  }
  const fake = fakeFetch(routes);
  recorded = fake.calls;
  const deps = testDeps({ fetch: fake.fetch, env });
  return {
    deps,
    calls: recorded,
    sent: () => recorded.filter((c) => c.method !== 'GET'),
  };
}

// reason: JSON read back from the archive
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function readArchive(deps: TestDeps, ...parts: string[]): any {
  return JSON.parse(
    readFileSync(join(deps.cwd, 'slingshot-archive', ...parts), 'utf8'),
  );
}

function bodies(calls: RecordedCall[], method: string) {
  return calls
    .filter((c) => c.method === method)
    // reason: JSON request bodies
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .map((c) => JSON.parse(c.body ?? 'null') as Record<string, any>);
}

/** What the API holds after the first run created `shortio` links. */
// reason: JSON request bodies
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function existingFor(bodiesSent: Record<string, any>[]): unknown[] {
  return bodiesSent.map((body, i) => served(body, `id-${i + 1}`));
}

describe('import-links', () => {
  it('creates, skips and exits 1', async () => {
    const { deps, calls } = setup();
    expect(await importLinks(['--domain', 'aconn.me'], deps)).toBe(1);
    const sent = bodies(calls, 'POST');
    expect(sent).toHaveLength(2);
    expect(sent.every((b) => b.template === null)).toBe(true);
    expect(sent.every((b) => b.source === 'shortio-import')).toBe(true);
    expect(sent.map((b) => b.slug)).toEqual(['aaa', 'bbb']);
    expect(sent[1]?.tags).toEqual(['x', 'y']);
    expect(deps.stdout).toEqual([
      'created aaa (lnk_1)',
      'created bbb (lnk_2)',
      'skipped abc+ (lnk_3): invalid-slug',
      'aconn.me: 3 short.io links: 2 created, 0 updated, 0 unchanged, 1 skipped, 0 failed.',
    ]);
    const report = readArchive(deps, 'aconn.me', 'import-report.json');
    expect(report.counts).toEqual({
      created: 2,
      updated: 0,
      unchanged: 0,
      skipped: 1,
      failed: 0,
    });
    expect(report).toMatchObject({
      version: 1,
      domain: 'aconn.me',
      generatedAt: '2026-12-12T00:00:00.000Z',
      orphans: [],
    });
    expect(report.links[0]).toEqual({
      idString: 'lnk_1',
      slug: 'aaa',
      outcome: 'created',
      linkId: 'id-1',
    });
    expect(report.links[2]).toEqual({
      idString: 'lnk_3',
      slug: 'abc+',
      outcome: 'skipped',
      reason: 'invalid-slug',
    });
  });

  it('archives the raw export before the first POST, privately', async () => {
    let seen: unknown = null;
    let mode = 0;
    let file = '';
    const fixture = setup({
      post: () => {
        seen = JSON.parse(readFileSync(file, 'utf8'));
        mode = statSync(file).mode & 0o777;
        return jsonReply(
          201,
          served(bodies(fixture.calls, 'POST').at(-1) ?? {}, 'id-x'),
        );
      },
    });
    file = join(fixture.deps.cwd, 'slingshot-archive', 'aconn.me', 'shortio-links.json');
    await importLinks(['--domain', 'aconn.me'], fixture.deps);
    expect(seen).toEqual([first, second, plus]);
    expect(mode).toBe(0o600);
  });

  it('is idempotent on a re-run', async () => {
    const run1 = setup();
    await importLinks(['--domain', 'aconn.me'], run1.deps);
    const existing = existingFor(bodies(run1.calls, 'POST'));
    const run2 = setup({ slingshot: existing });
    expect(await importLinks(['--domain', 'aconn.me'], run2.deps)).toBe(1);
    expect(run2.sent()).toEqual([]);
    expect(run2.deps.stdout).toEqual([
      'skipped abc+ (lnk_3): invalid-slug',
      'aconn.me: 3 short.io links: 0 created, 0 updated, 2 unchanged, 1 skipped, 0 failed.',
    ]);
    const report = readArchive(run2.deps, 'aconn.me', 'import-report.json');
    expect(report.links[1]).toMatchObject({ outcome: 'unchanged', linkId: 'id-2' });
  });

  it('exits 0 when everything imports', async () => {
    const { deps } = setup({ shortio: [first] });
    expect(await importLinks(['--domain', 'aconn.me'], deps)).toBe(0);
  });

  it('patches only what changed', async () => {
    const run1 = setup();
    await importLinks(['--domain', 'aconn.me'], run1.deps);
    const existing = existingFor(bodies(run1.calls, 'POST'));
    const moved = { ...first, originalURL: 'https://www.example.com/moved' };
    const run2 = setup({
      shortio: [moved, second],
      slingshot: existing,
      patches: { 'id-1': jsonReply(200, existing[0]) },
    });
    expect(await importLinks(['--domain', 'aconn.me'], run2.deps)).toBe(0);
    expect(run2.sent().map((c) => `${c.method} ${c.url}`)).toEqual([
      `PATCH ${API}/api/links/id-1`,
    ]);
    expect(bodies(run2.calls, 'PATCH')).toEqual([
      { destination: 'https://www.example.com/moved' },
    ]);
    expect(run2.deps.stdout[0]).toBe('updated aaa (lnk_1)');
    expect(run2.deps.stdout[1]).toContain('1 updated, 1 unchanged');
  });

  it('sends openGraph skip on a destination patch with --og skip', async () => {
    const run1 = setup({ shortio: [first] });
    await importLinks(['--domain', 'aconn.me'], run1.deps);
    const existing = existingFor(bodies(run1.calls, 'POST'));
    const moved = { ...first, originalURL: 'https://www.example.com/moved' };
    const run2 = setup({
      shortio: [moved],
      slingshot: existing,
      patches: { 'id-1': jsonReply(200, existing[0]) },
    });
    await importLinks(['--domain', 'aconn.me', '--og', 'skip'], run2.deps);
    expect(bodies(run2.calls, 'PATCH')).toEqual([
      { destination: 'https://www.example.com/moved', openGraph: 'skip' },
    ]);
  });

  it('reports a refused PATCH as failed', async () => {
    const run1 = setup({ shortio: [first] });
    await importLinks(['--domain', 'aconn.me'], run1.deps);
    const existing = existingFor(bodies(run1.calls, 'POST'));
    const run2 = setup({
      shortio: [{ ...first, title: 'New' }],
      slingshot: existing,
      patches: {
        'id-1': jsonReply(400, { error: { code: 'invalid_request', message: 'bad' } }),
      },
    });
    expect(await importLinks(['--domain', 'aconn.me'], run2.deps)).toBe(1);
    expect(run2.deps.stdout[0]).toBe('failed aaa (lnk_1): invalid_request: bad');
    const report = readArchive(run2.deps, 'aconn.me', 'import-report.json');
    expect(report.links[0]).toMatchObject({
      outcome: 'failed',
      linkId: 'id-1',
    });
  });

  it('never creates or patches a link with an unparsable date', async () => {
    const dated = { ...first, expiresAt: 'next week' };
    const created = setup({ shortio: [dated] });
    expect(await importLinks(['--domain', 'aconn.me'], created.deps)).toBe(1);
    expect(created.sent()).toEqual([]);
    expect(created.deps.stdout[0]).toBe('skipped aaa (lnk_1): unparsable-date');

    const run1 = setup({ shortio: [first] });
    await importLinks(['--domain', 'aconn.me'], run1.deps);
    const existing = existingFor(bodies(run1.calls, 'POST'));
    const run2 = setup({
      shortio: [{ ...dated, title: 'Changed' }],
      slingshot: existing,
    });
    expect(await importLinks(['--domain', 'aconn.me'], run2.deps)).toBe(1);
    expect(run2.sent()).toEqual([]);
    expect(run2.deps.stdout[0]).toBe('skipped aaa (lnk_1): unparsable-date');
    expect(readArchive(run2.deps, 'aconn.me', 'import-report.json').links[0]).toMatchObject({
      outcome: 'skipped',
      reason: 'unparsable-date',
    });
  });

  it('records warnings in the report', async () => {
    const { deps } = setup({ shortio: [{ ...first, cloaking: true }] });
    await importLinks(['--domain', 'aconn.me'], deps);
    expect(readArchive(deps, 'aconn.me', 'import-report.json').links[0].warnings).toEqual([
      'cloaking',
    ]);
  });

  it('fails a link on 409 slug_taken and imports the next', async () => {
    const { deps, calls } = setup({
      shortio: [first, second],
      post: [
        jsonReply(409, { error: { code: 'slug_taken', message: 'Slug taken.' } }),
        jsonReply(201, served({ domain: 'aconn.me', slug: 'bbb', destination: 'https://x.test/', shortioId: 'lnk_2', createdAt: 'c' }, 'id-2')),
      ],
    });
    expect(await importLinks(['--domain', 'aconn.me'], deps)).toBe(1);
    expect(bodies(calls, 'POST')).toHaveLength(2);
    expect(deps.stdout[0]).toBe('failed aaa (lnk_1): slug_taken: Slug taken.');
    expect(deps.stdout[1]).toBe('created bbb (lnk_2)');
  });

  it('tells the operator to run again on 409 shortio_id_taken', async () => {
    const { deps } = setup({
      shortio: [first],
      post: jsonReply(409, {
        error: { code: 'shortio_id_taken', message: 'Taken.' },
      }),
    });
    await importLinks(['--domain', 'aconn.me'], deps);
    expect(deps.stdout[0]).toBe(
      'failed aaa (lnk_1): shortio_id_taken: Taken.; run import-links again to pick it up',
    );
  });

  it('does not retry a create that got a 503', async () => {
    const { deps, calls } = setup({
      shortio: [first],
      post: new Response('busy', { status: 503 }),
    });
    expect(await importLinks(['--domain', 'aconn.me'], deps)).toBe(1);
    expect(bodies(calls, 'POST')).toHaveLength(1);
    expect(deps.stdout[0]).toBe('failed aaa (lnk_1): The API answered 503.');
  });

  it('stops on an error that is not an HTTP answer', async () => {
    const { deps } = setup({
      shortio: [first],
      post: jsonReply(201, { nonsense: true }),
    });
    await expect(importLinks(['--domain', 'aconn.me'], deps)).rejects.toThrow(
      'unexpected shape',
    );
  });

  it('lists orphans and never deletes', async () => {
    const run1 = setup();
    await importLinks(['--domain', 'aconn.me'], run1.deps);
    const existing = existingFor(bodies(run1.calls, 'POST'));
    const run2 = setup({ shortio: [first], slingshot: existing });
    expect(await importLinks(['--domain', 'aconn.me'], run2.deps)).toBe(0);
    expect(run2.calls.some((c) => c.method === 'DELETE')).toBe(false);
    expect(run2.deps.stdout.at(-1)).toBe(
      '1 Slingshot link has a short.io id that short.io no longer lists.',
    );
    expect(readArchive(run2.deps, 'aconn.me', 'import-report.json').orphans).toEqual([
      { linkId: 'id-2', shortioId: 'lnk_2', slug: 'bbb' },
    ]);
  });

  it('ignores Slingshot links that carry no short.io id', async () => {
    const hand = { ...(served({ domain: 'aconn.me', slug: 'h', destination: 'https://x.test/', shortioId: null, createdAt: 'c' }, 'id-h')) };
    const { deps } = setup({ shortio: [first], slingshot: [hand] });
    await importLinks(['--domain', 'aconn.me'], deps);
    expect(readArchive(deps, 'aconn.me', 'import-report.json').orphans).toEqual([]);
  });

  it('writes nothing to Slingshot or the report on --dry-run', async () => {
    const run1 = setup();
    await importLinks(['--domain', 'aconn.me'], run1.deps);
    const existing = existingFor(bodies(run1.calls, 'POST'));
    const moved = { ...first, originalURL: 'https://www.example.com/moved' };
    const fresh = setup({ shortio: [moved, second, plus] });
    expect(await importLinks(['--domain', 'aconn.me', '--dry-run'], fresh.deps)).toBe(1);
    expect(fresh.sent()).toEqual([]);
    expect(fresh.deps.stdout).toEqual([
      'created aaa (lnk_1)',
      'created bbb (lnk_2)',
      'skipped abc+ (lnk_3): invalid-slug',
      'aconn.me: 3 short.io links: 2 created, 0 updated, 0 unchanged, 1 skipped, 0 failed.',
      'Dry run: nothing was written to Slingshot.',
    ]);
    expect(existsSync(join(fresh.deps.cwd, 'slingshot-archive', 'aconn.me', 'import-report.json'))).toBe(false);
    const update = setup({ shortio: [moved], slingshot: existing });
    await importLinks(['--domain', 'aconn.me', '--dry-run'], update.deps);
    expect(update.sent()).toEqual([]);
    expect(update.deps.stdout[0]).toBe('updated aaa (lnk_1)');
  });

  it('flags links it could not parse', async () => {
    const { deps } = setup({ shortio: [first, { junk: 1 }] });
    expect(await importLinks(['--domain', 'aconn.me'], deps)).toBe(1);
    expect(deps.stdout).toContain('1 short.io link could not be parsed.');
  });

  it('prints (no slug) for a link without one', async () => {
    const { deps } = setup({ shortio: [shortioLink({ path: null })] });
    await importLinks(['--domain', 'aconn.me'], deps);
    expect(deps.stdout[0]).toBe('skipped (no slug) (lnk_1): no-slug');
  });

  it('writes the report for the links done when a rate limit stops the run', async () => {
    const limited = jsonReply(429, { error: { code: 'rate_limited', message: 'Slow down.' } });
    let posts = 0;
    const { deps } = setup({
      post: () => {
        posts += 1;
        return posts === 1
          ? jsonReply(
              201,
              served(
                {
                  domain: 'aconn.me',
                  slug: 'aaa',
                  destination: 'https://www.example.com/post',
                  shortioId: 'lnk_1',
                  createdAt: '2021-03-04T05:06:07.000Z',
                },
                'id-1',
              ),
            )
          : limited;
      },
    });
    expect(await main(['import-links', '--domain', 'aconn.me'], deps)).toBe(3);
    const report = readArchive(deps, 'aconn.me', 'import-report.json');
    expect(report.links).toEqual([
      { idString: 'lnk_1', slug: 'aaa', outcome: 'created', linkId: 'id-1' },
    ]);
    expect(report.counts.created).toBe(1);
  });

  it('refuses after cutover, before any request', async () => {
    const { deps, calls } = setup();
    const file = join(deps.cwd, 'slingshot-archive', 'aconn.me', 'verify-report-live.json');
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, JSON.stringify({ version: 1, mode: 'live' }));
    expect(await main(['import-links', '--domain', 'aconn.me'], deps)).toBe(2);
    expect(deps.stderr[0]).toBe(
      `short.io links can't be imported after cutover, because a live report exists and an import would undo edits made in Slingshot; delete ${file} to import them again on purpose.`,
    );
    expect(calls).toEqual([]);
    expect(existsSync(join(deps.cwd, 'slingshot-archive', 'aconn.me', 'import-report.json'))).toBe(false);
  });

  it('refuses a domain Slingshot does not have, before calling short.io', async () => {
    const { deps, calls } = setup({
      domain: jsonReply(404, { error: { code: 'not_found', message: 'No.' } }),
    });
    expect(await main(['import-links', '--domain', 'aconn.me'], deps)).toBe(2);
    expect(deps.stderr[0]).toBe(
      'aconn.me is not a Slingshot domain yet. Create it with POST /api/domains first.',
    );
    expect(calls.map((c) => c.url)).toEqual([`${API}/api/domains/aconn.me`]);
  });

  it('refuses a domain short.io does not have', async () => {
    const fake = fakeFetch({
      [`GET ${API}/api/domains/other.example`]: jsonReply(200, {
        hostname: 'other.example',
      }),
      [shortioDomains]: jsonReply(200, [shortioDomain()]),
    });
    const deps = testDeps({ fetch: fake.fetch, env });
    await expect(importLinks(['--domain', 'other.example'], deps)).rejects.toThrow(
      'short.io has no domain other.example.',
    );
  });

  it('refuses a domain short.io has not parsed, singular', async () => {
    const calls = fakeFetch({
      [domainRoute.replace('aconn.me', 'bad.example')]: jsonReply(200, { hostname: 'bad.example' }),
      [shortioDomains]: jsonReply(200, [{ id: -1, hostname: 'bad.example' }]),
    });
    const deps = testDeps({ fetch: calls.fetch, env });
    await expect(importLinks(['--domain', 'bad.example'], deps)).rejects.toThrow(
      'bad.example may be one of the 1 domain that could not be parsed.',
    );
  });

  it('says domains when several are unparsed', async () => {
    const calls = fakeFetch({
      [domainRoute.replace('aconn.me', 'bad.example')]: jsonReply(200, { hostname: 'bad.example' }),
      [shortioDomains]: jsonReply(200, [
        { id: -1, hostname: 'bad.example' },
        { junk: 1 },
      ]),
    });
    const deps = testDeps({ fetch: calls.fetch, env });
    await expect(importLinks(['--domain', 'bad.example'], deps)).rejects.toThrow(
      'the 2 domains',
    );
  });

  it('needs --domain, a valid --og and no stray options', async () => {
    const deps = testDeps({ env });
    await expect(importLinks([], deps)).rejects.toThrow('Pass --domain <hostname>.');
    await expect(
      importLinks(['--domain', 'aconn.me', '--og', 'maybe'], deps),
    ).rejects.toThrow('--og must be fetch or skip.');
    await expect(importLinks(['--domain', 'a/b'], deps)).rejects.toThrow('not a hostname');
    await expect(importLinks(['--domain', 'aconn.me', '--x'], deps)).rejects.toThrow();
  });

  it('keeps the archive in --archive-dir and secrets out of the output', async () => {
    const { deps } = setup({ shortio: [first] });
    await importLinks(['--domain', 'aconn.me', '--archive-dir', 'out'], deps);
    expect(existsSync(join(deps.cwd, 'out', 'aconn.me', 'import-report.json'))).toBe(true);
    const all = [...deps.stdout, ...deps.stderr].join('\n');
    expect(all).not.toContain('slt_secret_value');
    expect(all).not.toContain('k_secret');
  });

  it('says how many short.io links were read, singular for one', async () => {
    const { deps } = setup({ shortio: [first] });
    await importLinks(['--domain', 'aconn.me'], deps);
    expect(deps.stdout.at(-1)).toBe(
      'aconn.me: 1 short.io link: 1 created, 0 updated, 0 unchanged, 0 skipped, 0 failed.',
    );
  });

  it('says "links" for several orphans and unparsed items', async () => {
    const run1 = setup({ shortio: [first, second] });
    await importLinks(['--domain', 'aconn.me'], run1.deps);
    const existing = existingFor(bodies(run1.calls, 'POST'));
    const run2 = setup({ shortio: [{ junk: 1 }, { junk: 2 }], slingshot: existing });
    await importLinks(['--domain', 'aconn.me'], run2.deps);
    expect(run2.deps.stdout).toContain('2 short.io links could not be parsed.');
    expect(run2.deps.stdout).toContain(
      '2 Slingshot links have a short.io id that short.io no longer lists.',
    );
  });

  it('summarizes links imported with warnings, with the report path', async () => {
    const many = setup({
      shortio: [
        { ...first, cloaking: true },
        { ...second, title: 'x'.repeat(501) },
        plus,
      ],
    });
    expect(await importLinks(['--domain', 'aconn.me'], many.deps)).toBe(1);
    const report = join(many.deps.cwd, 'slingshot-archive', 'aconn.me', 'import-report.json');
    expect(many.deps.stdout.at(-1)).toBe(
      `2 links imported with warnings (cut titles, dropped tags or short.io features Slingshot does not keep). See ${report}.`,
    );
    const one = setup({ shortio: [{ ...first, cloaking: true }] });
    expect(await importLinks(['--domain', 'aconn.me'], one.deps)).toBe(0);
    expect(one.deps.stdout.at(-1)).toContain(
      '1 link imported with warnings (cut titles',
    );
  });

  it('does not count a failed link or a skipped one as imported with warnings', async () => {
    const { deps } = setup({
      shortio: [{ ...first, cloaking: true }, plus],
      post: new Response('busy', { status: 503 }),
    });
    await importLinks(['--domain', 'aconn.me'], deps);
    expect(deps.stdout.join('\n')).not.toContain('imported with warnings');
  });

  it('mentions no report in the warnings line of a dry run', async () => {
    const { deps } = setup({ shortio: [{ ...first, cloaking: true }] });
    await importLinks(['--domain', 'aconn.me', '--dry-run'], deps);
    expect(deps.stdout.at(-2)).toBe(
      '1 link imported with warnings (cut titles, dropped tags or short.io features Slingshot does not keep).',
    );
  });

  it('fails a link on a network error and carries on', async () => {
    const down = () => {
      throw new Error('socket hang up');
    };
    const created = setup({
      shortio: [first, second],
      post: [down, () => jsonReply(201, served({ domain: 'aconn.me', slug: 'bbb', destination: 'https://x.test/', shortioId: 'lnk_2', createdAt: 'c' }, 'id-2'))],
    });
    expect(await importLinks(['--domain', 'aconn.me'], created.deps)).toBe(1);
    expect(created.deps.stdout[0]).toBe('failed aaa (lnk_1): could not reach links.example.com');
    expect(created.deps.stdout[1]).toBe('created bbb (lnk_2)');

    const run1 = setup({ shortio: [first, second] });
    await importLinks(['--domain', 'aconn.me'], run1.deps);
    const existing = existingFor(bodies(run1.calls, 'POST'));
    const patched = setup({
      shortio: [{ ...first, title: 'A' }, { ...second, title: 'B' }],
      slingshot: existing,
      patches: { 'id-1': down, 'id-2': jsonReply(200, existing[1]) },
    });
    expect(await importLinks(['--domain', 'aconn.me'], patched.deps)).toBe(1);
    expect(patched.deps.stdout[0]).toBe('failed aaa (lnk_1): could not reach links.example.com');
    expect(patched.deps.stdout[1]).toBe('updated bbb (lnk_2)');
  });

  it('never lists a skipped link as an orphan, and says Slingshot still serves it', async () => {
    const run1 = setup({ shortio: [first] });
    await importLinks(['--domain', 'aconn.me'], run1.deps);
    const existing = existingFor(bodies(run1.calls, 'POST'));
    const run2 = setup({
      shortio: [{ ...first, hasPassword: true }],
      slingshot: existing,
    });
    expect(await importLinks(['--domain', 'aconn.me'], run2.deps)).toBe(1);
    expect(run2.deps.stdout).toContain(
      'aaa: skipped (password), but Slingshot still serves the earlier import (link id-1).',
    );
    expect(run2.deps.stdout.join('\n')).not.toContain('no longer lists');
    const report = readArchive(run2.deps, 'aconn.me', 'import-report.json');
    expect(report.orphans).toEqual([]);
    expect(report.links[0]).toMatchObject({
      outcome: 'skipped',
      reason: 'password',
      linkId: 'id-1',
    });
  });

  it('prints no "still serves" line for a skipped link Slingshot lacks', async () => {
    const { deps } = setup({ shortio: [plus] });
    await importLinks(['--domain', 'aconn.me'], deps);
    expect(deps.stdout.join('\n')).not.toContain('still serves');
    expect(
      readArchive(deps, 'aconn.me', 'import-report.json').links[0],
    ).not.toHaveProperty('linkId');
  });

  it('imports an unsupported redirect type as 302 with a warning', async () => {
    const { deps, calls } = setup({
      shortio: [{ ...first, redirectType: 303 }],
    });
    expect(await importLinks(['--domain', 'aconn.me'], deps)).toBe(0);
    expect(bodies(calls, 'POST')[0]).not.toHaveProperty('status');
    expect(readArchive(deps, 'aconn.me', 'import-report.json').links[0].warnings).toEqual([
      'redirect-type-unsupported',
    ]);
  });

  it('names an existing link whose short.io slug is gone', async () => {
    const run1 = setup({ shortio: [first] });
    await importLinks(['--domain', 'aconn.me'], run1.deps);
    const existing = existingFor(bodies(run1.calls, 'POST'));
    const run2 = setup({ shortio: [{ ...first, path: null }], slingshot: existing });
    await importLinks(['--domain', 'aconn.me'], run2.deps);
    expect(run2.deps.stdout).toContain(
      '(no slug): skipped (no-slug), but Slingshot still serves the earlier import (link id-1).',
    );
  });
});

describe('import-links with a root or catch-all link', () => {
  const rootLink = shortioLink({ idString: 'lnk_r', path: '' });
  const catchAll = shortioLink({ idString: 'lnk_c', path: '*' });
  const args = ['--domain', 'aconn.me'];
  const home = 'https://www.example.com/';
  const toHome = { kind: 'redirect', url: home };
  const none = { kind: 'not-found' };
  const domain = (rootDestination: string | null, fallback: unknown) =>
    jsonReply(200, { hostname: 'aconn.me', rootDestination, fallback });

  it('exits 0 when only those links are skipped', async () => {
    const { deps } = setup({
      shortio: [first, rootLink, catchAll],
      domain: domain(home, toHome),
    });
    expect(await importLinks(args, deps)).toBe(0);
    expect(deps.stderr).toEqual([]);
    const report = readArchive(deps, 'aconn.me', 'import-report.json');
    expect(report.counts.skipped).toBe(2);
    expect(report.links[1]).toEqual({
      idString: 'lnk_r',
      slug: '',
      outcome: 'skipped',
      reason: 'invalid-slug',
    });
  });

  it('exits 1 when another link is skipped too', async () => {
    const { deps } = setup({
      shortio: [rootLink, plus],
      domain: domain(home, toHome),
    });
    expect(await importLinks(args, deps)).toBe(1);
  });

  it('warns when nothing on the domain serves them', async () => {
    const { deps } = setup({
      shortio: [first, rootLink, catchAll],
      domain: domain(null, none),
    });
    expect(await importLinks(args, deps)).toBe(0);
    expect(deps.stderr).toEqual([
      'aconn.me: short.io has a root link, but the Slingshot domain has no rootDestination or redirect fallback, so / will answer 404.',
      'aconn.me: short.io has a catch-all link (*), but the Slingshot domain has no redirect fallback, so unknown slugs will answer 404.',
    ]);
  });

  it('does not warn about the root when the fallback serves it', async () => {
    const { deps } = setup({
      shortio: [rootLink],
      domain: domain(null, toHome),
    });
    expect(await importLinks(args, deps)).toBe(0);
    expect(deps.stderr).toEqual([]);
  });

  it('exits 1 when Slingshot still serves an earlier import of one', async () => {
    const run1 = setup({ shortio: [first] });
    await importLinks(args, run1.deps);
    const { deps } = setup({
      shortio: [shortioLink({ idString: 'lnk_1', path: '*' })],
      slingshot: existingFor(bodies(run1.calls, 'POST')),
      domain: domain(home, toHome),
    });
    expect(await importLinks(args, deps)).toBe(1);
  });
});
