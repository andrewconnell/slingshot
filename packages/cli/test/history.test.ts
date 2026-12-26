import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { importHistory, probeHistory } from '../src/commands/history.ts';
import { readBreakdowns } from '../src/history/transform.ts';
import { COMMANDS, main, USAGE } from '../src/main.ts';
import { SHORTIO_STATS_ORIGIN } from '../src/shortio/client.ts';
import { writeSession } from '../src/slingshot/credentials.ts';
import { testDeps, type TestDeps } from './helpers/deps.ts';
import { fakeFetch, jsonReply, type RecordedCall, type Reply } from './helpers/fetch.ts';
import { statsResponse } from './fixtures/stats.ts';

const API = 'https://links.example.com';
const env = {
  SLINGSHOT_API_URL: API,
  SLINGSHOT_API_TOKEN: 'slt_secret_value',
  SHORT_IO_API_KEY: 'k_secret',
};
const stats = (id: string) =>
  `GET ${SHORTIO_STATS_ORIGIN}/statistics/link/${id}?period=total&tz=UTC&clicksChartInterval=day`;
const slingLinks = `GET ${API}/api/links?domain=aconn.me&limit=200`;
const put = (id: string) => `PUT ${API}/api/links/${id}/history`;
const NO_PROBE = 'Run "slingshot probe-history --link <id>" first.';

/** An admin API `Link` as `GET /api/links` lists it. */
function apiLink(n: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `id-${n}`,
    domain: 'aconn.me',
    slug: `s${n}`,
    shortUrl: `https://aconn.me/s${n}`,
    destination: 'https://www.example.com/',
    title: null,
    status: 302,
    tags: [],
    utm: { source: null, medium: null, campaign: null, term: null, content: null },
    expiresAt: null,
    expiredDestination: null,
    source: 'shortio-import',
    shortioId: `lnk_${n}`,
    createdAt: '2021-01-01T00:00:00.000Z',
    updatedAt: '2021-01-01T00:00:00.000Z',
    ...over,
  };
}

const three = [apiLink(1), apiLink(2), apiLink(3)];

// reason: JSON read back from requests and the archive
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** The admin API's answer to a history PUT, from the body sent. */
function historyAnswer(id: string, body: string | null): Response {
  const sent = JSON.parse(body ?? '{}') as Json;
  // an absent daily key writes no daily rows
  const daily: Json[] = sent.daily ?? [];
  return jsonReply(200, {
    linkId: id,
    days: daily.length,
    clicks: daily.reduce((sum: number, d: Json) => sum + d.clicks, 0),
    breakdowns: sent.breakdowns.length,
  });
}

interface Setup {
  links?: unknown[];
  stats?: Record<string, Reply | Reply[]>;
  puts?: Record<string, Reply>;
  probe?: unknown;
  deps?: TestDeps;
  extra?: Record<string, Reply>;
}

function setup(over: Setup = {}) {
  let recorded: RecordedCall[] = [];
  const links = over.links ?? three;
  const routes: Record<string, Reply | Reply[]> = {
    [slingLinks]: jsonReply(200, { links, nextCursor: null }),
    ...over.extra,
  };
  for (const link of links as Json[]) {
    if (link.shortioId !== null) {
      routes[stats(link.shortioId)] =
        over.stats?.[link.shortioId] ?? jsonReply(200, statsResponse());
    }
    routes[put(link.id)] =
      over.puts?.[link.id] ??
      (() => historyAnswer(link.id, recorded.findLast((c) => c.method === 'PUT')!.body));
  }
  const fake = fakeFetch(routes);
  recorded = fake.calls;
  const deps = over.deps ?? testDeps({ env });
  deps.fetch = fake.fetch;
  if (over.probe !== undefined) writeArchive(deps, ['history-probe.json'], over.probe);
  return { deps, calls: recorded };
}

function archivePath(deps: TestDeps, ...parts: string[]): string {
  return join(deps.cwd, 'slingshot-archive', ...parts);
}

