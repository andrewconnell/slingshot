import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { AnalyticsError } from '../src/rollup/analytics';
import {
  addDays,
  breakdownSql,
  clicksSql,
  notFoundSql,
} from '../src/rollup/queries';
import {
  ROLLUP_INSERT_CHUNK,
  ROLLUP_LOOKBACK_DAYS,
  ROLLUP_MAX_AGE_DAYS,
  RollupError,
  rollupDay,
  rollupRecent,
} from '../src/rollup/service';
import { callApi, createDomainViaApi, createLinkViaApi, newAccount, seedLinks } from './helpers/api';
import { TEST_ACCOUNT_ID, answerDay, mockAnalytics } from './helpers/analytics';
import { seedBreakdown, seedDaily } from './helpers/clicks';
import { captureLogs, mockFetch } from './helpers/fetch-mock';

const NOW = new Date('2026-12-14T02:30:00.000Z');

// The tests share D1 within this file, and a roll-up replaces a whole
// day for every account, so each test owns its day: k >= 3 here, while
// rollupRecent owns 2026-12-11 to 2026-12-13 (k = 0..2).
const dayOf = (k: number) => addDays('2026-12-13', -k);

// An account with a domain and one link on it.
async function setup() {
  const { token, accountId } = await newAccount();
  const host = await createDomainViaApi(token);
  const link = await createLinkViaApi(token, {
    domain: host,
    destination: 'https://www.example.com/post',
    openGraph: 'skip',
  });
  const domain = await env.DB.prepare('SELECT id FROM domain WHERE hostname = ?')
    .bind(host)
    .first<{ id: string }>();
  return { token, accountId, host, domainId: domain!.id, linkId: link.id as string };
}

// The rows of the example day: a link with 5 clicks and its domain with
// two not-found paths.
function dayRows(linkId: string, host: string, clicks = 5) {
  return {
    clicks: [{ link_id: linkId, clicks: String(clicks) }],
    breakdowns: {
      country: [
        { link_id: linkId, value: 'DE', clicks: '2' },
        { link_id: linkId, value: 'US', clicks: '3' },
      ],
      referrer_host: [{ link_id: linkId, value: 'news.example.com', clicks: '4' }],
    },
    notFound: [
      { hostname: host, path: 'Promo', hits: '1', last_referrer_host: 'x.example.com' },
      { hostname: host, path: 'old-post', hits: '7', last_referrer_host: '' },
    ],
  };
}

async function daily(linkId: string) {
  const { results } = await env.DB.prepare(
    'SELECT date, source, clicks FROM click_daily WHERE link_id = ? ORDER BY date, source',
  )
    .bind(linkId)
    .all();
  return results;
}

async function breakdowns(linkId: string) {
  const { results } = await env.DB.prepare(
    `SELECT period, dimension, value, source, clicks FROM click_breakdown
      WHERE link_id = ? ORDER BY period, source, dimension, value`,
  )
    .bind(linkId)
    .all();
  return results;
}

async function notFound(domainId: string) {
  const { results } = await env.DB.prepare(
    `SELECT path, date, hits, last_referrer_host FROM not_found_daily
      WHERE domain_id = ? ORDER BY date, path`,
  )
    .bind(domainId)
    .all();
  return results;
}

async function snapshot(linkId: string, domainId: string) {
  return {
    daily: await daily(linkId),
    breakdowns: await breakdowns(linkId),
    notFound: await notFound(domainId),
  };
}

async function failure(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    return err;
  }
  throw new Error('expected a rejection');
}

// A DB that records the size of each batch, then runs it.
function countingDb(sizes: number[]): D1Database {
  return {
    prepare: (query: string) => env.DB.prepare(query),
    batch: (statements: D1PreparedStatement[]) => {
      sizes.push(statements.length);
      return env.DB.batch(statements);
    },
  } as unknown as D1Database;
}

describe('constants', () => {
  it('looks back 3 days, at most 80, in chunks of 500', () => {
    expect([ROLLUP_LOOKBACK_DAYS, ROLLUP_MAX_AGE_DAYS, ROLLUP_INSERT_CHUNK]).toEqual([3, 80, 500]);
  });
});

