import { describe, expect, it } from 'vitest';
import {
  capDays,
  MAX_BREAKDOWNS,
  MAX_COUNT,
  MAX_DAYS,
  readBreakdowns,
  readDailySeries,
  readSeriesPoints,
  readTotals,
} from '../src/history/transform.ts';
import { statsResponse } from './fixtures/stats.ts';

const at = (x: string, y = '1') => ({ x, y });

/** A stats answer with only the given breakdown lists. */
function withLists(lists: Record<string, unknown>): Record<string, unknown> {
  return { ...statsResponse(), country: [], referer: [], browser: [], os: [], device: [], ...lists };
}

describe('readDailySeries', () => {
  it('reads the daily series and drops days without clicks', () => {
    expect(readDailySeries(statsResponse())).toEqual({
      ok: true,
      daily: [
        { date: '2024-01-01', clicks: 2 },
        { date: '2024-01-03', clicks: 5 },
      ],
      seriesClicks: 7,
    });
  });

  it('takes an empty series as a series with no days', () => {
    expect(readDailySeries(statsResponse({ data: [] }))).toEqual({
      ok: true,
      daily: [],
      seriesClicks: 0,
    });
  });

  it('refuses a point that is not a UTC midnight', () => {
    expect(
      readDailySeries(statsResponse({ data: [at('2024-01-01T05:00:00.000Z')] })),
    ).toEqual({ ok: false, reason: 'not-daily' });
  });

  it.each([
    ['an offset other than UTC', '2024-01-01T00:00:00+02:00'],
    ['minutes past midnight', '2024-01-01T00:01:00Z'],
    ['a fraction past midnight', '2024-01-01T00:00:00.001Z'],
    ['an impossible day', '2024-02-30T00:00:00.000Z'],
    ['a month beyond 12', '2024-13-01'],
    ['a loose date', 'Jan 1 2024'],
    ['an empty string', ''],
  ])('refuses %s as not-daily', (_name, x) => {
    expect(readDailySeries(statsResponse({ data: [at(x)] }))).toEqual({
      ok: false,
      reason: 'not-daily',
    });
  });

  it('refuses a point whose x is not a string, or that is not an object', () => {
    for (const point of [{ x: 1704067200000, y: '1' }, null, 'x']) {
      expect(
        readDailySeries({ clickStatistics: { datasets: [{ data: [point] }] } }),
      ).toEqual({ ok: false, reason: 'not-daily' });
    }
  });

  it.each([
    ['a date', '2024-01-05', '2024-01-05'],
    ['a date without zero padding', '2024-1-5', '2024-01-05'],
    ['seconds and Z', '2024-01-05T00:00:00Z', '2024-01-05'],
    ['a zero offset', '2024-01-05T00:00:00+00:00', '2024-01-05'],
    ['a compact zero offset', '2024-01-05T00:00:00.000-0000', '2024-01-05'],
    ['no offset (the request asks for UTC)', '2024-01-05T00:00', '2024-01-05'],
  ])('reads %s as a zero-padded day', (_name, x, date) => {
    expect(readDailySeries(statsResponse({ data: [at(x, '3')] }))).toEqual({
      ok: true,
      daily: [{ date, clicks: 3 }],
      seriesClicks: 3,
    });
  });

  it('refuses two points on one day, even when spelled differently', () => {
    expect(
      readDailySeries(
        statsResponse({ data: [at('2024-01-01T00:00:00.000Z'), at('2024-01-01T00:00:00.000Z')] }),
      ),
    ).toEqual({ ok: false, reason: 'duplicate-day' });
    expect(
      readDailySeries(statsResponse({ data: [at('2024-1-1', '0'), at('2024-01-01', '0')] })),
    ).toEqual({ ok: false, reason: 'duplicate-day' });
  });

  it.each(['1.5', '-1', '', 'abc', '2147483648'])('refuses the count %j', (y) => {
    expect(readDailySeries(statsResponse({ data: [at('2024-01-01', y)] }))).toEqual({
      ok: false,
      reason: 'bad-count',
    });
  });

  it('takes a count that is a whole number', () => {
    expect(
      readDailySeries({
        clickStatistics: { datasets: [{ data: [{ x: '2024-01-01', y: 4 }] }] },
      }),
    ).toEqual({ ok: true, daily: [{ date: '2024-01-01', clicks: 4 }], seriesClicks: 4 });
    expect(
      readDailySeries({
        clickStatistics: { datasets: [{ data: [{ x: '2024-01-01', y: 4.5 }] }] },
      }),
    ).toEqual({ ok: false, reason: 'bad-count' });
  });

  it('sorts the days', () => {
    const series = readDailySeries(
      statsResponse({ data: [at('2024-01-03', '1'), at('2024-01-01', '2')] }),
    );
    expect(series.ok && series.daily.map((d) => d.date)).toEqual(['2024-01-01', '2024-01-03']);
  });

  it.each([
    ['no answer', null],
    ['no clickStatistics', { totalClicks: 3 }],
    ['no datasets', { clickStatistics: {} }],
    ['an empty dataset list', { clickStatistics: { datasets: [] } }],
    ['a dataset that is not an object', { clickStatistics: { datasets: [null] } }],
    ['a dataset without data', { clickStatistics: { datasets: [{}] } }],
  ])('finds no series in %s', (_name, stats) => {
    expect(readDailySeries(stats)).toEqual({ ok: false, reason: 'no-series' });
  });
});