function writeArchive(deps: TestDeps, parts: string[], value: unknown): void {
  const file = archivePath(deps, ...parts);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

function readArchive(deps: TestDeps, ...parts: string[]): Json {
  return JSON.parse(readFileSync(archivePath(deps, ...parts), 'utf8'));
}

function puts(calls: RecordedCall[]): { url: string; body: Json }[] {
  return calls
    .filter((c) => c.method === 'PUT')
    .map((c) => ({ url: c.url, body: JSON.parse(c.body ?? 'null') }));
}

const statsCalls = (calls: RecordedCall[]) =>
  calls.filter((c) => c.url.startsWith(SHORTIO_STATS_ORIGIN));

const PROBE_OK = { version: 1, ok: true };

describe('probe-history', () => {
  function probe(reply: Reply) {
    const fake = fakeFetch({ [stats('lnk_1')]: reply });
    const deps = testDeps({ env, fetch: fake.fetch });
    return { deps, calls: fake.calls };
  }

  it('finds a daily series and writes the probe file', async () => {
    const { deps, calls } = probe(jsonReply(200, statsResponse()));
    expect(await probeHistory(['--link', 'lnk_1'], deps)).toBe(0);
    expect(calls).toHaveLength(1);
    expect(readArchive(deps, 'probe-stats-lnk_1.json')).toEqual(statsResponse());
    expect(readArchive(deps, 'history-probe.json')).toEqual({
      version: 1,
      shortioLinkId: 'lnk_1',
      checkedAt: '2026-12-12T00:00:00.000Z',
      totalClicks: 7,
      humanClicks: 6,
      seriesClicks: 7,
      points: 3,
      firstDay: '2024-01-01',
      lastDay: '2024-01-03',
      daily: true,
      ok: true,
      reason: null,
    });
    expect(deps.stdout).toEqual([
      'Daily series: yes',
      'Points: 3',
      'First day: 2024-01-01',
      'Last day: 2024-01-03',
      'Series sums to 7 of 7 total clicks.',
      `Probe written to ${archivePath(deps, 'history-probe.json')}.`,
    ]);
  });

  it('notes partial counts when the series and the total differ', async () => {
    const { deps } = probe(jsonReply(200, statsResponse({ totalClicks: 9 })));
    expect(await probeHistory(['--link', 'lnk_1'], deps)).toBe(0);
    expect(readArchive(deps, 'history-probe.json').ok).toBe(true);
    expect(deps.stdout).toContain('Series sums to 7 of 9 total clicks.');
    expect(deps.stdout).toContain(
      "short.io counts may be partial (the Free plan details only a link's first 50,000 clicks).",
    );
  });

  it('fails on an hourly series and points at --breakdowns-only', async () => {
    const hourly = statsResponse({
      data: [
        { x: '2024-01-01T00:00:00.000Z', y: '2' },
        { x: '2024-01-01T01:00:00.000Z', y: '5' },
      ],
    });
    const { deps, calls } = probe(jsonReply(200, hourly));
    expect(await probeHistory(['--link', 'lnk_1'], deps)).toBe(1);
    expect(calls).toHaveLength(1);
    const result = readArchive(deps, 'history-probe.json');
    expect(result).toMatchObject({
      ok: false,
      daily: false,
      reason: 'not-daily',
      points: 0,
      seriesClicks: null,
      firstDay: null,
      lastDay: null,
    });
    expect(deps.stdout).toContain('Daily series: no');
    expect(deps.stdout).toContain(
      'No daily series. Run import-history with --breakdowns-only and tell the owner; per-link totals stay in the archive.',
    );
  });

  it('asks for a link that has clicks', async () => {
    for (const totalClicks of [0, undefined]) {
      const body = statsResponse({ totalClicks: 0 });
      if (totalClicks === undefined) delete body.totalClicks;
      const { deps } = probe(jsonReply(200, body));
      expect(await probeHistory(['--link', 'lnk_1'], deps)).toBe(1);
      const result = readArchive(deps, 'history-probe.json');
      expect(result.ok).toBe(false);
      expect(result.reason).toBe('Pick a link that has clicks.');
      expect(deps.stdout).toContain('Pick a link that has clicks.');
      expect(deps.stdout.join('\n')).not.toContain('No daily series');
    }
  });

  it('fails when a link with clicks has an empty series', async () => {
    const { deps } = probe(jsonReply(200, statsResponse({ data: [] })));
    expect(await probeHistory(['--link', 'lnk_1'], deps)).toBe(1);
    expect(readArchive(deps, 'history-probe.json')).toMatchObject({
      ok: false,
      daily: false,
      points: 0,
      reason: 'no-series',
    });
    expect(deps.stdout).toContain('Points: 0');
    expect(deps.stdout).toContain('Series sums to 0 of 7 total clicks.');
  });

  it('needs --link, as a short.io id', async () => {
    for (const args of [[], ['--link', '../escape'], ['--link', '']]) {
      const deps = testDeps({ env });
      expect(await main(['probe-history', ...args], deps)).toBe(2);
    }
    const deps = testDeps({ env });
    await main(['probe-history'], deps);
    expect(deps.stderr[0]).toBe('Pass --link <idString>.');
  });

  it('keeps the archive in --archive-dir and the key out of the output', async () => {
    const { deps, calls } = probe(jsonReply(200, statsResponse()));
    await probeHistory(['--link', 'lnk_1', '--archive-dir', 'elsewhere'], deps);
    expect(existsSync(join(deps.cwd, 'elsewhere', 'history-probe.json'))).toBe(true);
    expect(calls[0]!.headers.get('authorization')).toBe('k_secret');
    const written = readdirSync(join(deps.cwd, 'elsewhere'))
      .map((f) => readFileSync(join(deps.cwd, 'elsewhere', f), 'utf8'))
      .join('\n');
    const printed = [...deps.stdout, ...deps.stderr].join('\n');
    expect(written + printed).not.toContain('k_secret');
  });
});

describe('import-history', () => {
  it('refuses to run without a successful probe', async () => {
    for (const probe of [undefined, { version: 1, ok: false }, 'ok']) {
      const { deps, calls } = setup({ probe });
      expect(await main(['import-history', '--domain', 'aconn.me'], deps)).toBe(2);
      expect(deps.stderr[0]).toBe(NO_PROBE);
      expect(calls).toHaveLength(0);
    }
  });

  it('imports every imported link and checkpoints each', async () => {
    const created = apiLink(4, { source: 'created', shortioId: null });
    const { deps, calls } = setup({ links: [...three, created], probe: PROBE_OK });
    // each stats file is on disk before its PUT goes out
    const seenBeforePut: boolean[] = [];
    for (const n of [1, 2, 3]) setupPutCheck(deps, `id-${n}`, `lnk_${n}`, seenBeforePut);
    expect(await importHistory(['--domain', 'aconn.me'], deps)).toBe(0);
    expect(statsCalls(calls)).toHaveLength(3);
    const sent = puts(calls);
    expect(sent.map((p) => p.url)).toEqual([1, 2, 3].map((n) => `${API}/api/links/id-${n}/history`));
    for (const { body } of sent) {
      expect(body).toEqual({
        source: 'shortio',
        daily: [
          { date: '2024-01-01', clicks: 2 },
          { date: '2024-01-03', clicks: 5 },
        ],
        breakdowns: readBreakdowns(statsResponse()).rows,
      });
    }
    expect(seenBeforePut).toEqual([true, true, true]);
    const checkpoint = readArchive(deps, 'aconn.me', 'history-checkpoint.json');
    expect(checkpoint.version).toBe(1);
    expect(checkpoint.domain).toBe('aconn.me');
    expect(checkpoint.done).toEqual(
      Object.fromEntries(
        [1, 2, 3].map((n) => [
          `lnk_${n}`,
          {
            linkId: `id-${n}`,
            days: 2,
            clicks: 7,
            breakdowns: 6,
            at: '2026-12-12T00:00:00.000Z',
            mode: 'full',
            totalClicks: 7,
            seriesClicks: 7,
            breakdownsDropped: 0,
            daysDropped: 0,
          },
        ]),
      ),
    );
    for (const n of [1, 2, 3]) {
      expect(readArchive(deps, 'aconn.me', 'stats', `lnk_${n}.json`)).toEqual(statsResponse());
    }
    expect(readArchive(deps, 'aconn.me', 'history-report.json')).toEqual({
      version: 1,
      domain: 'aconn.me',
      generatedAt: '2026-12-12T00:00:00.000Z',
      done: 3,
      skippedDone: 0,
      failed: [],
      totalsMismatch: [],
      breakdownsDropped: [],
      daysDropped: [],
    });
    expect(deps.stdout).toEqual([
      '[1/3] s1: 2 days, 7 clicks',
      '[2/3] s2: 2 days, 7 clicks',
      '[3/3] s3: 2 days, 7 clicks',
      'aconn.me: 3 imported links: 3 done now, 0 done before, 0 failed.',
      `Report written to ${archivePath(deps, 'aconn.me', 'history-report.json')}.`,
    ]);
  });

  /** Stats that give lnk_1 a totals mismatch and a breakdown cut, lnk_3 a day cut. */
  function heavyStats(): Record<string, Reply> {
    const referer = Array.from({ length: 2001 }, (_, i) => ({
      referer: `r${i}.example.com`,
      score: i + 1,
    }));
    const start = Date.UTC(1990, 0, 1);
    const data = Array.from({ length: 10_001 }, (_, i) => ({
      x: new Date(start + i * 86_400_000).toISOString(),
      y: '1',
    }));
    return {
      lnk_1: jsonReply(200, { ...statsResponse({ totalClicks: 9 }), referer }),
      lnk_3: jsonReply(200, statsResponse({ data, totalClicks: 10_001 })),
    };
  }

  const HEAVY_LISTS = {
    totalsMismatch: [
      { shortioId: 'lnk_1', totalClicks: 9, seriesClicks: 7 },
      { shortioId: 'lnk_3', totalClicks: 10_001, seriesClicks: 10_000 },
    ],
    breakdownsDropped: [{ shortioId: 'lnk_1', dropped: 6 }],
    daysDropped: [{ shortioId: 'lnk_3', dropped: 1 }],
  };

  it.each([429, 403])('rate limit stops and resumes (a %i storm)', async (status) => {
    const limited = jsonReply(status, { error: 'too many requests' });
    const first = setup({ probe: PROBE_OK, stats: { ...heavyStats(), lnk_2: limited } });
    expect(await importHistory(['--domain', 'aconn.me'], first.deps)).toBe(3);
    expect(statsCalls(first.calls).map((c) => c.url)).toEqual([
      stats('lnk_1').slice(4),
      ...Array<string>(6).fill(stats('lnk_2').slice(4)),
    ]);
    expect(puts(first.calls)).toHaveLength(1);
    expect(first.deps.sleeps).toEqual(
      expect.arrayContaining([30000, 60000, 120000, 240000, 480000]),
    );
    const checkpoint = readArchive(first.deps, 'aconn.me', 'history-checkpoint.json');
    expect(Object.keys(checkpoint.done)).toEqual(['lnk_1']);
    expect(checkpoint.done.lnk_1).toMatchObject({
      totalClicks: 9,
      seriesClicks: 7,
      breakdownsDropped: 6,
      daysDropped: 0,
    });
    const report = readArchive(first.deps, 'aconn.me', 'history-report.json');
    expect(report.done).toBe(1);
    expect(report.failed).toEqual([]);
    expect(report.totalsMismatch).toEqual([HEAVY_LISTS.totalsMismatch[0]]);
    expect(first.deps.stderr).toEqual([
      `statistics.short.io kept answering ${status} after 6 attempts. Wait, then run the same command again to resume.`,
    ]);

    // same archive, short.io answering again
    const again = testDeps({ env });
    again.cwd = first.deps.cwd;
    const second = setup({ probe: undefined, deps: again, stats: heavyStats() });
    expect(await importHistory(['--domain', 'aconn.me'], second.deps)).toBe(0);
    expect(second.calls.some((c) => c.url.includes('lnk_1'))).toBe(false);
    expect(puts(second.calls).map((p) => p.url)).toEqual([
      `${API}/api/links/id-2/history`,
      `${API}/api/links/id-3/history`,
    ]);
    expect(
      Object.keys(readArchive(again, 'aconn.me', 'history-checkpoint.json').done).sort(),
    ).toEqual(['lnk_1', 'lnk_2', 'lnk_3']);
    const resumed = readArchive(again, 'aconn.me', 'history-report.json');
    expect(resumed).toMatchObject({ done: 2, skippedDone: 1, ...HEAVY_LISTS });
    expect(again.stdout[0]).toBe('[2/3] s2: 2 days, 7 clicks');
    expect(again.stdout).toEqual(
      expect.arrayContaining([
        "2 links: short.io's total clicks differ from the imported daily clicks; the totals are in the report.",
        '1 link had more than 2000 breakdown rows; the rows with the fewest clicks stay only in the archived stats.',
        '1 link had more than 10000 days; the earliest stay only in the archived stats.',
      ]),
    );

    // the same lists as a run that was never interrupted
    const whole = setup({ probe: PROBE_OK, stats: heavyStats() });
    expect(await importHistory(['--domain', 'aconn.me'], whole.deps)).toBe(0);
    const uninterrupted = readArchive(whole.deps, 'aconn.me', 'history-report.json');
    for (const key of ['totalsMismatch', 'breakdownsDropped', 'daysDropped'] as const) {
      expect(resumed[key]).toEqual(uninterrupted[key]);
    }
  });

  it('stops with exit 3 when the Slingshot API keeps answering 429', async () => {
    const { deps, calls } = setup({
      probe: PROBE_OK,
      puts: { 'id-2': jsonReply(429, { error: { code: 'rate_limited', message: 'Slow down.' } }) },
    });
    expect(await importHistory(['--domain', 'aconn.me'], deps)).toBe(3);
    expect(puts(calls)).toHaveLength(4); // one, then three attempts
    expect(
      Object.keys(readArchive(deps, 'aconn.me', 'history-checkpoint.json').done),
    ).toEqual(['lnk_1']);
  });

  it('stops when the sign-in has ended, keeping the finished links', async () => {
    const deps = testDeps({
      env: { SLINGSHOT_API_URL: API, SHORT_IO_API_KEY: 'k_secret' },
    });
    writeSession(deps, API, {
      clientId: 'client-1',
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      expiresAt: '2026-12-12T01:00:00.000Z',
    });
    const { calls } = setup({
      deps,
      probe: PROBE_OK,
      puts: { 'id-2': jsonReply(401, {}) },
      extra: {
        [`POST ${API}/oauth/token`]: jsonReply(400, { error: 'invalid_grant' }),
      },
    });

    expect(await importHistory(['--domain', 'aconn.me'], deps)).toBe(1);

    expect(deps.stderr).toEqual([
      `Your sign-in to ${API} has ended. Run "slingshot login --api-url ${API}" again.`,
    ]);
    // nothing is asked of short.io for the third link
    expect(statsCalls(calls)).toHaveLength(2);
    expect(deps.stdout).toHaveLength(1);
    expect(
      Object.keys(
        readArchive(deps, 'aconn.me', 'history-checkpoint.json').done,
      ),
    ).toEqual(['lnk_1']);
    expect(readArchive(deps, 'aconn.me', 'history-report.json')).toMatchObject({
      done: 1,
      failed: [],
    });
  });

  it('writes breakdowns only with --breakdowns-only, without a probe', async () => {
    const hourly = jsonReply(
      200,
      statsResponse({ data: [{ x: '2024-01-01T05:00:00.000Z', y: '7' }] }),
    );
    const { deps, calls } = setup({ stats: { lnk_1: hourly } });
    expect(await importHistory(['--domain', 'aconn.me', '--breakdowns-only'], deps)).toBe(0);
    const sent = puts(calls);
    expect(sent).toHaveLength(3);
    for (const { body } of sent) {
      // no daily key, so the API keeps any daily rows the link has
      expect(Object.keys(body)).toEqual(['source', 'breakdowns']);
      expect(body.breakdowns).toEqual(readBreakdowns(statsResponse()).rows);
    }
    const report = readArchive(deps, 'aconn.me', 'history-report.json');
    expect(report.failed).toEqual([]);
    // the total of a link without a daily series stays in the report
    expect(report.totalsMismatch).toEqual(
      [1, 2, 3].map((n) => ({ shortioId: `lnk_${n}`, totalClicks: 7, seriesClicks: null })),
    );
    expect(deps.stdout[0]).toBe('[1/3] s1: 0 days, 0 clicks');
  });

  it('sends no daily key in --breakdowns-only when the checkpoint is not found', async () => {
    const { deps, calls } = setup();
    // a full import's checkpoint in the default archive, and a run
    // pointed at another directory that has none
    writeArchive(deps, ['aconn.me', 'history-checkpoint.json'], {
      version: 1,
      domain: 'aconn.me',
      done: { lnk_1: { linkId: 'id-1', mode: 'full', days: 2, clicks: 7, breakdowns: 6 } },
    });
    expect(
      await importHistory(
        ['--domain', 'aconn.me', '--breakdowns-only', '--archive-dir', 'elsewhere'],
        deps,
      ),
    ).toBe(0);
    const sent = puts(calls);
    expect(sent).toHaveLength(3);
    for (const { body } of sent) expect(body).not.toHaveProperty('daily');
  });

  it('imports the daily series in a full run after a breakdowns-only run', async () => {
    const first = setup();
    expect(await importHistory(['--domain', 'aconn.me', '--breakdowns-only'], first.deps)).toBe(0);
    expect(
      Object.values(readArchive(first.deps, 'aconn.me', 'history-checkpoint.json').done).map(
        (entry: Json) => entry.mode,
      ),
    ).toEqual(['breakdowns-only', 'breakdowns-only', 'breakdowns-only']);

    const again = testDeps({ env });
    again.cwd = first.deps.cwd;
    const second = setup({ probe: PROBE_OK, deps: again });
    expect(await importHistory(['--domain', 'aconn.me'], second.deps)).toBe(0);
    const sent = puts(second.calls);
    expect(sent.map((p) => p.url)).toEqual(
      [1, 2, 3].map((n) => `${API}/api/links/id-${n}/history`),
    );
    for (const { body } of sent) {
      expect(body.daily).toEqual([
        { date: '2024-01-01', clicks: 2 },
        { date: '2024-01-03', clicks: 5 },
      ]);
    }
    const done = readArchive(again, 'aconn.me', 'history-checkpoint.json').done;
    expect(Object.values(done).map((entry: Json) => entry.mode)).toEqual(['full', 'full', 'full']);
    expect(readArchive(again, 'aconn.me', 'history-report.json').skippedDone).toBe(0);
  });

  it('skips entries of either mode in a breakdowns-only run', async () => {
    const { deps, calls } = setup();
    const entry = { days: 2, clicks: 7, breakdowns: 6, at: '2026-12-11T00:00:00.000Z' };
    writeArchive(deps, ['aconn.me', 'history-checkpoint.json'], {
      version: 1,
      domain: 'aconn.me',
      done: {
        lnk_1: { ...entry, linkId: 'id-1', mode: 'full' },
        lnk_2: { ...entry, linkId: 'id-2', mode: 'breakdowns-only' },
        // an older checkpoint: no mode counts as full
        lnk_3: { ...entry, linkId: 'id-3' },
      },
    });
    expect(await importHistory(['--domain', 'aconn.me', '--breakdowns-only'], deps)).toBe(0);
    expect(statsCalls(calls)).toHaveLength(0);
    expect(readArchive(deps, 'aconn.me', 'history-report.json').skippedDone).toBe(3);
  });

  it('imports done links again with --refresh, in either mode', async () => {
    for (const extra of [[], ['--breakdowns-only']]) {
      const first = setup({ probe: PROBE_OK });
      expect(await importHistory(['--domain', 'aconn.me', ...extra], first.deps)).toBe(0);

      // the top-up just before cutover, a day later
      const later = testDeps({ env, now: () => new Date('2026-12-13T00:00:00.000Z') });
      later.cwd = first.deps.cwd;
      const again = setup({ deps: later });
      expect(
        await importHistory(['--domain', 'aconn.me', '--refresh', ...extra], again.deps),
      ).toBe(0);
      expect(statsCalls(again.calls)).toHaveLength(3);
      expect(puts(again.calls)).toHaveLength(3);
      const done = readArchive(later, 'aconn.me', 'history-checkpoint.json').done;
      expect(Object.values(done).map((entry: Json) => entry.at)).toEqual(
        Array(3).fill('2026-12-13T00:00:00.000Z'),
      );
      expect(readArchive(later, 'aconn.me', 'history-report.json')).toMatchObject({
        done: 3,
        skippedDone: 0,
      });
    }
  });

  it('never sends empty daily history over a full entry in a breakdowns-only refresh', async () => {
    const { deps, calls } = setup();
    const entry = { days: 0, clicks: 0, breakdowns: 6, at: '2026-12-11T00:00:00.000Z' };
    writeArchive(deps, ['aconn.me', 'history-checkpoint.json'], {
      version: 1,
      domain: 'aconn.me',
      done: {
        lnk_1: { ...entry, linkId: 'id-1', mode: 'full' },
        lnk_2: { ...entry, linkId: 'id-2', mode: 'breakdowns-only' },
      },
    });
    expect(
      await importHistory(['--domain', 'aconn.me', '--breakdowns-only', '--refresh'], deps),
    ).toBe(0);
    // lnk_1 holds a daily series; lnk_3 has no entry yet
    expect(puts(calls).map((p) => p.url)).toEqual([
      `${API}/api/links/id-2/history`,
      `${API}/api/links/id-3/history`,
    ]);
    expect(statsCalls(calls).some((c) => c.url.includes('lnk_1'))).toBe(false);
    expect(readArchive(deps, 'aconn.me', 'history-checkpoint.json').done.lnk_1).toMatchObject({
      mode: 'full',
      at: '2026-12-11T00:00:00.000Z',
    });
    expect(readArchive(deps, 'aconn.me', 'history-report.json')).toMatchObject({
      done: 2,
      skippedDone: 1,
    });
    expect(deps.stdout).toContain(
      'Skipped 1 link imported with daily clicks; run without --breakdowns-only to refresh it.',
    );
  });

  it('re-imports a breakdowns-only entry in a breakdowns-only refresh', async () => {
    const { deps, calls } = setup();
    const entry = { days: 0, clicks: 0, breakdowns: 6, at: '2026-12-11T00:00:00.000Z' };
    writeArchive(deps, ['aconn.me', 'history-checkpoint.json'], {
      version: 1,
      domain: 'aconn.me',
      done: {
        lnk_1: { ...entry, linkId: 'id-1', mode: 'full' },
        lnk_2: { ...entry, linkId: 'id-2', mode: 'breakdowns-only' },
        // no mode: an older checkpoint's entry, which was full
        lnk_3: { ...entry, linkId: 'id-3' },
      },
    });
    expect(
      await importHistory(['--domain', 'aconn.me', '--breakdowns-only', '--refresh'], deps),
    ).toBe(0);
    const sent = puts(calls);
    expect(sent.map((p) => p.url)).toEqual([`${API}/api/links/id-2/history`]);
    expect(Object.keys(sent[0]!.body)).toEqual(['source', 'breakdowns']);
    expect(sent[0]!.body.breakdowns).toEqual(readBreakdowns(statsResponse()).rows);
    expect(readArchive(deps, 'aconn.me', 'history-checkpoint.json').done.lnk_2).toMatchObject({
      mode: 'breakdowns-only',
      at: '2026-12-12T00:00:00.000Z',
    });
    expect(deps.stdout).toContain(
      'Skipped 2 links imported with daily clicks; run without --breakdowns-only to refresh them.',
    );
  });

  it('fails a link without a daily series and goes on', async () => {
    const hourly = jsonReply(
      200,
      statsResponse({ data: [{ x: '2024-01-01T05:00:00.000Z', y: '7' }] }),
    );
    const { deps, calls } = setup({ probe: PROBE_OK, stats: { lnk_2: hourly } });
    expect(await importHistory(['--domain', 'aconn.me'], deps)).toBe(1);
    expect(puts(calls).map((p) => p.url)).toEqual([
      `${API}/api/links/id-1/history`,
      `${API}/api/links/id-3/history`,
    ]);
    expect(readArchive(deps, 'aconn.me', 'stats', 'lnk_2.json')).toBeTruthy();
    expect(readArchive(deps, 'aconn.me', 'history-report.json').failed).toEqual([
      { shortioId: 'lnk_2', slug: 's2', reason: 'not-daily' },
    ]);
    expect(deps.stdout).toContain('[2/3] s2: failed (not-daily)');
    expect(deps.stdout).toContain('aconn.me: 3 imported links: 2 done now, 0 done before, 1 failed.');
  });

  it('reports a PUT that fails and goes on to the next link', async () => {
    const { deps, calls } = setup({
      probe: PROBE_OK,
      puts: { 'id-2': jsonReply(404, { error: { code: 'not_found', message: 'No such link.' } }) },
    });
    expect(await importHistory(['--domain', 'aconn.me'], deps)).toBe(1);
    expect(puts(calls)).toHaveLength(3);
    const report = readArchive(deps, 'aconn.me', 'history-report.json');
    expect(report.failed).toEqual([
      { shortioId: 'lnk_2', slug: 's2', reason: 'not_found: No such link.' },
    ]);
    expect(report.done).toBe(2);
    expect(
      Object.keys(readArchive(deps, 'aconn.me', 'history-checkpoint.json').done),
    ).toEqual(['lnk_1', 'lnk_3']);
  });

  it('reports a short.io error or an odd answer as a failed link', async () => {
    const { deps } = setup({
      probe: PROBE_OK,
      stats: { lnk_1: jsonReply(404, { message: 'Not found' }) },
      puts: { 'id-2': jsonReply(200, { unexpected: true }) },
    });
    expect(await importHistory(['--domain', 'aconn.me'], deps)).toBe(1);
    expect(readArchive(deps, 'aconn.me', 'history-report.json').failed).toEqual([
      { shortioId: 'lnk_1', slug: 's1', reason: 'short.io answered 404 for statistics of lnk_1' },
      { shortioId: 'lnk_2', slug: 's2', reason: 'The API sent an answer in an unexpected shape.' },
    ]);
  });

  it('fails a link whose short.io id cannot be a file name, without a request', async () => {
    const odd = apiLink(9, { shortioId: '../../escape' });
    const { deps, calls } = setup({ probe: PROBE_OK, links: [odd] });
    expect(await importHistory(['--domain', 'aconn.me'], deps)).toBe(1);
    expect(statsCalls(calls)).toHaveLength(0);
    expect(readArchive(deps, 'aconn.me', 'history-report.json').failed).toEqual([
      { shortioId: '../../escape', slug: 's9', reason: 'the short.io id is not a plain id' },
    ]);
  });

  it('records totals that differ and rows past the limits', async () => {
    const referer = Array.from({ length: 2001 }, (_, i) => ({
      referer: `r${i}.example.com`,
      score: i + 1,
    }));
    const start = Date.UTC(1990, 0, 1);
    const data = Array.from({ length: 10_001 }, (_, i) => ({
      x: new Date(start + i * 86_400_000).toISOString(),
      y: '1',
    }));
    const { deps, calls } = setup({
      probe: PROBE_OK,
      stats: {
        lnk_1: jsonReply(200, statsResponse({ totalClicks: 9 })),
        lnk_2: jsonReply(200, { ...statsResponse(), referer }),
        lnk_3: jsonReply(200, statsResponse({ data, totalClicks: 10_001 })),
      },
    });
    expect(await importHistory(['--domain', 'aconn.me'], deps)).toBe(0);
    const report = readArchive(deps, 'aconn.me', 'history-report.json');
    // compared with the daily clicks sent, after the 10000-day cut
    expect(report.totalsMismatch).toEqual([
      { shortioId: 'lnk_1', totalClicks: 9, seriesClicks: 7 },
      { shortioId: 'lnk_3', totalClicks: 10_001, seriesClicks: 10_000 },
    ]);
    expect(report.breakdownsDropped).toEqual([{ shortioId: 'lnk_2', dropped: 6 }]);
    expect(report.daysDropped).toEqual([{ shortioId: 'lnk_3', dropped: 1 }]);
    const sent = puts(calls);
    expect(sent[1]!.body.breakdowns).toHaveLength(2000);
    expect(sent[2]!.body.daily).toHaveLength(10_000);
    expect(sent[2]!.body.daily[0].date).toBe('1990-01-02');
    expect(deps.stdout).toEqual(
      expect.arrayContaining([
        "2 links: short.io's total clicks differ from the imported daily clicks; the totals are in the report.",
        '1 link had more than 2000 breakdown rows; the rows with the fewest clicks stay only in the archived stats.',
        '1 link had more than 10000 days; the earliest stay only in the archived stats.',
      ]),
    );
  });

  it('uses singular wording for one day and one click', async () => {
    const one = jsonReply(200, statsResponse({ data: [{ x: '2024-01-01', y: '1' }], totalClicks: 1 }));
    const { deps } = setup({ probe: PROBE_OK, links: [apiLink(1)], stats: { lnk_1: one } });
    expect(await importHistory(['--domain', 'aconn.me'], deps)).toBe(0);
    expect(deps.stdout.slice(0, 2)).toEqual([
      '[1/1] s1: 1 day, 1 click',
      'aconn.me: 1 imported link: 1 done now, 0 done before, 0 failed.',
    ]);
  });

  it('paces statistics requests by --interval-ms', async () => {
    const paced = setup({ probe: PROBE_OK });
    await importHistory(['--domain', 'aconn.me'], paced.deps);
    expect(paced.deps.sleeps).toEqual([1100, 1100]);
    const unpaced = setup({ probe: PROBE_OK });
    await importHistory(['--domain', 'aconn.me', '--interval-ms', '0'], unpaced.deps);
    expect(unpaced.deps.sleeps).toEqual([]);
    const slower = setup({ probe: PROBE_OK });
    await importHistory(['--domain', 'aconn.me', '--interval-ms', '5000'], slower.deps);
    expect(slower.deps.sleeps).toEqual([5000, 5000]);
  });

  it('refuses an --interval-ms that is not a whole number of 0 or more', async () => {
    for (const value of ['-1', '1.5', 'abc', '']) {
      const { deps, calls } = setup({ probe: PROBE_OK });
      expect(
        await main(['import-history', '--domain', 'aconn.me', `--interval-ms=${value}`], deps),
      ).toBe(2);
      expect(deps.stderr[0]).toBe('--interval-ms must be a whole number of milliseconds, 0 or more.');
      expect(calls).toHaveLength(0);
    }
    // parseArgs takes a separate -1 for an option and refuses it first
    const { deps, calls } = setup({ probe: PROBE_OK });
    expect(
      await main(['import-history', '--domain', 'aconn.me', '--interval-ms', '-1'], deps),
    ).toBe(2);
    expect(calls).toHaveLength(0);
  });

  it('needs --domain', async () => {
    const { deps } = setup({ probe: PROBE_OK });
    expect(await main(['import-history'], deps)).toBe(2);
    expect(deps.stderr[0]).toBe('Pass --domain <hostname>.');
  });

  it('exits 1 when the domain has no imported links', async () => {
    const created = [apiLink(1, { source: 'created', shortioId: null })];
    const { deps, calls } = setup({ probe: PROBE_OK, links: created });
    expect(await importHistory(['--domain', 'aconn.me'], deps)).toBe(1);
    expect(deps.stderr).toEqual(['No imported links on aconn.me. Run import-links first.']);
    expect(statsCalls(calls)).toHaveLength(0);
  });

  it('imports again a link whose checkpoint names another Slingshot link; no mode counts as full', async () => {
    const { deps, calls } = setup({ probe: PROBE_OK });
    writeArchive(deps, ['aconn.me', 'history-checkpoint.json'], {
      version: 1,
      domain: 'aconn.me',
      done: {
        lnk_1: { linkId: 'id-1', days: 2, clicks: 7, breakdowns: 6, at: '2026-12-11T00:00:00.000Z' },
        lnk_2: { linkId: 'id-old', days: 2, clicks: 7, breakdowns: 6, at: '2026-12-11T00:00:00.000Z' },
        lnk_3: 'done',
        // entries of links Slingshot no longer lists stay in the checkpoint
        lnk_8: 'done',
        lnk_9: {
          linkId: 'id-9',
          totalClicks: -1,
          seriesClicks: 2.5,
          breakdownsDropped: '3',
          daysDropped: null,
        },
      },
    });
    expect(await importHistory(['--domain', 'aconn.me'], deps)).toBe(0);
    expect(puts(calls).map((p) => p.url)).toEqual([
      `${API}/api/links/id-2/history`,
      `${API}/api/links/id-3/history`,
    ]);
    const done = readArchive(deps, 'aconn.me', 'history-checkpoint.json').done;
    expect(done.lnk_1.at).toBe('2026-12-11T00:00:00.000Z');
    expect(done.lnk_2.linkId).toBe('id-2');
    // an entry from before the report fields were kept, or with
    // unreadable ones, adds nothing
    expect(readArchive(deps, 'aconn.me', 'history-report.json')).toMatchObject({
      totalsMismatch: [],
      breakdownsDropped: [],
      daysDropped: [],
    });
  });

  it('refuses a checkpoint it cannot read', async () => {
    for (const checkpoint of [
      [],
      { version: 2, domain: 'aconn.me', done: {} },
      { version: 1, domain: 'other.example', done: {} },
      { version: 1, domain: 'aconn.me', done: [] },
    ]) {
      const { deps, calls } = setup({ probe: PROBE_OK });
      writeArchive(deps, ['aconn.me', 'history-checkpoint.json'], checkpoint);
      expect(await main(['import-history', '--domain', 'aconn.me'], deps)).toBe(1);
      expect(deps.stderr[0]).toBe(
        `slingshot: ${archivePath(deps, 'aconn.me', 'history-checkpoint.json')} is not a history checkpoint for aconn.me.`,
      );
      expect(statsCalls(calls)).toHaveLength(0);
    }
  });

  it('keeps the token and the key out of the output and the archive', async () => {
    const { deps, calls } = setup({
      probe: PROBE_OK,
      puts: { 'id-2': jsonReply(401, { error: { code: 'unauthorized', message: 'No valid token.' } }) },
    });
    await importHistory(['--domain', 'aconn.me'], deps);
    expect(calls.find((c) => c.method === 'PUT')!.headers.get('authorization')).toBe(
      'Bearer slt_secret_value',
    );
    const dir = archivePath(deps, 'aconn.me');
    const files = [
      ...readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => join(dir, f)),
      ...readdirSync(join(dir, 'stats')).map((f) => join(dir, 'stats', f)),
    ];
    const text = [
      ...files.map((f) => readFileSync(f, 'utf8')),
      ...deps.stdout,
      ...deps.stderr,
    ].join('\n');
    expect(text).not.toContain('slt_secret_value');
    expect(text).not.toContain('k_secret');
  });
});

describe('main', () => {
  it('registers probe-history and import-history and lists them', () => {
    expect(Object.keys(COMMANDS)).toEqual(
      expect.arrayContaining(['probe-history', 'import-history']),
    );
    expect(USAGE).toContain('probe-history');
    expect(USAGE).toContain('import-history');
    expect(USAGE).toContain('--refresh');
  });
});

/** Wraps a link's PUT route so it records whether its stats file exists. */
function setupPutCheck(deps: TestDeps, id: string, shortioId: string, seen: boolean[]): void {
  const fetch = deps.fetch;
  deps.fetch = (input, init) => {
    if (init?.method === 'PUT' && input === `${API}/api/links/${id}/history`) {
      seen.push(existsSync(archivePath(deps, 'aconn.me', 'stats', `${shortioId}.json`)));
    }
    return fetch(input, init);
  };
}