describe('rollupDay', () => {
  it('writes the day as edge rows and not-found rows', async () => {
    const day = dayOf(3);
    const { host, domainId, linkId } = await setup();
    const { queries } = mockAnalytics(answerDay(day, dayRows(linkId, host)));

    expect(await rollupDay(env, day, NOW)).toEqual({
      day,
      clicks: 1,
      breakdowns: 3,
      notFound: 2,
    });
    expect(queries).toHaveLength(7);
    expect(await daily(linkId)).toEqual([{ date: day, source: 'edge', clicks: 5 }]);
    expect(await breakdowns(linkId)).toEqual([
      { period: day, dimension: 'country', value: 'DE', source: 'edge', clicks: 2 },
      { period: day, dimension: 'country', value: 'US', source: 'edge', clicks: 3 },
      { period: day, dimension: 'referrer_host', value: 'news.example.com', source: 'edge', clicks: 4 },
    ]);
    expect(await notFound(domainId)).toEqual([
      { path: 'Promo', date: day, hits: 1, last_referrer_host: 'x.example.com' },
      { path: 'old-post', date: day, hits: 7, last_referrer_host: null },
    ]);
  });

  it('replaces a day on a re-run, and an empty answer clears it', async () => {
    const day = dayOf(4);
    const { host, domainId, linkId } = await setup();
    mockAnalytics(answerDay(day, dayRows(linkId, host)));
    await rollupDay(env, day, NOW);

    mockAnalytics(answerDay(day, dayRows(linkId, host, 8)));
    await rollupDay(env, day, NOW);
    expect(await daily(linkId)).toEqual([{ date: day, source: 'edge', clicks: 8 }]);
    expect(await breakdowns(linkId)).toHaveLength(3);
    expect(await notFound(domainId)).toHaveLength(2);

    mockAnalytics(() => []);
    expect(await rollupDay(env, day, NOW)).toEqual({ day, clicks: 0, breakdowns: 0, notFound: 0 });
    expect(await snapshot(linkId, domainId)).toEqual({ daily: [], breakdowns: [], notFound: [] });
  });

  it('never touches short.io rows or other days', async () => {
    const day = dayOf(5);
    const { host, domainId, linkId } = await setup();
    await seedDaily(linkId, [
      [day, 'shortio', 9],
      [dayOf(30), 'edge', 6],
    ]);
    await seedBreakdown(linkId, [
      ['all', 'country', 'US', 'shortio', 40],
      [day, 'country', 'FR', 'shortio', 2],
      [dayOf(30), 'country', 'US', 'edge', 6],
    ]);

    mockAnalytics(() => []);
    await rollupDay(env, day, NOW);
    mockAnalytics(answerDay(day, dayRows(linkId, host)));
    await rollupDay(env, day, NOW);

    expect(await daily(linkId)).toEqual([
      { date: dayOf(30), source: 'edge', clicks: 6 },
      { date: day, source: 'edge', clicks: 5 },
      { date: day, source: 'shortio', clicks: 9 },
    ]);
    expect(await breakdowns(linkId)).toEqual([
      { period: dayOf(30), dimension: 'country', value: 'US', source: 'edge', clicks: 6 },
      { period: day, dimension: 'country', value: 'DE', source: 'edge', clicks: 2 },
      { period: day, dimension: 'country', value: 'US', source: 'edge', clicks: 3 },
      { period: day, dimension: 'referrer_host', value: 'news.example.com', source: 'edge', clicks: 4 },
      { period: day, dimension: 'country', value: 'FR', source: 'shortio', clicks: 2 },
      { period: 'all', dimension: 'country', value: 'US', source: 'shortio', clicks: 40 },
    ]);
    expect(await notFound(domainId)).toHaveLength(2);
  });

  it('drops rows for an unknown link or hostname', async () => {
    const day = dayOf(6);
    const { host, domainId, linkId } = await setup();
    mockAnalytics(
      answerDay(day, {
        clicks: [
          { link_id: linkId, clicks: '2' },
          { link_id: 'no-such-link', clicks: '5' },
        ],
        breakdowns: { os: [{ link_id: 'no-such-link', value: 'Linux', clicks: '5' }] },
        notFound: [
          { hostname: host, path: 'x', hits: '1', last_referrer_host: '' },
          { hostname: 'nobody.example.net', path: 'x', hits: '3', last_referrer_host: '' },
        ],
      }),
    );
    expect(await rollupDay(env, day, NOW)).toEqual({ day, clicks: 1, breakdowns: 0, notFound: 1 });
    expect(await daily(linkId)).toEqual([{ date: day, source: 'edge', clicks: 2 }]);
    expect(await notFound(domainId)).toEqual([
      { path: 'x', date: day, hits: 1, last_referrer_host: null },
    ]);
  });

  const QUERIES: Array<[string, (day: string) => string]> = [
    ['clicks', clicksSql],
    ['country', (d) => breakdownSql(d, 'country')],
    ['referrer_host', (d) => breakdownSql(d, 'referrer_host')],
    ['browser', (d) => breakdownSql(d, 'browser')],
    ['os', (d) => breakdownSql(d, 'os')],
    ['device_class', (d) => breakdownSql(d, 'device_class')],
    ['not-found', notFoundSql],
  ];

  it.each(QUERIES.map(([name, sql], i) => [name, sql, 7 + i] as const))(
    'writes nothing when the %s query fails',
    async (_name, sql, k) => {
      const day = dayOf(k);
      const { host, domainId, linkId } = await setup();
      mockAnalytics(answerDay(day, dayRows(linkId, host)));
      await rollupDay(env, day, NOW);
      const before = await snapshot(linkId, domainId);

      const answer = answerDay(day, dayRows(linkId, host, 8));
      mockAnalytics((q) => (q === sql(day) ? new Response('denied', { status: 403 }) : answer(q)));
      const err = await failure(rollupDay(env, day, NOW));
      expect(err).toBeInstanceOf(AnalyticsError);
      expect((err as AnalyticsError).code).toBe('status');
      expect((err as AnalyticsError).status).toBe(403);
      expect(await snapshot(linkId, domainId)).toEqual(before);
    },
  );

  it('fails a day of more than 10,000 rows and writes nothing', async () => {
    const day = dayOf(14);
    const { host, domainId, linkId } = await setup();
    mockAnalytics(answerDay(day, dayRows(linkId, host)));
    await rollupDay(env, day, NOW);
    const before = await snapshot(linkId, domainId);

    const rows = Array.from({ length: 10001 }, (_, i) => ({ link_id: `x${i}`, clicks: '1' }));
    const { queries } = mockAnalytics(answerDay(day, { clicks: rows }));
    const err = await failure(rollupDay(env, day, NOW));
    expect(err).toBeInstanceOf(RollupError);
    expect((err as RollupError).code).toBe('too_many_rows');
    expect(queries).toHaveLength(1);
    expect(await snapshot(linkId, domainId)).toEqual(before);
  });

  it('takes a day of exactly 10,000 rows', async () => {
    const day = dayOf(15);
    const { accountId, host } = await setup();
    const ids = await seedLinks(accountId, host, 3);
    const rows = Array.from({ length: 10000 }, (_, i) => ({
      link_id: i < 3 ? ids[i] : `x${i}`,
      clicks: '1',
    }));
    mockAnalytics(answerDay(day, { clicks: rows }));
    expect(await rollupDay(env, day, NOW)).toEqual({ day, clicks: 3, breakdowns: 0, notFound: 0 });
  });

  it('writes 1,201 rows in three chunks of one batch', async () => {
    const day = dayOf(16);
    const { accountId, host } = await setup();
    const ids = await seedLinks(accountId, host, 1201);
    mockAnalytics(answerDay(day, { clicks: ids.map((id) => ({ link_id: id, clicks: '2' })) }));
    const sizes: number[] = [];
    const result = await rollupDay({ ...env, DB: countingDb(sizes) }, day, NOW);
    expect(result.clicks).toBe(1201);
    // 3 deletes and 3 click chunks; no breakdown or not-found rows
    expect(sizes).toEqual([6]);
    const counted = await env.DB.prepare(
      "SELECT COUNT(*) AS n, SUM(clicks) AS total FROM click_daily WHERE date = ? AND source = 'edge'",
    )
      .bind(day)
      .first();
    expect(counted).toEqual({ n: 1201, total: 2402 });
  });

  it.each([
    ['today', '2026-12-14'],
    ['a later day', '2026-12-20'],
    ['81 days back', '2026-09-24'],
    ['not a day', '2026-02-30'],
  ])('refuses %s without a query', async (_name, day) => {
    const { calls } = mockFetch({});
    const err = await failure(rollupDay(env, day, NOW));
    expect(err).toBeInstanceOf(RollupError);
    expect((err as RollupError).code).toBe('out_of_range');
    expect(calls).toHaveLength(0);
  });

  it('takes a day 80 days back', async () => {
    const { queries } = mockAnalytics(() => []);
    expect(await rollupDay(env, '2026-09-25', NOW)).toEqual({
      day: '2026-09-25',
      clicks: 0,
      breakdowns: 0,
      notFound: 0,
    });
    expect(queries).toHaveLength(7);
  });
});