describe('readSeriesPoints', () => {
  it('keeps days without clicks', () => {
    expect(readSeriesPoints(statsResponse())).toEqual({
      ok: true,
      points: [
        { date: '2024-01-01', clicks: 2 },
        { date: '2024-01-02', clicks: 0 },
        { date: '2024-01-03', clicks: 5 },
      ],
      seriesClicks: 7,
    });
  });
});

describe('capDays', () => {
  const days = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      date: new Date(Date.UTC(1990, 0, 1) + i * 86_400_000).toISOString().slice(0, 10),
      clicks: 1,
    }));

  it('keeps a series within the limit whole', () => {
    const daily = days(MAX_DAYS);
    expect(capDays(daily)).toEqual({ daily, dropped: 0 });
  });

  it('keeps the latest 10000 days and counts the rest', () => {
    const daily = days(MAX_DAYS + 2);
    const capped = capDays(daily);
    expect(capped.dropped).toBe(2);
    expect(capped.daily).toHaveLength(10000);
    expect(capped.daily[0]).toEqual(daily[2]);
    expect(capped.daily.at(-1)).toEqual(daily.at(-1));
  });
});

describe('readBreakdowns', () => {
  it('maps the five dimensions and leaves the rest in the archive', () => {
    expect(readBreakdowns(statsResponse())).toEqual({
      rows: [
        { dimension: 'country', value: 'US', clicks: 4 },
        { dimension: 'country', value: 'FR', clicks: 3 },
        { dimension: 'referrer_host', value: 'news.example.com', clicks: 2 },
        { dimension: 'browser', value: 'Chrome', clicks: 6 },
        { dimension: 'os', value: 'Windows', clicks: 5 },
        { dimension: 'device_class', value: 'desktop', clicks: 7 },
      ],
      dropped: 0,
    });
  });

  it("falls back to an item's first other string property", () => {
    expect(readBreakdowns(withLists({ browser: [{ name: 'Edge', score: 1 }] })).rows).toEqual([
      { dimension: 'browser', value: 'Edge', clicks: 1 },
    ]);
  });

  it('skips an item without a usable value', () => {
    const lists = withLists({
      browser: [
        { score: 2 },
        { browser: '   ', score: 1 },
        // an own value that is blank does not fall back to another
        { browser: '', name: 'Edge', score: 1 },
        { browser: 'Chr\u0000ome', score: 1 },
        { browser: 'Fire\nfox', score: 1 },
        { browser: 7, score: 1 },
        null,
        'Chrome',
      ],
    });
    expect(readBreakdowns(lists)).toEqual({ rows: [], dropped: 0 });
  });

  it('cuts a value to its first 200 characters', () => {
    const long = 'a'.repeat(250);
    expect(readBreakdowns(withLists({ os: [{ os: long, score: 3 }] })).rows).toEqual([
      { dimension: 'os', value: 'a'.repeat(200), clicks: 3 },
    ]);
  });

  it('sums long values that share their first 200 characters', () => {
    const stem = 'r'.repeat(200);
    const lists = withLists({
      referer: [
        { referer: `${stem}.one.example`, score: 2 },
        { referer: `${stem}.two.example`, score: 5 },
      ],
    });
    expect(readBreakdowns(lists).rows).toEqual([
      { dimension: 'referrer_host', value: stem, clicks: 7 },
    ]);
  });

  it('never splits a surrogate pair when it cuts', () => {
    const value = `${'b'.repeat(199)}\u{1F600}tail`;
    expect(readBreakdowns(withLists({ os: [{ os: value, score: 1 }] })).rows).toEqual([
      { dimension: 'os', value: 'b'.repeat(199), clicks: 1 },
    ]);
  });

  it('trims a cut that ends in spaces, as the endpoint would', () => {
    const value = `${'c'.repeat(198)}  tail`;
    const lists = withLists({
      os: [
        { os: value, score: 1 },
        { os: 'c'.repeat(198), score: 2 },
      ],
    });
    expect(readBreakdowns(lists).rows).toEqual([
      { dimension: 'os', value: 'c'.repeat(198), clicks: 3 },
    ]);
  });

  it('drops a value with a lone surrogate and keeps a whole pair', () => {
    const lists = withLists({
      os: [
        { os: 'Lin\uD800ux', score: 1 },
        { os: '\uDC00Mac', score: 1 },
        { os: 'Win \u{1F600}', score: 2 },
      ],
    });
    expect(readBreakdowns(lists).rows).toEqual([
      { dimension: 'os', value: 'Win \u{1F600}', clicks: 2 },
    ]);
  });

  it('still drops a long value with a control character', () => {
    const value = `${'d'.repeat(250)}\u0007`;
    expect(readBreakdowns(withLists({ os: [{ os: value, score: 1 }] })).rows).toEqual([]);
  });

  it('trims a value and keeps one of exactly 200 characters', () => {
    const long = 'y'.repeat(200);
    expect(
      readBreakdowns(withLists({ os: [{ os: ' \tLinux\n', score: 1 }, { os: long, score: 2 }] })).rows,
    ).toEqual([
      { dimension: 'os', value: 'Linux', clicks: 1 },
      { dimension: 'os', value: long, clicks: 2 },
    ]);
  });

  it('skips a score that is not a whole number, and drops zero clicks', () => {
    const lists = withLists({
      os: [
        { os: 'A', score: 1.5 },
        { os: 'B', score: -1 },
        { os: 'C', score: '3.0' },
        { os: 'D' },
        { os: 'E', score: 0 },
        { os: 'F', score: ' 3' },
        { os: 'G', score: '-3' },
        { os: 'H', score: '' },
        { os: 'I', score: '0' },
        { os: 'J', score: null },
      ],
    });
    expect(readBreakdowns(lists)).toEqual({ rows: [], dropped: 0 });
  });

  it('takes a score that is a string of digits as that number', () => {
    const lists = withLists({
      os: [
        { os: 'Linux', score: '3' },
        { os: 'Linux', score: 2 },
        { os: 'Mac', score: '012' },
      ],
    });
    expect(readBreakdowns(lists).rows).toEqual([
      { dimension: 'os', value: 'Linux', clicks: 5 },
      { dimension: 'os', value: 'Mac', clicks: 12 },
    ]);
  });

  it('sums repeated values, including ones that differ only in spaces', () => {
    const lists = withLists({
      country: [
        { country: 'US', score: 4 },
        { country: ' US', score: 3 },
      ],
    });
    expect(readBreakdowns(lists).rows).toEqual([{ dimension: 'country', value: 'US', clicks: 7 }]);
  });

  it('keeps a sum within the endpoint limit', () => {
    const lists = withLists({
      country: [
        { country: 'US', score: MAX_COUNT },
        { country: 'US', score: 5 },
      ],
    });
    expect(readBreakdowns(lists).rows).toEqual([
      { dimension: 'country', value: 'US', clicks: MAX_COUNT },
    ]);
  });

  it('ignores a list that is not an array, and an answer that is not an object', () => {
    expect(readBreakdowns(withLists({ browser: { Chrome: 6 } }))).toEqual({ rows: [], dropped: 0 });
    expect(readBreakdowns(null)).toEqual({ rows: [], dropped: 0 });
  });

  it('keeps the 2000 rows with the most clicks', () => {
    const referer = Array.from({ length: MAX_BREAKDOWNS + 1 }, (_, i) => ({
      referer: `r${i + 1}.example.com`,
      score: i + 1,
    }));
    const { rows, dropped } = readBreakdowns(withLists({ referer }));
    expect(rows).toHaveLength(2000);
    expect(dropped).toBe(1);
    expect(rows.some((r) => r.value === 'r1.example.com')).toBe(false);
  });

  it('breaks ties by dimension, then by value', () => {
    const referer = Array.from({ length: MAX_BREAKDOWNS - 1 }, (_, i) => ({
      referer: `r${String(i).padStart(4, '0')}.example.com`,
      score: 1,
    }));
    const { rows, dropped } = readBreakdowns(
      withLists({
        referer,
        os: [
          { os: 'B', score: 1 },
          { os: 'A', score: 1 },
        ],
        browser: [{ browser: 'Z', score: 1 }],
      }),
    );
    expect(dropped).toBe(2);
    // browser < os < referrer_host: the two last referrers go
    expect(rows.filter((r) => r.dimension === 'browser')).toEqual([
      { dimension: 'browser', value: 'Z', clicks: 1 },
    ]);
    expect(rows.filter((r) => r.dimension === 'os').map((r) => r.value)).toEqual(['B', 'A']);
    expect(rows.filter((r) => r.dimension === 'referrer_host')).toHaveLength(1997);
    expect(rows.some((r) => r.value === 'r1998.example.com')).toBe(false);
  });
});

describe('readTotals', () => {
  it('reads the totals', () => {
    expect(readTotals(statsResponse())).toEqual({ totalClicks: 7, humanClicks: 6 });
    expect(readTotals({ totalClicks: '9', humanClicks: '8' })).toEqual({
      totalClicks: 9,
      humanClicks: 8,
    });
  });

  it('gives null for a missing or unreadable total', () => {
    expect(readTotals({ totalClicks: -1, humanClicks: 1.5 })).toEqual({
      totalClicks: null,
      humanClicks: null,
    });
    expect(readTotals(null)).toEqual({ totalClicks: null, humanClicks: null });
  });
});
