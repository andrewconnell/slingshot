import { describe, expect, it } from 'vitest';
import { AnalyticsError } from '../src/rollup/analytics';
import {
  BREAKDOWN_FIELDS,
  EVENTS_DATASET,
  ROLLUP_MAX_ROWS,
  addDays,
  breakdownSql,
  clicksSql,
  eventColumn,
  isDay,
  notFoundSql,
  readBreakdownRows,
  readClickRows,
  readCount,
  readNotFoundRows,
  utcDay,
} from '../src/rollup/queries';

function malformed(work: () => unknown): AnalyticsError {
  try {
    work();
  } catch (err) {
    expect(err).toBeInstanceOf(AnalyticsError);
    return err as AnalyticsError;
  }
  throw new Error('expected an AnalyticsError');
}

describe('constants', () => {
  it('names the dataset, the row cap and the breakdown fields', () => {
    expect(EVENTS_DATASET).toBe('slingshot_events');
    expect(ROLLUP_MAX_ROWS).toBe(10000);
    expect(BREAKDOWN_FIELDS).toEqual({
      country: 'country',
      referrer_host: 'referrerHost',
      browser: 'browser',
      os: 'os',
      device_class: 'device',
    });
  });
});

describe('eventColumn', () => {
  it('maps an event field to its blob', () => {
    expect(eventColumn('hostname')).toBe('blob1');
    expect(eventColumn('linkId')).toBe('blob3');
    expect(eventColumn('referrerHost')).toBe('blob6');
    expect(eventColumn('bot')).toBe('blob10');
  });
});