describe('readers of the rolled-up rows', () => {
  it('shows the day in stats and in the not-found report', async () => {
    const day = dayOf(17);
    const { token, host, linkId } = await setup();
    mockAnalytics(answerDay(day, dayRows(linkId, host)));
    await rollupDay(env, day, NOW);

    const stats = await callApi(token, 'GET', `/stats?link=${linkId}&from=${day}&to=${day}`);
    expect(stats.status).toBe(200);
    expect(stats.body.daily).toEqual([{ date: day, edge: 5, shortio: 0 }]);
    expect(stats.body.breakdowns.country).toEqual([
      { value: 'US', clicks: 3 },
      { value: 'DE', clicks: 2 },
    ]);

    const report = await callApi(
      token,
      'GET',
      `/reports/not-found?domain=${host}&from=${day}&to=${day}`,
    );
    expect(report.status).toBe(200);
    expect(report.body.paths).toContainEqual({
      domain: host,
      path: 'old-post',
      hits: 7,
      lastSeen: day,
      lastReferrerHost: null,
    });
  });

  it('marks the first edge day as the cutover of a domain with short.io history', async () => {
    const day = dayOf(18);
    const { token, host, linkId } = await setup();
    await seedDaily(linkId, [[dayOf(40), 'shortio', 4]]);
    mockAnalytics(answerDay(day, dayRows(linkId, host)));
    await rollupDay(env, day, NOW);

    const stats = await callApi(token, 'GET', `/stats?link=${linkId}&from=${dayOf(40)}&to=${day}`);
    expect(stats.body.cutovers).toEqual([{ domain: host, date: day }]);
  });
});

describe('rollupRecent', () => {
  const DAYS = ['2026-12-11', '2026-12-12', '2026-12-13'];

  async function threeDays() {
    const { host, domainId, linkId } = await setup();
    const answers = DAYS.map((day, i) =>
      answerDay(day, {
        clicks: [{ link_id: linkId, clicks: String(i + 1) }],
        notFound: [{ hostname: host, path: 'secret-path', hits: '1', last_referrer_host: '' }],
      }),
    );
    return { host, domainId, linkId, answers };
  }

  it('rolls up the last three complete days, oldest first', async () => {
    const { linkId, answers } = await threeDays();
    const logs = captureLogs();
    const { queries } = mockAnalytics((sql) => answers.flatMap((a) => a(sql)));

    const results = await rollupRecent(env, NOW);
    expect(results).toEqual(DAYS.map((day) => ({ day, clicks: 1, breakdowns: 0, notFound: 1 })));
    expect(queries).toHaveLength(21);
    expect(queries.slice(0, 7)).toContain(clicksSql('2026-12-11'));
    expect(queries.slice(7, 14)).toContain(clicksSql('2026-12-12'));
    expect(queries.slice(14)).toContain(clicksSql('2026-12-13'));
    expect(await daily(linkId)).toEqual(
      DAYS.map((date, i) => ({ date, source: 'edge', clicks: i + 1 })),
    );
    expect(logs.text().split('\n')).toEqual(
      DAYS.map(
        (day) =>
          `slingshot: rollup done {"day":"${day}","clicks":1,"breakdowns":0,"notFound":1}`,
      ),
    );
  });

  it('rolls up the other days when one fails, then rejects', async () => {
    const { linkId, answers } = await threeDays();
    const logs = captureLogs();
    mockAnalytics((sql) =>
      sql.includes('timestamp >= toDateTime(1797033600)') // 2026-12-12
        ? new Response('denied', { status: 403 })
        : answers.flatMap((a) => a(sql)),
    );

    await expect(rollupRecent(env, NOW)).rejects.toThrow(new Error('slingshot: rollup failed'));
    expect((await daily(linkId)).map((r) => r.date)).toEqual(['2026-12-11', '2026-12-13']);
    const text = logs.text();
    expect(text).toContain(
      'slingshot: rollup failed {"day":"2026-12-12","reason":"status","status":403}',
    );
    expect(text.match(/slingshot: rollup done/g)).toHaveLength(2);
    for (const secret of ['test-analytics-token', TEST_ACCOUNT_ID, 'SELECT', 'secret-path']) {
      expect(text).not.toContain(secret);
    }
  });

  it('rolls up an empty day, touching nothing, before the first event', async () => {
    const { linkId } = await threeDays();
    await seedDaily(linkId, [['2026-12-12', 'edge', 9]]);
    const logs = captureLogs();
    const { queries } = mockAnalytics((sql) =>
      sql === 'SHOW TABLES'
        ? []
        : Response.json({ errors: ['unable to find type of column'] }, { status: 422 }),
    );

    const results = await rollupRecent(env, NOW);
    expect(results).toEqual(
      DAYS.map((day) => ({ day, clicks: 0, breakdowns: 0, notFound: 0, noEvents: true })),
    );
    expect(queries.filter((q) => q === 'SHOW TABLES')).toHaveLength(3);
    expect(await daily(linkId)).toEqual([{ date: '2026-12-12', source: 'edge', clicks: 9 }]);
    expect(logs.text().split('\n')).toEqual(
      DAYS.map(
        (day) =>
          `slingshot: rollup done {"day":"${day}","clicks":0,"breakdowns":0,"notFound":0,"noEvents":true}`,
      ),
    );
  });

  it('fails a 422 when the dataset exists', async () => {
    await threeDays();
    const logs = captureLogs();
    mockAnalytics((sql) =>
      sql === 'SHOW TABLES'
        ? [{ dataset: 'slingshot_events' }]
        : new Response('bad query', { status: 422 }),
    );

    await expect(rollupRecent(env, NOW)).rejects.toThrow('slingshot: rollup failed');
    expect(logs.text().split('\n')).toEqual(
      DAYS.map(
        (day) => `slingshot: rollup failed {"day":"${day}","reason":"status","status":422}`,
      ),
    );
  });

  it('logs a too-large day with its code', async () => {
    const { answers } = await threeDays();
    const logs = captureLogs();
    const big = Array.from({ length: 10001 }, (_, i) => ({ link_id: `x${i}`, clicks: '1' }));
    mockAnalytics((sql) =>
      sql === clicksSql('2026-12-13') ? big : answers.flatMap((a) => a(sql)),
    );
    await expect(rollupRecent(env, NOW)).rejects.toThrow('slingshot: rollup failed');
    expect(logs.text()).toContain(
      'slingshot: rollup failed {"day":"2026-12-13","reason":"too_many_rows"}',
    );
  });

  it('logs any other failure as an error', async () => {
    const logs = captureLogs();
    mockAnalytics(() => []);
    const failing = {
      prepare: (query: string) => env.DB.prepare(query),
      batch: () => Promise.reject(new Error(`D1 down ${TEST_ACCOUNT_ID}`)),
    } as unknown as D1Database;

    await expect(rollupRecent({ ...env, DB: failing }, NOW)).rejects.toThrow(
      'slingshot: rollup failed',
    );
    expect(logs.text().split('\n')).toEqual(
      DAYS.map((day) => `slingshot: rollup failed {"day":"${day}","reason":"error"}`),
    );
  });
});