describe('days', () => {
  it('reads the UTC day of a time', () => {
    expect(utcDay(new Date('2026-12-14T02:30:00.000Z'))).toBe('2026-12-14');
    expect(utcDay(new Date('2026-12-13T23:59:59.999Z'))).toBe('2026-12-13');
  });

  it('adds days across months and years', () => {
    expect(addDays('2026-12-13', -3)).toBe('2026-12-10');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it.each([
    ['2026-12-13', true],
    ['2028-02-29', true],
    ['2026-02-30', false],
    ['2026-13-01', false],
    ['2026-1-01', false],
    ['', false],
    ["2026-12-13') OR 1=1 --", false],
  ])('isDay(%j) is %s', (day, ok) => {
    expect(isDay(day)).toBe(ok);
  });
});

describe('SQL builders', () => {
  it('builds the clicks query for a day', () => {
    expect(clicksSql('2026-12-13')).toBe(
      [
        'SELECT blob3 AS link_id, SUM(_sample_interval) AS clicks',
        'FROM slingshot_events',
        'WHERE timestamp >= toDateTime(1797120000) AND timestamp < toDateTime(1797206400)',
        "AND blob3 != '' AND blob4 IN ('redirect', 'expired') AND blob10 = 'human'",
        'GROUP BY link_id ORDER BY link_id LIMIT 10001',
      ].join('\n'),
    );
  });

  it('ends the last day of a year at the next year', () => {
    expect(clicksSql('2026-12-31')).toContain(
      'timestamp >= toDateTime(1798675200) AND timestamp < toDateTime(1798761600)',
    );
  });

  it('builds a breakdown query for a dimension', () => {
    expect(breakdownSql('2026-12-13', 'device_class')).toBe(
      [
        'SELECT blob3 AS link_id, blob9 AS value, SUM(_sample_interval) AS clicks',
        'FROM slingshot_events',
        'WHERE timestamp >= toDateTime(1797120000) AND timestamp < toDateTime(1797206400)',
        "AND blob3 != '' AND blob4 IN ('redirect', 'expired') AND blob10 = 'human' AND blob9 != ''",
        'GROUP BY link_id, value ORDER BY link_id, value LIMIT 10001',
      ].join('\n'),
    );
    expect(breakdownSql('2026-12-13', 'referrer_host')).toContain("AND blob6 != ''");
  });

  it('builds the not-found query', () => {
    expect(notFoundSql('2026-12-13')).toBe(
      [
        'SELECT blob1 AS hostname, blob2 AS path, SUM(_sample_interval) AS hits, argMax(blob6, timestamp) AS last_referrer_host',
        'FROM slingshot_events',
        'WHERE timestamp >= toDateTime(1797120000) AND timestamp < toDateTime(1797206400)',
        "AND blob4 = 'not-found' AND blob3 = ''",
        'GROUP BY hostname, path ORDER BY hostname, path LIMIT 10001',
      ].join('\n'),
    );
  });

  it.each([["2026-12-13') OR 1=1 --"], ['2026-02-30'], ['']])(
    'refuses the day %j',
    (day) => {
      expect(() => clicksSql(day)).toThrow(new RangeError('invalid day'));
      expect(() => breakdownSql(day, 'country')).toThrow(RangeError);
      expect(() => notFoundSql(day)).toThrow(RangeError);
    },
  );
});

describe('readCount', () => {
  it.each([
    [3, 3],
    [0, 0],
    ['42', 42],
    ['0', 0],
    ['999999999999999', 999999999999999],
    [-1, null],
    [1.5, null],
    [Number.MAX_SAFE_INTEGER + 1, null],
    ['1e3', null],
    ['-1', null],
    ['', null],
    ['1234567890123456', null],
    [null, null],
    [undefined, null],
    [true, null],
  ])('reads %j as %j', (value, count) => {
    expect(readCount(value)).toBe(count);
  });
});

describe('readClickRows', () => {
  it('reads link ids and counts, dropping 0 counts', () => {
    expect(
      readClickRows([
        { link_id: 'a', clicks: '2' },
        { link_id: 'b', clicks: 0 },
      ]),
    ).toEqual([{ linkId: 'a', clicks: 2 }]);
  });

  it.each([
    [{ link_id: 7, clicks: 1 }],
    [{ link_id: 'a', clicks: 'x' }],
    [{ clicks: 1 }],
    [null],
  ])('fails on %j', (row) => {
    expect(malformed(() => readClickRows([row])).code).toBe('malformed');
  });
});

describe('readBreakdownRows', () => {
  it('reads link ids, values and counts, dropping 0 counts', () => {
    expect(
      readBreakdownRows([
        { link_id: 'a', value: 'US', clicks: '3' },
        { link_id: 'a', value: 'DE', clicks: '0' },
      ]),
    ).toEqual([{ linkId: 'a', value: 'US', clicks: 3 }]);
  });

  it.each([
    [{ link_id: 'a', value: 1, clicks: 1 }],
    [{ link_id: 1, value: 'US', clicks: 1 }],
    [{ link_id: 'a', value: 'US', clicks: -2 }],
  ])('fails on %j', (row) => {
    expect(malformed(() => readBreakdownRows([row])).code).toBe('malformed');
  });
});

describe('readNotFoundRows', () => {
  it('reads paths and hits, an empty referrer as null, dropping 0 counts', () => {
    expect(
      readNotFoundRows([
        { hostname: 'h.example.net', path: 'old-post', hits: '7', last_referrer_host: '' },
        { hostname: 'h.example.net', path: 'Promo', hits: 1, last_referrer_host: 'x.example.com' },
        { hostname: 'h.example.net', path: 'gone', hits: 0, last_referrer_host: '' },
      ]),
    ).toEqual([
      { hostname: 'h.example.net', path: 'old-post', hits: 7, lastReferrerHost: null },
      { hostname: 'h.example.net', path: 'Promo', hits: 1, lastReferrerHost: 'x.example.com' },
    ]);
  });

  it.each([
    [{ hostname: 'h', path: 'p', hits: 'x', last_referrer_host: '' }],
    [{ hostname: 1, path: 'p', hits: 1, last_referrer_host: '' }],
    [{ hostname: 'h', path: null, hits: 1, last_referrer_host: '' }],
    [{ hostname: 'h', path: 'p', hits: 1, last_referrer_host: null }],
  ])('fails on %j', (row) => {
    expect(malformed(() => readNotFoundRows([row])).code).toBe('malformed');
  });
});
